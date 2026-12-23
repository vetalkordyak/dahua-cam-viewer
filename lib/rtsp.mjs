// Minimal RTSP client (TCP or TLS, interleaved RTP) that repackages the stream into fragmented MP4.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { nalKind, videoTrack, aacTrack } from './codec.mjs';
import { initSegment, fragment } from './mp4.mjs';

const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const FRAGMENT = 90000 * 0.25;

// Events: 'data' (Buffer of MP4), 'close' (Error or undefined). Method: kill().
export class RtspStream extends EventEmitter {
  constructor({ host, port, secure, user, password, path }) {
    super();
    Object.assign(this, {
      user,
      password,
      url: `rtsp${secure ? 's' : ''}://${host}:${port}${path}`,
      cseq: 0,
      buf: Buffer.alloc(0),
      waiting: null,
      auth: null,
    });
    this.media = {};
    this.sets = {};
    this.seq = 0;
    const s = (this.sock = secure ? tls.connect({ host, port, rejectUnauthorized: false }) : net.connect(port, host)); // self-signed certificates are the norm
    s.setNoDelay(true);
    s.setTimeout(10000, () => (this.playing ? this.end() : this.end(new Error('RTSP timeout'))));
    s.on('error', e => this.end(e));
    s.on('close', () => this.end(this.playing ? undefined : new Error('RTSP connection closed')));
    s.on('data', d => {
      try {
        this.#read(d);
      } catch (e) {
        this.end(e);
      }
    });
    s.once(secure ? 'secureConnect' : 'connect', () => this.#start().catch(e => this.end(e)));
  }
  kill() {
    this.end();
  }
  end(err) {
    if (this.done) return;
    this.done = true;
    clearInterval(this.alive);
    if (!err && this.video) {
      this.#closeSample(this.video.lastDuration);
      this.#flush();
    }
    if (this.session && this.sock.writable) this.#send('TEARDOWN', this.base).catch(() => {});
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 300).unref();
    this.emit('close', err);
  }

  // ---------- requests ----------
  #send(method, url, headers = {}) {
    const h = { CSeq: ++this.cseq, 'User-Agent': 'cam-viewer', ...headers };
    if (this.session) h.Session = this.session;
    if (this.auth) {
      const { realm, nonce, basic } = this.auth;
      h.Authorization = basic
        ? 'Basic ' + Buffer.from(`${this.user}:${this.password}`).toString('base64')
        : `Digest username="${this.user}", realm="${realm}", nonce="${nonce}", uri="${url}", response="${md5(`${md5(`${this.user}:${realm}:${this.password}`)}:${nonce}:${md5(`${method}:${url}`)}`)}"`;
    }
    return new Promise((ok, bad) => {
      this.waiting = { ok, bad };
      this.sock.write(
        `${method} ${url} RTSP/1.0\r\n${Object.entries(h)
          .map(([k, v]) => `${k}: ${v}\r\n`)
          .join('')}\r\n`,
      );
    });
  }
  async #request(method, url, headers) {
    let r = await this.#send(method, url, headers);
    if (r.status === 401 && !this.auth) {
      // one attempt only, wrong passwords lock the account
      const w = r.all.filter(([k]) => k === 'www-authenticate').map(([, v]) => v),
        d = w.find(v => /^digest/i.test(v)),
        get = k => (d.match(new RegExp(`${k}="([^"]*)"`)) || [])[1];
      this.auth = d ? { realm: get('realm'), nonce: get('nonce') } : { basic: true };
      r = await this.#send(method, url, headers);
    }
    if (r.status !== 200) throw new Error(`RTSP ${method}: ${r.status}`);
    return r;
  }
  async #start() {
    const d = await this.#request('DESCRIBE', this.url, { Accept: 'application/sdp' });
    this.base = d.headers['content-base'] || this.url;
    let channel = 0;
    for (const part of d.body.split(/\r?\n(?=m=)/).slice(1)) {
      const kind = part.match(/^m=(\w+)/)[1],
        map = part.match(/a=rtpmap:\d+ ([\w-]+)\/(\d+)/),
        control = (part.match(/a=control:(\S+)/) || [])[1];
      if (this.media[kind] || !map || !control) continue;
      const name = map[1].toUpperCase(),
        fmtp = k => (part.match(new RegExp(`[ ;]${k}=([^;\\s]+)`, 'i')) || [])[1];
      const m = { kind, clock: Number(map[2]) };
      if (kind === 'video') {
        m.codec = { H264: 'h264', H265: 'h265', HEVC: 'h265' }[name];
        if (!m.codec) throw new Error('Unsupported video codec ' + name);
        const sets =
          m.codec === 'h264' ? (fmtp('sprop-parameter-sets') || '').split(',') : ['vps', 'sps', 'pps'].map(k => fmtp('sprop-' + k) || '');
        for (const s of sets) if (s) this.#nal(m, Buffer.from(s, 'base64'), true);
      } else if (kind === 'audio' && name === 'MPEG4-GENERIC' && fmtp('config')) {
        m.track = aacTrack(Buffer.from(fmtp('config'), 'hex'));
        if (!m.track) continue;
      } else continue; // G.711 and others cannot be placed into MP4: play without sound
      const url = /^rtsps?:/.test(control) ? control : this.base.replace(/\/?$/, '/') + control;
      const r = await this.#request('SETUP', url, { Transport: `RTP/AVP/TCP;unicast;interleaved=${channel}-${channel + 1}` });
      this.session = (r.headers.session || '').split(';')[0];
      const got = (r.headers.transport || '').match(/interleaved=(\d+)/);
      m.channel = got ? Number(got[1]) : channel;
      channel += 2;
      this.media[kind] = m;
    }
    this.video = this.media.video;
    if (!this.video) throw new Error('No video in the stream');
    Object.assign(this.video, { nals: [], samples: [], time: 0, lastDuration: 6000 });
    if (this.media.audio) Object.assign(this.media.audio, { samples: [], time: 0 });
    await this.#request('PLAY', this.base, { Range: 'npt=0.000-' });
    this.alive = setInterval(() => this.#send('OPTIONS', this.base).catch(() => {}), 25000);
  }

  // ---------- incoming data ----------
  #read(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (let b = this.buf; ; this.buf = b) {
      if (b.length < 4) return;
      if (b[0] === 0x24) {
        const n = b.readUInt16BE(2);
        if (b.length < 4 + n) return;
        this.#packet(b[1], b.subarray(4, 4 + n));
        b = b.subarray(4 + n);
        continue;
      }
      if (b.toString('latin1', 0, 4) !== 'RTSP') {
        // resynchronize
        let i = 1;
        while (i < b.length && b[i] !== 0x24 && b[i] !== 0x52) i++;
        b = b.subarray(i);
        continue;
      }
      const e = b.indexOf('\r\n\r\n');
      if (e < 0) return;
      const [first, ...lines] = b.toString('latin1', 0, e).split('\r\n');
      const all = lines.map(l => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]),
        headers = Object.fromEntries(all);
      const n = Number(headers['content-length']) || 0;
      if (b.length < e + 4 + n) return;
      const w = this.waiting;
      this.waiting = null;
      w?.ok({ status: Number(first.split(' ')[1]), headers, all, body: b.toString('utf8', e + 4, e + 4 + n) });
      b = b.subarray(e + 4 + n);
    }
  }
  #packet(channel, p) {
    const m = Object.values(this.media).find(x => x.channel === channel || x.channel + 1 === channel);
    if (!m || this.done || !this.video?.samples) return;
    if (m.channel !== channel) {
      // RTCP; BYE means the end of a recording
      for (let i = 0; i + 4 <= p.length; i += (p.readUInt16BE(i + 2) + 1) * 4) if (p[i + 1] === 203 && m === this.video) return this.end();
      return;
    }
    if (p.length < 12) return;
    let start = 12 + (p[0] & 15) * 4,
      end = p.length;
    if (p[0] & 16) start += 4 + p.readUInt16BE(start + 2) * 4;
    if (p[0] & 32) end -= p[end - 1];
    if (start >= end) return;
    const ts = p.readUInt32BE(4),
      body = p.subarray(start, end);
    this.playing = true;
    if (m === this.video) this.#videoPacket(m, ts, body, p[1] & 128);
    else this.#audioPacket(m, body);
  }

  // ---------- video ----------
  #videoPacket(m, ts, b, marker) {
    if (m.ts !== undefined && ts !== m.ts) this.#frame(m);
    m.ts = ts;
    const h265 = m.codec === 'h265',
      t = h265 ? (b[0] >> 1) & 63 : b[0] & 31,
      head = h265 ? 2 : 1;
    if (t === (h265 ? 48 : 24)) {
      for (let i = head; i + 2 < b.length;) {
        const n = b.readUInt16BE(i);
        this.#nal(m, b.subarray(i + 2, i + 2 + n));
        i += 2 + n;
      }
    } else if (t === (h265 ? 49 : 28)) {
      const f = b[head];
      if (f & 128) m.parts = [h265 ? Buffer.from([(b[0] & 0x81) | ((f & 63) << 1), b[1]]) : Buffer.from([(b[0] & 0xe0) | (f & 31)])];
      m.parts?.push(b.subarray(head + 1));
      if (f & 64 && m.parts) {
        this.#nal(m, Buffer.concat(m.parts));
        m.parts = null;
      }
    } else this.#nal(m, b);
    if (marker) this.#frame(m);
  }
  #nal(m, n, fromSdp) {
    if (n.length < 3) return;
    const k = nalKind(m.codec, n);
    if (k === 'vps' || k === 'sps' || k === 'pps') {
      if (!this.sets[k]?.equals(n)) {
        this.sets[k] = Buffer.from(n);
        this.changed = true;
      }
    } else if (k !== 'skip' && !fromSdp) {
      if (k === 'key') m.key = true;
      if (k !== 'other') m.picture = true;
      m.nals.push(Buffer.from(n));
    }
  }
  // One access unit is complete. Its duration becomes known when the next one arrives.
  #frame(m) {
    const { nals, key, picture, ts } = m;
    m.nals = [];
    m.key = m.picture = false;
    if (!picture) return;
    if (this.changed && key) {
      const t = videoTrack(m.codec, this.sets);
      if (!t) return;
      this.#closeSample(m.lastDuration);
      this.#flush();
      this.changed = false;
      m.track = { ...t, id: 1 };
      if (this.media.audio) this.media.audio.track.id = 2;
      this.emit('data', initSegment([m.track, ...(this.media.audio ? [this.media.audio.track] : [])]));
      m.started = true;
    }
    if (!m.started) return;
    if (m.open) {
      const d = Math.round((((ts - m.open.ts) >>> 0) * 90000) / m.clock);
      this.#closeSample(d > 0 && d < 90000 * 3 ? d : m.lastDuration); // a jump in time is a gap in the recording
    }
    if (m.samples.length && (key || m.samples.reduce((a, s) => a + s.duration, 0) >= FRAGMENT)) this.#flush();
    const data = nals.flatMap(n => {
      const l = Buffer.alloc(4);
      l.writeUInt32BE(n.length);
      return [l, n];
    });
    m.open = { data, size: data.reduce((a, b) => a + b.length, 0), key, ts };
  }
  #closeSample(duration) {
    const m = this.video,
      s = m?.open;
    if (!s) return;
    m.open = null;
    m.lastDuration = s.duration = duration;
    m.samples.push(s);
  }

  // ---------- audio (AAC, RFC 3640) ----------
  #audioPacket(m, b) {
    if (!this.video.started) return;
    const n = b.readUInt16BE(0) >> 4;
    for (let i = 0, at = 2 + n * 2; i < n; i += 1) {
      // n = number of 16-bit headers: length in bits / 16
      if (i * 2 + 4 > b.length) return;
      const size = b.readUInt16BE(2 + i * 2) >> 3;
      if (!size || at + size > b.length) return;
      if (!m.samples.length) {
        // follow the video clock when the two drift apart
        const v = this.video,
          now = Math.round(((v.time + v.samples.reduce((a, s) => a + s.duration, 0)) * m.track.timescale) / 90000);
        if (m.fresh === undefined || now - m.time > m.track.timescale) m.time = Math.max(m.time, now);
        m.fresh = false;
      }
      m.samples.push({ data: [Buffer.from(b.subarray(at, at + size))], size, duration: 1024, key: true });
      at += size;
    }
  }
  #flush() {
    const parts = [];
    for (const m of [this.video, this.media.audio]) {
      if (!m?.samples?.length || !m.track) continue;
      parts.push({ track: m.track, time: m.time, samples: m.samples });
      m.time += m.samples.reduce((a, s) => a + s.duration, 0);
      m.samples = [];
    }
    if (parts.length && parts[0].track.type === 'video') this.emit('data', fragment(++this.seq, parts));
  }
}
