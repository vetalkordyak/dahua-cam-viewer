// Starts the server unless it is already running and opens the page in an app-like browser window.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, loadConfig, findProgram } from '../lib/config.mjs';

const mac = process.platform === 'darwin';
const url = `http://127.0.0.1:${Number(process.env.PORT) || loadConfig().port}/`;
const isUp = () =>
  fetch(url + 'ping', { signal: AbortSignal.timeout(1000) })
    .then(r => r.text())
    .then(
      t => t === 'cam-viewer',
      () => false,
    );

if (!(await isUp())) {
  // macOS denies the local network to background processes started from an unsigned app,
  // while Terminal has access. So the shortcut asks Terminal to start the server.
  if (process.argv.includes('--from-app')) {
    spawnSync('/usr/bin/open', ['-g', '-j', '-a', 'Terminal', path.join(ROOT, '.local', 'start.command')]);
    process.exit(0);
  }
  const out = fs.openSync(path.join(ROOT, 'server.log'), 'w');
  spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { detached: true, stdio: ['ignore', out, out] }).unref();
  for (let i = 0; i < 50 && !(await isUp()); i++) await new Promise(r => setTimeout(r, 200));
  if (!(await isUp())) {
    console.error('The server did not start:\n' + fs.readFileSync(path.join(ROOT, 'server.log'), 'utf8'));
    process.exit(1);
  }
}
if (process.argv.includes('--no-window')) process.exit(0);

const args = [`--app=${url}`, '--window-size=1400,900'];
if (mac) {
  const app = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].find(a => fs.existsSync(`/Applications/${a}.app`));
  spawnSync('/usr/bin/open', app ? ['-na', app, '--args', ...args] : [url]);
} else {
  const bin = ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'brave-browser', 'chromium', 'chromium-browser']
    .map(b => findProgram(b))
    .find(Boolean);
  const p = spawn(bin || 'xdg-open', bin ? args : [url], { detached: true, stdio: 'ignore' });
  p.on('error', () => console.log('Open in a browser: ' + url));
  p.unref();
}
console.log('Opened ' + url);
