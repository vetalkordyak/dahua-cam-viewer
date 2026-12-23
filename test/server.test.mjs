// Runs the real server against a fake recorder: login, detection, names, recordings, PTZ and access checks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const md5 = s => crypto.createHash('md5').update(s).digest('hex');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-test-')),
  PORT = 18787,
  base = `http://127.0.0.1:${PORT}`;
const calls = [];
let nvr,
  rtsp,
  child,
  failedLogins = 0;

function answer(u) {
  const q = u.searchParams,
    a = q.get('action');
  if (u.pathname.endsWith('magicBox.cgi')) return 'type=FAKE-NVR';
  if (u.pathname.endsWith('configManager.cgi'))
    return q.get('name') === 'ChannelTitle'
      ? Array.from({ length: 6 }, (_, i) => `table.ChannelTitle[${i}].Name=${i > 2 ? 'IPC' : 'Cam ' + (i + 1)}`).join('\r\n')
      : Array.from({ length: 6 }, (_, i) => `table.RemoteDevice.uuid:System_CONFIG_NETCAMERA_INFO_${i}.Enable=${i < 5}`).join('\r\n');
  if (u.pathname.endsWith('ptz.cgi')) {
    if (a === 'getStatus') return q.get('channel') === '2' ? 'status.MoveStatus=Idle' : 'Error';
    if (a === 'getPresets') return 'presets[0].Index=1\r\npresets[0].Name=Gate';
    calls.push(`${a} ${q.get('code')}`);
    return 'OK';
  }
  if (a === 'factory.create') return 'result=7';
  if (a === 'findFile')
    return q.get('condition.StartTime').slice(0, 10) > '2026-01-05' || q.get('condition.EndTime').slice(0, 10) < '2026-01-05' ? null : 'OK';
  if (a === 'findNextFile')
    return (
      'found=2\r\n' +
      [
        ['10:00:00', '10:00:30'],
        ['10:00:31', '10:01:00'],
      ]
        .map(([s, e], i) => `items[${i}].StartTime=2026-01-05 ${s}\r\nitems[${i}].EndTime=2026-01-05 ${e}\r\nitems[${i}].VideoStream=Main`)
        .join('\r\n')
    );
  return 'OK';
}
before(async () => {
  nvr = http.createServer((req, res) => {
    const h = req.headers.authorization,
      get = k => h.match(new RegExp(`${k}="?([^",]+)`))[1];
    const good =
      h && get('response') === md5([md5('admin:R:se:c ret'), 'N', get('nc'), get('cnonce'), 'auth', md5('GET:' + req.url)].join(':'));
    if (!good) {
      if (h) failedLogins++;
      return res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="R", qop="auth", nonce="N", opaque="O"' }).end();
    }
    const text = answer(new URL(req.url, 'http://x'));
    text === null ? res.writeHead(400).end('Error') : res.end(text);
  });
  rtsp = net.createServer(s => s.on('error', () => {}).on('data', () => s.end('RTSP/1.0 200 OK\r\n\r\n')));
  await Promise.all([new Promise(r => nvr.listen(0, '127.0.0.1', r)), new Promise(r => rtsp.listen(0, '127.0.0.1', r))]);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ rtspPort: rtsp.address().port }));
  child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, CAM_VIEWER_DIR: dir, PORT },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(base + '/ping');
      return;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
});
after(() => {
  child.kill();
  nvr.closeAllConnections?.();
  nvr.close();
  rtsp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (p, data) => fetch(base + p, { method: 'POST', body: JSON.stringify(data ?? {}) });
const config = async () => (await fetch(base + '/api/config')).json();

test('first run asks for the recorder', async () => assert.equal((await config()).configured, false));
test('wrong password is tried once and nothing is saved', async () => {
  const r = await post('/api/setup', { host: `127.0.0.1:${nvr.address().port}`, user: 'admin', password: 'bad' });
  assert.deepEqual(await r.json(), { error: 'auth' });
  assert.equal(failedLogins, 1);
  assert.equal((await config()).configured, false);
});
test('setup detects enabled channels, names and rotating cameras', async () => {
  const r = await post('/api/setup', { host: `http://127.0.0.1:${nvr.address().port}/`, user: 'admin', password: 'se:c ret' });
  assert.deepEqual(await r.json(), { error: null });
  const c = await config();
  assert.deepEqual(
    c.cameras.map(x => x.name),
    ['Cam 1', 'Cam 2', 'Cam 3', 'IPC 4', 'IPC 5'],
  );
  assert.deepEqual(
    c.cameras.filter(x => x.ptz).map(x => x.id),
    [2],
  );
  assert.ok(!JSON.stringify(c).includes('se:c ret'));
  assert.ok(!fs.readFileSync(path.join(dir, 'config.json'), 'utf8').includes('se:c ret'));
  assert.equal(fs.statSync(path.join(dir, '.password')).mode & 0o777, 0o600);
});
test('cameras are renamed locally and the original name comes back', async () => {
  await post('/api/cameras', { 1: { name: ' Door ' }, 2: { name: '', ptz: true }, 3: { hidden: true } });
  let c = (await config()).cameras;
  assert.equal(c[0].name, 'Door');
  assert.equal(c[0].recorderName, 'Cam 1');
  assert.equal(c[2].hidden, true);
  await post('/api/cameras', { 1: { name: '' }, 2: { ptz: true } });
  c = (await config()).cameras;
  assert.equal(c[0].name, 'Cam 1');
});
test('recordings are merged, an empty day is not an error', async () => {
  assert.deepEqual(await (await fetch(base + '/api/records?ch=1&date=2026-01-05')).json(), [[36000, 36060]]);
  assert.deepEqual(await (await fetch(base + '/api/records?ch=1&date=2026-01-09')).json(), []);
  assert.deepEqual(await (await fetch(base + '/api/days?month=2026-01&ids=1,2')).json(), { '2026-01-05': [1, 2] });
});
test('PTZ stops by itself when the page goes silent', async () => {
  assert.equal((await post('/ptz?ch=2&dir=Left')).status, 204);
  await new Promise(r => setTimeout(r, 1900));
  assert.deepEqual(calls, ['start Left', 'stop Left']);
  assert.equal((await post('/ptz?ch=1&dir=Left')).status, 404);
});
test('other websites are kept out', async () => {
  assert.equal((await fetch(base + '/api/config', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const status = await new Promise(r =>
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/config', headers: { host: 'evil.example' } }, x => {
      x.resume();
      r(x.statusCode);
    }),
  );
  assert.equal(status, 403);
});
