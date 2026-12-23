// Creates a desktop shortcut: an app on macOS, a .desktop file on Linux.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, findProgram } from '../lib/config.mjs';

const run = (cmd, args) =>
  execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
const attempt = f => {
  try {
    return f();
  } catch {
    return '';
  }
};
const mac = process.platform === 'darwin';
const locale = mac ? attempt(() => run('defaults', ['read', '-g', 'AppleLocale'])) : process.env.LANG || '';
const name = process.argv[2] || (locale.startsWith('uk') ? 'Камери' : 'Cameras');
const node = findProgram('node') || process.execPath; // the PATH entry survives package updates
const launch = path.join(ROOT, 'scripts', 'launch.mjs');
const sh = s => `'${s.replaceAll("'", `'\\''`)}'`;

if (mac) {
  const id = 'local.dahua-cam-viewer';
  const app = path.join(os.homedir(), 'Desktop', name + '.app'),
    plist = path.join(app, 'Contents', 'Info.plist');
  if (fs.existsSync(app) && attempt(() => run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist])) !== id) {
    console.error(`${app} already exists and is not ours. Remove it or pass another name: node scripts/shortcut.mjs "My cameras"`);
    process.exit(1);
  }
  fs.mkdirSync(path.join(ROOT, '.local'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, '.local', 'start.command'),
    `#!/bin/bash\n${sh(node)} ${sh(launch)} || read -n 1 -s -r -p "Press any key..."\n`,
    { mode: 0o755 },
  );
  const as = s => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  fs.rmSync(app, { recursive: true, force: true });
  run('osacompile', [
    '-o',
    app,
    '-e',
    'try',
    '-e',
    `do shell script ${as(`${sh(node)} ${sh(launch)} --from-app 2>&1`)}`,
    '-e',
    'on error m',
    '-e',
    `display alert ${as(name)} message m`,
    '-e',
    'end try',
  ]);
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.icns'), path.join(app, 'Contents', 'Resources', 'applet.icns'));
  fs.rmSync(path.join(app, 'Contents', 'Resources', 'Assets.car'), { force: true });
  attempt(() => run('/usr/libexec/PlistBuddy', ['-c', 'Delete :CFBundleIconName', plist]));
  attempt(() => run('/usr/libexec/PlistBuddy', ['-c', `Add :CFBundleIdentifier string ${id}`, plist]));
  run('codesign', ['--force', '-s', '-', app]);
  console.log('Shortcut: ' + app);
} else {
  const q = s => `"${s.replace(/[\\"$`]/g, '\\$&')}"`;
  const text = `[Desktop Entry]\nType=Application\nName=${name}\nExec=${q(node)} ${q(launch)}\nIcon=${path.join(ROOT, 'assets', 'icon.png')}\nTerminal=false\nCategories=AudioVideo;Video;\n`;
  const desktop = attempt(() => run('xdg-user-dir', ['DESKTOP'])) || path.join(os.homedir(), 'Desktop');
  const menu = path.join(os.homedir(), '.local', 'share', 'applications');
  fs.mkdirSync(menu, { recursive: true });
  for (const dir of [menu, desktop].filter(d => fs.existsSync(d))) {
    const f = path.join(dir, 'dahua-cam-viewer.desktop');
    fs.writeFileSync(f, text, { mode: 0o755 });
    attempt(() => run('gio', ['set', f, 'metadata::trusted', 'true'])); // GNOME asks to trust desktop files otherwise
    console.log('Shortcut: ' + f);
  }
}
