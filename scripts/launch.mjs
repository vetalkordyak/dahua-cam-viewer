// Opens the program: starts the server unless it is already running, then shows the page in an app-like window.
// With --foreground the server lives in this very process (macOS app: only then the system grants it the local network).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, DIR, loadConfig, findProgram } from '../lib/config.mjs';

const flag = f => process.argv.includes(f);
const url = `http://127.0.0.1:${Number(process.env.PORT) || loadConfig().port}/`;
const isUp = () =>
  fetch(url + 'ping', { signal: AbortSignal.timeout(1000) })
    .then(r => r.text())
    .then(
      t => t === 'cam-viewer',
      () => false,
    );
const logFile = path.join(DIR, 'server.log');

if (!(await isUp())) {
  if (flag('--foreground')) await import('../server.mjs');
  else {
    const out = fs.openSync(logFile, 'w');
    spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { detached: true, windowsHide: true, stdio: ['ignore', out, out] }).unref();
  }
  for (let i = 0; i < 50 && !(await isUp()); i++) await new Promise(r => setTimeout(r, 200));
  if (!(await isUp())) {
    console.error('The program did not start. Details: ' + logFile);
    process.exit(1);
  }
}
if (!flag('--no-window')) openWindow();

function openWindow() {
  const args = [`--app=${url}`, '--window-size=1400,900'];
  const start = (cmd, a) => {
    const p = spawn(cmd, a, { detached: true, stdio: 'ignore' });
    p.on('error', () => console.log('Open in a browser: ' + url));
    p.unref();
  };
  if (process.platform === 'darwin') {
    const app = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].find(a => fs.existsSync(`/Applications/${a}.app`));
    spawnSync('/usr/bin/open', app ? ['-na', app, '--args', ...args] : [url]);
  } else if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const exe = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ]
      .flatMap(e => roots.map(r => path.join(r, e)))
      .find(f => fs.existsSync(f));
    exe ? start(exe, args) : start('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
  } else {
    const bin = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']
      .map(b => findProgram(b))
      .find(Boolean);
    bin ? start(bin, args) : start('xdg-open', [url]);
  }
}
