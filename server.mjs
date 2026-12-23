// Local web server: serves the page and proxies video, archive and PTZ of the recorder.
// Listens on 127.0.0.1 only. Never changes recorder settings.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { ROOT, loadConfig, saveConfig, readPassword, savePassword, findProgram } from './lib/config.mjs';
import { Nvr, hms } from './lib/nvr.mjs';
import * as media from './lib/media.mjs';

const MAX_STREAMS = 12; // hard limit for all windows together
const CLOSE_EXIT_MS = 3000; // the program ends together with its window; a page reload fits in
const START_EXIT_MS = 120_000; // nobody opened the page
const MAX_EXPORT_SEC = 2 * 3600;
const DIRS = ['Up', 'Down', 'Left', 'Right'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const FILES = {
  '/': 'public/index.html',
  '/app.js': 'public/app.js',
  '/i18n.js': 'public/i18n.js',
  '/style.css': 'public/style.css',
  '/icon.png': 'assets/icon.png',
};

let cfg = loadConfig();
let nvr = null;
const PORT = Number(process.env.PORT) || cfg.port;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const ffmpegPath = () => findProgram('ffmpeg', cfg.ffmpeg);
const hide = s => (nvr?.password ? s.replaceAll(nvr.password, '***').replaceAll(encodeURIComponent(nvr.password), '***') : s);
const log = (...a) => console.log(new Date().toISOString(), ...a.map(x => hide(String(x))));

// ---------- recorder ----------
function connect() {
  const password = cfg.host && cfg.user ? readPassword(cfg) : '';
  nvr = password ? new Nvr({ ...cfg, password }) : null;
}
async function refreshChannels() {
  const channels = await nvr.detectChannels();
  if (channels.length && JSON.stringify(channels) !== JSON.stringify(cfg.channels)) {
    cfg.channels = channels;
    saveConfig(cfg);
  }
}
// Names come from the recorder; local overrides win. Repeated factory names get the channel number.
const cameras = () =>
  cfg.channels.map(c => {
    const o = cfg.cameras[c.id] || {};
    const repeated = cfg.channels.some(x => x.id !== c.id && x.name === c.name);
    const recorderName = !c.name ? String(c.id) : repeated ? `${c.name} ${c.id}` : c.name;
    return { id: c.id, name: o.name || recorderName, recorderName, localName: o.name || '', ptz: o.ptz ?? c.ptz, hidden: !!o.hidden };
  });

async function setup({ host = '', user = '', password = '' }) {
  const m = String(host)
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .match(/^([\w.-]+)(?::(\d+))?$/);
  if (!m || !user || !password) return 'input';
  const next = { ...cfg, host: m[1], httpPort: Number(m[2]) || 80, user: String(user).trim() };
  const candidate = new Nvr({ ...next, password: String(password) });
  try {
    // One login attempt only: several wrong passwords lock the account.
    if (!/type=/.test(await candidate.cgi('magicBox.cgi?action=getDeviceType'))) return 'unsupported';
  } catch (e) {
    return !e.status ? 'unreachable' : e.status === 401 || e.status === 403 ? 'auth' : 'unsupported';
  }
  try {
    next.rtspTls = await candidate.detectRtspTls();
    next.channels = await candidate.detectChannels();
  } catch (e) {
    log('setup', e.message);
    return 'unsupported';
  }
  if (!next.channels.length) return 'unsupported';
  if (cfg.host && cfg.host !== next.host) next.cameras = {}; // another recorder, names no longer apply
  await nvr?.haltAll();
  cfg = next;
  savePassword(cfg, String(password));
  saveConfig(cfg);
  nvr = candidate;
  return null;
}
function saveCameras(list) {
  const out = {};
  for (const c of cfg.channels) {
    const o = list?.[c.id];
    if (!o) continue;
    const name = String(o.name || '')
        .trim()
        .slice(0, 60),
      v = {};
    if (name && name !== c.name) v.name = name;
    if (o.hidden) v.hidden = true;
    if (!!o.ptz !== c.ptz) v.ptz = !!o.ptz;
    if (Object.keys(v).length) out[c.id] = v;
  }
  cfg.cameras = out;
  saveConfig(cfg);
}

// ---------- HTTP ----------
const json = (res, data, code = 200) =>
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));
async function body(req) {
  let s = '';
  for await (const d of req) if ((s += d).length > 65536) throw new Error('Request is too large');
  return JSON.parse(s);
}

// Every open page holds an "alive" connection.
const windows = new Set();
let exitTimer;
function exitLater(ms) {
  clearTimeout(exitTimer);
  exitTimer = setTimeout(stop, ms);
}
async function handle(req, res) {
  const u = new URL(req.url, 'http://x'),
    q = u.searchParams,
    p = u.pathname,
    post = req.method === 'POST';
  if (FILES[p] && !post) {
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(FILES[p])] + '; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(ROOT, FILES[p])));
  }
  if (p === '/ping') return res.end('cam-viewer');
  if (p === '/api/config')
    return json(res, {
      configured: !!nvr && cfg.channels.length > 0,
      canTranscode: !!ffmpegPath(),
      host: cfg.host,
      user: cfg.user,
      lang: cfg.lang,
      aspect: cfg.aspect,
      cameras: cameras(),
    });
  if (p === '/api/setup' && post) {
    const error = await setup(await body(req));
    return json(res, { error }, error ? 400 : 200);
  }
  if (!nvr) return res.writeHead(409).end();
  if (p === '/api/cameras' && post) {
    saveCameras(await body(req));
    return json(res, {});
  }
  if (p === '/api/days' && /^\d{4}-(0[1-9]|1[0-2])$/.test(q.get('month') || ''))
    return json(
      res,
      await nvr.days(
        q.get('month'),
        (q.get('ids') || '')
          .split(',')
          .map(Number)
          .filter(id => cfg.channels.some(c => c.id === id)),
      ),
    );
  if (p === '/clip') {
    const f = media.takeClip(q.get('id'));
    if (!f) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(f).size, 'Content-Disposition': 'attachment' });
    await pipeline(fs.createReadStream(f), res).catch(() => {});
    return fs.rmSync(f, { force: true });
  }

  // The rest needs a known channel.
  const cam = cameras().find(c => c.id === Number(q.get('ch'))),
    ch = cam?.id;
  const date = /^\d{4}-\d\d-\d\d$/.test(q.get('date') || '') ? q.get('date') : null;
  const from = Number(q.get('from')),
    to = Number(q.get('to'));
  const range = date && from >= 0 && to > from && to <= 86399;
  if (!cam) return res.writeHead(404).end();
  if (p === '/api/records' && date) return json(res, await nvr.records(ch, date));
  if (p === '/play' && range) {
    if (media.count() >= MAX_STREAMS) return res.writeHead(503).end();
    const d = date.replaceAll('-', '_');
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
    const s = video(`playback?channel=${ch}&starttime=${d}_${hms(from, '_')}&endtime=${d}_${hms(to, '_')}`, q, {
      write: b => res.write(b),
      onDrain: f => res.once('drain', f),
      end: () => res.end(),
    });
    return res.on('close', () => s.kill());
  }
  if (p === '/export' && post && range && to - from <= MAX_EXPORT_SEC) {
    const ac = new AbortController();
    res.on('close', () => ac.abort());
    return json(res, await media.makeClip({ nvr, ch, date, from, to, signal: ac.signal }));
  }
  if (p === '/api/presets' && cam.ptz) return json(res, await nvr.presets(ch));
  if (p === '/ptz' && post && cam.ptz) {
    const dir = q.get('dir'),
      preset = Number(q.get('preset'));
    if (DIRS.includes(dir)) await nvr.move(ch, dir);
    else if (dir === 'stop') await nvr.halt(ch);
    else if (Number.isInteger(preset) && preset > 0 && preset <= 300) await nvr.goto(ch, preset);
    else return res.writeHead(400).end();
    return res.writeHead(204).end();
  }
  res.writeHead(404).end();
}
const video = (rtspPath, q, sink) =>
  media.openStream({ nvr, path: rtspPath, sink, transcoder: q.get('tc') === '1' ? ffmpegPath() : null, onError: e => log(rtspPath, e) });

const server = http.createServer(async (req, res) => {
  // Keep other websites out: DNS rebinding and cross-site requests.
  if (!HOSTS.includes(req.headers.host) || !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']))
    return res.writeHead(403).end();
  try {
    await handle(req, res);
  } catch (e) {
    log(req.url.split('?')[0], e.message, e.cause?.code ?? '');
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
});

// Live video goes over WebSocket: browsers allow only 6 plain connections per host, and there are more streams.
server.on('upgrade', (req, sock) => {
  sock.on('error', () => {});
  const u = new URL(req.url, 'http://x'),
    q = u.searchParams,
    key = req.headers['sec-websocket-key'];
  const alive = u.pathname === '/alive';
  const cam = nvr && cameras().find(c => c.id === Number(q.get('ch')));
  if (
    !HOSTS.includes(req.headers.host) ||
    !HOSTS.some(h => req.headers.origin === `http://${h}`) ||
    !key ||
    !(alive || (u.pathname === '/stream' && cam && media.count() < MAX_STREAMS))
  )
    return sock.destroy();
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  sock.setNoDelay(true);
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.on('data', d => {
    if ((d[0] & 15) === 8) sock.destroy();
  }); // the page only ever sends a close frame
  if (alive) {
    windows.add(sock);
    clearTimeout(exitTimer);
    sock.on('close', () => {
      windows.delete(sock);
      if (!windows.size) exitLater(CLOSE_EXIT_MS);
    });
    return;
  }
  const s = video(`realmonitor?channel=${cam.id}&subtype=${q.get('hd') === '1' ? 0 : 1}`, q, {
    write(d) {
      const h = Buffer.alloc(d.length < 126 ? 2 : d.length < 65536 ? 4 : 10);
      h[0] = 0x82; // binary frame
      h[1] = h.length === 2 ? d.length : h.length === 4 ? 126 : 127;
      if (h.length === 4) h.writeUInt16BE(d.length, 2);
      if (h.length === 10) h.writeBigUInt64BE(BigInt(d.length), 2);
      sock.write(h);
      return sock.write(d);
    },
    onDrain: f => sock.once('drain', f),
    end: () => sock.destroy(),
  });
  sock.on('close', () => s.kill());
});

const stop = async () => {
  await nvr?.haltAll();
  media.cleanup();
  process.exit(0);
};
process.on('SIGHUP', () => {}); // survive closing the terminal window
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
exitLater(START_EXIT_MS);

connect();
server.requestTimeout = 0;
server.on('error', e => {
  log(e.message);
  media.cleanup();
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  log('ready');
  if (nvr) refreshChannels().catch(e => log('channels', e.message, e.cause?.code ?? ''));
});
