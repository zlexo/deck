// The environment child processes get. The installed app starts the gateway
// with launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), where gh, npm, node,
// bun and Homebrew's tools do not exist; a terminal has them all. Without this,
// everything works under `node server.js` and fails in the app.
//
// On Windows the gateway gets the user's whole PATH from Explorer or the
// terminal, so nothing is added there: the list is only cleaned up (split on
// ";", each folder once whatever its case), and a command is found with
// PATHEXT (lib/core/win.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWindows, commandFiles } from './win.mjs';

const FRONT = isWindows ? [] : ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin')];
const BASE = isWindows ? [] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export function toolPath(current = process.env.PATH || '') {
  const seen = new Set();
  const out = [];
  for (const dir of [...FRONT, ...current.split(path.delimiter), ...BASE]) {
    const key = isWindows ? dir.toLowerCase() : dir;
    if (!dir || seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out.join(path.delimiter);
}

// On Windows the variable may be spelled Path; the copy keeps one PATH, so a
// child never gets two that disagree.
export function toolEnv(extra = {}) {
  const env = { ...process.env };
  if (isWindows) for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  return { ...env, PATH: toolPath(), ...extra };
}

// Absolute path of a command on toolPath(), or null.
export function which(cmd) {
  if (isWindows) return commandFiles(cmd, { env: { PATH: toolPath(), PATHEXT: process.env.PATHEXT } })[0] || null;
  if (cmd.includes('/')) return fs.existsSync(cmd) ? cmd : null;
  for (const dir of toolPath().split(':')) {
    const f = path.join(dir, cmd);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return null;
}

// Every executable of that name on toolPath(), in PATH order, each real file
// once (two folders often link to the same install).
export function whichAll(cmd) {
  const out = [], seen = new Set();
  const found = isWindows
    ? commandFiles(cmd, { env: { PATH: toolPath(), PATHEXT: process.env.PATHEXT } })
    : toolPath().split(':').map(dir => path.join(dir, cmd)).filter(f => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
  for (const f of found) {
    try {
      const real = fs.realpathSync(f);
      const key = isWindows ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    } catch {}
  }
  return out;
}
