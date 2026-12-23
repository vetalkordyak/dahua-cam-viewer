// Local settings (config.json) and password storage. Neither is ever committed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.CAM_VIEWER_DIR || ROOT;
const FILE = path.join(DIR, 'config.json');
const PASSWORD_FILE = path.join(DIR, '.password');

const DEFAULTS = {
  port: 8787,
  host: '',
  user: '',
  httpPort: 80,
  rtspPort: 554,
  rtspTls: false,
  aspect: 16 / 9,
  lang: 'auto',
  ffmpeg: '',
  passwordService: 'dahua-cam-viewer', // Keychain / Secret Service entry name
  channels: [], // detected on the recorder: { id, name, ptz }
  cameras: {}, // local overrides by channel id: { name, hidden, ptz }
};

export function loadConfig() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Cannot read ${FILE}: ${e.message}`);
  }
  return { ...DEFAULTS, ...saved };
}

export function saveConfig(cfg) {
  const changed = Object.entries(cfg).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(DEFAULTS[k]));
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(Object.fromEntries(changed), null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(FILE + '.tmp', FILE);
}

// The system keychain is used when there is one; otherwise a file readable only by the owner.
const run = (cmd, args, input) => execFileSync(cmd, args, { input, stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 }).toString();
const keychain = {
  darwin: {
    get: (s, u) => run('/usr/bin/security', ['find-generic-password', '-s', s, '-a', u, '-w']),
    set: (s, u, p) => run('/usr/bin/security', ['add-generic-password', '-U', '-s', s, '-a', u, '-w', p]),
  },
  linux: {
    get: (s, u) => run('secret-tool', ['lookup', 'service', s, 'account', u]),
    set: (s, u, p) => run('secret-tool', ['store', '--label', s, 'service', s, 'account', u], p),
  },
}[process.env.CAM_VIEWER_DIR ? 'none' : process.platform];

export function readPassword(cfg) {
  if (process.env.CAM_VIEWER_PASSWORD) return process.env.CAM_VIEWER_PASSWORD;
  try {
    return fs.readFileSync(PASSWORD_FILE, 'utf8').replace(/\r?\n$/, '');
  } catch {}
  try {
    return keychain.get(cfg.passwordService, cfg.user).replace(/\r?\n$/, '');
  } catch {
    return '';
  }
}

export function savePassword(cfg, password) {
  try {
    keychain.set(cfg.passwordService, cfg.user, password);
    if (keychain.get(cfg.passwordService, cfg.user).replace(/\r?\n$/, '') === password) {
      fs.rmSync(PASSWORD_FILE, { force: true });
      return;
    }
  } catch {}
  fs.rmSync(PASSWORD_FILE, { force: true });
  fs.writeFileSync(PASSWORD_FILE, password + '\n', { mode: 0o600 });
}

export function findProgram(name, preferred) {
  const dirs = [...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  for (const f of [preferred, ...dirs.filter(Boolean).map(d => path.join(d, name))]) {
    try {
      if (f) return (fs.accessSync(f, fs.constants.X_OK), f);
    } catch {}
  }
  return null;
}
