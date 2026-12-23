// Runs the real server against a fake recorder: login, detection, names, recordings, PTZ and access checks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakeNvr, PASSWORD } from './fake-nvr.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-test-')),
  PORT = 18787,
  base = `http://127.0.0.1:${PORT}`;
let nvr, child;
before(async () => {
  nvr = await startFakeNvr();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ rtspPort: nvr.rtspPort }));
  child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, CAM_VIEWER_DIR: dir, CAM_VIEWER_NO_KEYCHAIN: '1', PORT },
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
after(async () => {
  child.kill();
  nvr.close();
  await new Promise(r => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});

const post = (p, data) => fetch(base + p, { method: 'POST', body: JSON.stringify(data ?? {}) });
const config = async () => (await fetch(base + '/api/config')).json();

test('first run asks for the recorder', async () => assert.equal((await config()).configured, false));
test('wrong password is tried once and nothing is saved', async () => {
  const r = await post('/api/setup', { host: `127.0.0.1:${nvr.httpPort}`, user: 'admin', password: 'bad' });
  assert.deepEqual(await r.json(), { error: 'auth' });
  assert.equal(nvr.failedLogins, 1);
  assert.equal((await config()).configured, false);
});
test('setup detects enabled channels, names and rotating cameras', async () => {
  const r = await post('/api/setup', { host: `http://127.0.0.1:${nvr.httpPort}/`, user: 'admin', password: PASSWORD });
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
  assert.ok(!JSON.stringify(c).includes(PASSWORD));
  assert.ok(!fs.readFileSync(path.join(dir, 'config.json'), 'utf8').includes(PASSWORD));
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, '.password')).mode & 0o777, 0o600);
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
  assert.deepEqual(nvr.calls, ['start Left', 'stop Left']);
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
test('a clip is exported and can be downloaded once', async () => {
  const { id, size } = await (await post('/export?ch=1&date=2026-01-05&from=36000&to=36010')).json();
  const b = Buffer.from(await (await fetch(`${base}/clip?id=${id}`)).arrayBuffer());
  assert.equal(b.length, size);
  assert.equal(b.toString('latin1', 4, 8), 'ftyp');
  assert.equal((await fetch(`${base}/clip?id=${id}`)).status, 404);
});
