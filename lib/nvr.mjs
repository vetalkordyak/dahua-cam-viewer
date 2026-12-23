// Client for the Dahua HTTP API: login, channel detection, recording search, PTZ.
import net from 'node:net';
import crypto from 'node:crypto';

const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const sec = t => t.split(':').reduce((a, x) => a * 60 + Number(x), 0);
export const pad = n => String(n).padStart(2, '0');
export const hms = (s, d = ':') => [s / 3600, (s / 60) % 60, s % 60].map(x => pad(Math.floor(x))).join(d);

// Runs fn for every item, a few at a time: recorders are slow with parallel requests.
async function eachLimited(items, limit, fn) {
  const out = [],
    rest = [...items.entries()];
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let e; (e = rest.shift());) out[e[0]] = await fn(e[1]);
    }),
  );
  return out;
}

export class Nvr {
  constructor({ host, httpPort = 80, rtspPort = 554, rtspTls = false, user, password }) {
    Object.assign(this, { host, httpPort, rtspPort, rtspTls, user, password });
    this.queue = {};
    this.moving = {};
    this.daysCache = new Map();
  }

  // ---------- HTTP Digest ----------
  // Every request asks for a fresh nonce: repeated failed logins lock the account on the recorder.
  async get(path, signal) {
    const uri = `/cgi-bin/${path}`;
    const url = `http://${this.host}:${this.httpPort}${uri}`;
    const opt = () => ({ signal: signal || AbortSignal.timeout(15000) });
    let r = await fetch(url, opt());
    if (r.status === 401) {
      const h = r.headers.get('www-authenticate') || '';
      await r.text();
      const get = k => (h.match(new RegExp(`${k}="?([^",]+)`)) || [])[1];
      const realm = get('realm'),
        nonce = get('nonce'),
        opaque = get('opaque');
      const nc = '00000001',
        cnonce = crypto.randomBytes(8).toString('hex');
      const ha1 = md5(`${this.user}:${realm}:${this.password}`),
        ha2 = md5(`GET:${uri}`);
      const response = md5([ha1, nonce, nc, cnonce, 'auth', ha2].join(':'));
      const Authorization =
        `Digest username="${this.user}", realm="${realm}", nonce="${nonce}", uri="${uri}", ` +
        `qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"` +
        (opaque ? `, opaque="${opaque}"` : '');
      r = await fetch(url, { ...opt(), headers: { Authorization } });
    }
    if (!r.ok) throw Object.assign(new Error(`Recorder answered ${r.status}`), { status: r.status });
    return r;
  }
  async cgi(path) {
    return (await this.get(path)).text();
  }

  // ---------- detection ----------
  // Some firmwares speak RTSP only over TLS on the usual port and reset plain connections.
  detectRtspTls() {
    return new Promise((ok, bad) => {
      const s = net.connect(this.rtspPort, this.host, () => s.write('OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n'));
      let connected = false;
      s.setTimeout(4000, () => s.destroy(new Error('timeout')));
      s.on('connect', () => (connected = true));
      s.on('data', d => {
        ok(!d.toString('latin1').startsWith('RTSP/'));
        s.destroy();
      });
      s.on('error', e => (connected ? ok(true) : bad(e)));
      s.on('close', () => ok(true));
    });
  }
  async detectChannels() {
    const names = {},
      enabled = {};
    for (const m of (await this.cgi('configManager.cgi?action=getConfig&name=ChannelTitle')).matchAll(
      /ChannelTitle\[(\d+)\]\.Name=([^\r\n]*)/g,
    ))
      names[Number(m[1]) + 1] = m[2].trim();
    // Analog recorders have no list of remote cameras; then every channel counts.
    const remote = await this.cgi('configManager.cgi?action=getConfig&name=RemoteDevice').catch(() => '');
    for (const m of remote.matchAll(/NETCAMERA_INFO_(\d+)\.Enable=(\w+)/g)) enabled[Number(m[1]) + 1] = m[2] === 'true';
    const all = Object.keys(names).map(Number);
    const used = all.filter(id => enabled[id]);
    return eachLimited(used.length ? used : all, 6, async id => {
      // Capabilities are reported as identical for all channels; a real position means a rotating camera.
      const status = await this.cgi(`ptz.cgi?action=getStatus&channel=${id}`).catch(() => '');
      return { id, name: names[id], ptz: /^status\./m.test(status) };
    });
  }

  // ---------- recordings ----------
  async withFinder(ch, use) {
    const id = ((await this.cgi('mediaFileFind.cgi?action=factory.create')).match(/result=(\d+)/) || [])[1];
    if (!id) throw new Error('Recorder refused to search recordings');
    const act = a => this.cgi(`mediaFileFind.cgi?action=${a}&object=${id}`);
    try {
      return await use({
        // For a period without recordings the recorder answers 400 instead of an empty list.
        open: (from, to) =>
          this.cgi(
            `mediaFileFind.cgi?action=findFile&object=${id}&condition.Channel=${ch}` +
              `&condition.StartTime=${from}%2000:00:00&condition.EndTime=${to}%2023:59:59`,
          ).then(
            () => true,
            e => {
              if (e.status === 400) return false;
              throw e;
            },
          ),
        next: n => this.cgi(`mediaFileFind.cgi?action=findNextFile&object=${id}&count=${n}`),
        close: () => act('close'),
      });
    } finally {
      await act('close').catch(() => {});
      await act('destroy').catch(() => {});
    }
  }

  // Recordings of one day as merged [start, end] pairs in seconds since midnight.
  async records(ch, date) {
    const out = [];
    await this.withFinder(ch, async f => {
      if (!(await f.open(date, date))) return;
      for (;;) {
        const items = {};
        for (const m of (await f.next(100)).matchAll(/items\[(\d+)\]\.(StartTime|EndTime|VideoStream)=([^\r\n]*)/g))
          (items[m[1]] ??= {})[m[2]] = m[3];
        const list = Object.values(items);
        for (const i of list) {
          if (i.VideoStream && i.VideoStream !== 'Main') continue;
          const [d1, t1] = i.StartTime.split(' '),
            [d2, t2] = i.EndTime.split(' ');
          out.push([d1 < date ? 0 : sec(t1), d2 > date ? 86399 : sec(t2)]);
        }
        if (list.length < 100) break;
      }
    });
    out.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [a, b] of out) {
      const last = merged.at(-1);
      if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    return merged;
  }

  // Days of a month that have recordings: { '2026-01-31': [1, 2] }, values are channel ids.
  // Finds the first recording, then continues from the next day.
  async findDays(month, ids) {
    const [y, m] = month.split('-').map(Number),
      end = new Date(Date.UTC(y, m, 0)).getUTCDate(),
      out = {};
    await Promise.all(
      ids.map(ch =>
        this.withFinder(ch, async f => {
          for (let n = 1; n <= end;) {
            const from = `${month}-${pad(n)}`;
            if (!(await f.open(from, `${month}-${end}`))) break;
            let d = ((await f.next(1)).match(/StartTime=(\S+)/) || [])[1];
            await f.close();
            if (!d) break;
            if (d < from) d = from; // started before midnight
            (out[d] ??= []).push(ch);
            n = Number(d.slice(8)) + 1;
          }
        }),
      ),
    );
    return out;
  }
  days(month, ids) {
    const key = month + ' ' + ids;
    const c = this.daysCache.get(key);
    if (c && Date.now() - c.t < 10 * 60_000) return c.p;
    const p = this.findDays(month, ids);
    this.daysCache.set(key, { t: Date.now(), p });
    p.catch(() => this.daysCache.delete(key));
    return p;
  }

  // ---------- PTZ ----------
  // Commands of one channel are strictly sequential so that "stop" never overtakes "start".
  ptz(ch, action, code, a1, a2) {
    return (this.queue[ch] = (this.queue[ch] || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const r = await this.cgi(`ptz.cgi?action=${action}&channel=${ch}&code=${code}&arg1=${a1}&arg2=${a2}&arg3=0`);
        if (!r.startsWith('OK')) throw new Error('PTZ: ' + r.trim());
      }));
  }
  async halt(ch) {
    const m = this.moving[ch];
    if (!m) return;
    clearTimeout(m.timer);
    delete this.moving[ch];
    await this.ptz(ch, 'stop', m.dir, 0, 4);
  }
  async move(ch, dir) {
    if (this.moving[ch]?.dir !== dir) {
      this.halt(ch).catch(() => {});
      this.moving[ch] = { dir };
    }
    const m = this.moving[ch];
    clearTimeout(m.timer);
    // The page repeats the command while a button is held; if it goes silent, stop the camera.
    m.timer = setTimeout(() => this.halt(ch).catch(() => {}), 1500);
    if (!m.sent) {
      m.sent = true;
      await this.ptz(ch, 'start', dir, 0, 4);
    }
  }
  async goto(ch, preset) {
    await this.halt(ch);
    await this.ptz(ch, 'start', 'GotoPreset', 0, preset);
  }
  haltAll() {
    return Promise.allSettled(Object.keys(this.moving).map(ch => this.halt(ch)));
  }
  async presets(ch) {
    const o = {};
    for (const m of (await this.cgi(`ptz.cgi?action=getPresets&channel=${ch}`)).matchAll(/presets\[(\d+)\]\.(Index|Name)=([^\r\n]*)/g))
      (o[m[1]] ??= {})[m[2]] = m[3].trim();
    return Object.values(o).map(p => ({ id: Number(p.Index), name: p.Name || '' }));
  }
}
