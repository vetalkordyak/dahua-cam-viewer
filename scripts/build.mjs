// Builds ready-to-run packages from the same source for every system:
//   node scripts/build.mjs win-x64 | darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64
// A package is this program plus the official Node.js runtime from nodejs.org (checksum verified).
// macOS packages must be built on macOS, AppImage on Linux; Windows can be built on either (needs "zip").
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const NODE = 'v24';
const APPIMAGETOOL = 'https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] || `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
const [os, arch] = target.split('-');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const DIST = path.join(ROOT, 'dist'),
  WORK = path.join(DIST, 'work-' + target);
const run = (cmd, args, opt) => execFileSync(cmd, args, { stdio: 'inherit', ...opt });
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
async function nodeRuntime(dst) {
  const base = `https://nodejs.org/dist/latest-${NODE}.x/`;
  const ext = os === 'win' ? 'zip' : 'tar.gz';
  const line = (await download(base + 'SHASUMS256.txt'))
    .toString()
    .split('\n')
    .find(l => l.endsWith(`-${os}-${arch}.${ext}`));
  const [sum, name] = line.trim().split(/\s+/),
    data = await download(base + name);
  if (crypto.createHash('sha256').update(data).digest('hex') !== sum) throw new Error('Wrong checksum of ' + name);
  const file = path.join(WORK, name),
    dir = name.replace('.' + ext, '');
  fs.writeFileSync(file, data);
  const inside = os === 'win' ? `${dir}/node.exe` : `${dir}/bin/node`;
  if (ext === 'zip' && process.platform !== 'win32') run('unzip', ['-q', file, inside, `${dir}/LICENSE`, '-d', WORK]);
  else run('tar', ['-xf', file, '-C', WORK, inside, `${dir}/LICENSE`]);
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(WORK, inside), path.join(dst, path.basename(inside)));
  fs.copyFileSync(path.join(WORK, dir, 'LICENSE'), path.join(dst, 'NODE_LICENSE'));
  console.log('Runtime: ' + name);
}
function appFiles(dst) {
  for (const f of ['server.mjs', 'package.json', 'lib', 'public', 'assets/icon.png', 'scripts/launch.mjs'])
    fs.cpSync(path.join(ROOT, f), path.join(dst, f), { recursive: true });
}

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const out = path.join(DIST, `Cameras-${version}-${{ win: 'Windows', darwin: 'macOS', linux: 'Linux' }[os]}-${arch}`);

if (os === 'win') {
  const dir = path.join(WORK, 'Cameras');
  appFiles(path.join(dir, 'app'));
  await nodeRuntime(path.join(dir, 'app'));
  write(
    path.join(dir, 'Cameras.bat'),
    [
      '@echo off',
      'title Cameras',
      'cd /d "%~dp0"',
      'if not exist "app\\node.exe" (',
      '  echo Please unpack the whole ZIP archive first, then open Cameras.bat from the unpacked folder.',
      '  pause',
      '  exit /b 1',
      ')',
      'echo Opening cameras...',
      '"app\\node.exe" "app\\scripts\\launch.mjs" %* || pause',
      '',
    ].join('\r\n'),
  );
  fs.rmSync(out + '.zip', { force: true });
  if (process.platform === 'win32') run('tar', ['-a', '-cf', out + '.zip', 'Cameras'], { cwd: WORK });
  else run('zip', ['-qr', out + '.zip', 'Cameras'], { cwd: WORK });
} else if (os === 'darwin') {
  const app = path.join(WORK, 'Cameras.app'),
    res = path.join(app, 'Contents', 'Resources');
  appFiles(path.join(res, 'app'));
  await nodeRuntime(path.join(res, 'app'));
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.icns'), path.join(res, 'icon.icns'));
  const bin = path.join(app, 'Contents', 'MacOS', 'Cameras');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  const cpu = arch === 'x64' ? 'x86_64' : 'arm64';
  run('xcrun', ['swiftc', '-O', '-target', `${cpu}-apple-macos13.5`, '-o', bin, path.join(ROOT, 'scripts', 'macos', 'main.swift')]);
  const keys = {
    CFBundleName: 'Cameras',
    CFBundleExecutable: 'Cameras',
    CFBundleIdentifier: 'io.github.dahua-cam-viewer',
    CFBundleIconFile: 'icon',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: '13.5',
    NSLocalNetworkUsageDescription: 'To show video from your camera recorder.',
  };
  write(
    path.join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(keys)
  .map(([k, v]) => `<key>${k}</key><string>${v}</string>`)
  .join('\n')}
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`,
  );
  run('codesign', ['--force', '-s', '-', app]); // ad-hoc: there is no paid Apple developer certificate
  fs.rmSync(out + '.zip', { force: true });
  run('ditto', ['-c', '-k', '--keepParent', app, out + '.zip']);
} else {
  const dir = path.join(WORK, 'AppDir');
  appFiles(path.join(dir, 'app'));
  await nodeRuntime(path.join(dir, 'app'));
  write(
    path.join(dir, 'AppRun'),
    '#!/bin/sh\nA="$(dirname "$(readlink -f "$0")")/app"\nexec "$A/node" "$A/scripts/launch.mjs" --foreground "$@"\n',
    0o755,
  );
  write(
    path.join(dir, 'cameras.desktop'),
    '[Desktop Entry]\nType=Application\nName=Cameras\nExec=AppRun\nIcon=cameras\nCategories=AudioVideo;Video;\n',
  );
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.png'), path.join(dir, 'cameras.png'));
  const a = { x64: 'x86_64', arm64: 'aarch64' },
    tool = path.join(WORK, 'appimagetool');
  fs.writeFileSync(tool, await download(`${APPIMAGETOOL}${a[process.arch]}.AppImage`), { mode: 0o755 });
  run(tool, ['--appimage-extract-and-run', '--no-appstream', dir, out + '.AppImage'], { env: { ...process.env, ARCH: a[arch] } });
}
fs.rmSync(WORK, { recursive: true, force: true });
console.log(
  'Done: ' +
    fs
      .readdirSync(DIST)
      .filter(f => f.startsWith(path.basename(out)))
      .join(', '),
);
