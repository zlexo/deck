// Where Deck v2 keeps things. Never derive a path from import.meta.url under
// lib/: inside the Bun-compiled gateway it points into Bun's virtual
// filesystem, not the checkout. server.js and bin/deck.mjs set the root.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isWindows } from './win.mjs';

let root = process.env.DECK_ROOT || path.join(os.homedir(), 'yt', 'deck');

export function setDeckRoot(dir) { if (dir) root = dir; }
export function deckRoot() { return root; }

// "~" alone or before a folder; on Windows a backslash ends it too.
const TILDE = isWindows ? /^~(?=[\\/]|$)/ : /^~(?=\/|$)/;

// On Windows the rest is joined on, so "~/code" reads C:\Users\me\code, not
// C:\Users\me/code.
export function expandHome(p) {
  if (typeof p !== 'string' || !TILDE.test(p)) return p;
  return isWindows ? path.join(os.homedir(), p.slice(1)) : p.replace(TILDE, os.homedir());
}

export function tildify(p) {
  const home = os.homedir();
  const under = s => s === home || s.startsWith(home + '/') || (isWindows && s.startsWith(home + '\\'));
  return typeof p === 'string' && under(p) ? '~' + p.slice(home.length) : p;
}

// Records, logs and ledgers. DECK_DATA moves it (every test sets it). On
// Windows the default is the roaming app data folder, %APPDATA%\Deck.
export function dataDir() {
  if (process.env.DECK_DATA) return expandHome(process.env.DECK_DATA);
  if (isWindows) return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Deck');
  return expandHome('~/Library/Application Support/Deck');
}
export function dataPath(...parts) { return path.join(dataDir(), ...parts); }

// Deck's own config: the tool and project manifests, the quick folders and
// state.json. It lives outside the checkout, so the repo carries nobody's
// setup. DECK_CONFIG moves it; by default it sits in the data folder.
export const CONFIG_ITEMS = ['tools', 'projects', 'folders.json', 'state.json'];

export function configDir() {
  return expandHome(process.env.DECK_CONFIG || path.join(dataDir(), 'config'));
}

// Where one config item is read from and written to. The config folder wins.
// A checkout that still holds the item (a Deck set up before the move) is the
// fallback until `deck config migrate` copies it over. With neither, the
// config folder, so a first write lands there.
export function configSource(name) {
  if (fs.existsSync(path.join(configDir(), name))) return 'config';
  if (fs.existsSync(path.join(root, name))) return 'checkout';
  return 'none';
}
export function configPath(name) {
  return path.join(configSource(name) === 'checkout' ? root : configDir(), name);
}

// True when `child` is `parent` itself or somewhere below it, compared after
// resolving, so "a/../../b" cannot pass as being inside "a".
export function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}
