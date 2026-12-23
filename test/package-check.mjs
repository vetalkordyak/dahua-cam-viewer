// End-to-end check of a built package: starts it like a user would, connects to a fake recorder
// and makes sure video really plays in a browser and the program ends together with its window.
//   node test/package-check.mjs <command> [args...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { startFakeNvr, PASSWORD } from './fake-nvr.mjs';

const [cmd, ...args] = process.argv.slice(2),
  PORT = 18790,
  base = `http://127.0.0.1:${PORT}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, f, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    const v = await f().catch(() => null);
    if (v) return v;
  }
  throw new Error('Timeout: ' + what);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-package-')),
  nvr = await startFakeNvr();
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ rtspPort: nvr.rtspPort }));
const env = { ...process.env, CAM_VIEWER_DIR: dir, PORT: String(PORT) };
// Windows runs the .bat through cmd.exe; there the real password protection is tested too.
if (process.platform !== 'win32') env.CAM_VIEWER_NO_KEYCHAIN = '1';
const win = process.platform === 'win32';
const app = win
  ? spawn('cmd.exe', ['/c', cmd, ...args, '--no-window'], { env, stdio: 'inherit' })
  : spawn(cmd, [...args, '--no-window'], { env, stdio: 'inherit' });
let browser;
try {
  await until('server', async () => (await fetch(base + '/ping')).ok);
  const setup = await fetch(base + '/api/setup', {
    method: 'POST',
    body: JSON.stringify({ host: `127.0.0.1:${nvr.httpPort}`, user: 'admin', password: PASSWORD }),
  });
  assert.deepEqual(await setup.json(), { error: null });
  const files = fs.readdirSync(dir);
  assert.ok(files.includes(win ? 'password.dpapi' : '.password'), 'password storage: ' + files);
  if (win) assert.ok(!fs.readFileSync(path.join(dir, 'password.dpapi'), 'utf8').includes(PASSWORD));

  const exe = [
    process.env.CHROME,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ].find(f => f && fs.existsSync(f));
  browser = spawn(
    exe,
    [
      '--headless=new',
      '--no-sandbox',
      '--remote-debugging-port=9399',
      `--user-data-dir=${path.join(dir, 'chrome')}`,
      '--no-first-run',
      base + '/',
    ],
    { stdio: 'ignore' },
  );
  const page = await until('browser', async () =>
    (await (await fetch('http://127.0.0.1:9399/json')).json()).find(p => p.type === 'page' && p.url.startsWith(base)),
  );
  const ws = new WebSocket(page.webSocketDebuggerUrl),
    wanted = new Map();
  await new Promise(r => (ws.onopen = r));
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    wanted.get(d.id)?.(d.result);
  };
  let id = 0;
  const evaluate = expression =>
    new Promise(r => {
      wanted.set(++id, x => r(x.result.value));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
  const playing = await until('video', async () => {
    const n = await evaluate("[...document.querySelectorAll('video.v')].filter(v => v.currentTime > 1 && v.videoWidth === 320).length");
    return n === 4 && n;
  });
  console.log(`Video plays: ${playing} cameras`);
  browser.kill();
  await until('exit together with the window', async () => {
    try {
      await fetch(base + '/ping');
      return false;
    } catch {
      return true;
    }
  });
  console.log('The program closed together with its window');
  if (win) {
    // the protected password must be readable after a restart
    spawn('cmd.exe', ['/c', cmd, ...args, '--no-window'], { env, stdio: 'inherit' });
    const c = await until('restart', async () => (await fetch(base + '/api/config')).json());
    assert.equal(c.configured, true);
    assert.equal((await fetch(base + '/api/records?ch=1&date=2026-01-05')).status, 200);
    console.log('The saved password works after a restart');
  }
} finally {
  browser?.kill();
  app.kill();
  nvr.close();
}
process.exit(0);
