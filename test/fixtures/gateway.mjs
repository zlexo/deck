// A real server.js on a free port, on a throwaway config: tools, projects and
// state as given, no background work, no vault, no claude CLI. Stopped and
// removed when the test ends.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homeEnv, spawnNode } from './env.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function gateway(t, { tools = [], projects = [], state = {}, env = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-look-'));
  const config = path.join(tmp, 'config');
  fs.mkdirSync(path.join(config, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(config, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(config, 'state.json'), JSON.stringify({ scanRoots: [], ...state }));
  for (const m of tools) fs.writeFileSync(path.join(config, 'tools', `${m.id}.json`), JSON.stringify({ name: m.id, cwd: tmp, ...m }));
  for (const p of projects) fs.writeFileSync(path.join(config, 'projects', `${p.id}.json`), JSON.stringify(p));

  const port = await freePort();
  const child = spawnNode(['server.js'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, ...homeEnv(tmp), PORT: String(port), DECK_CONFIG: config, DECK_DATA: path.join(tmp, 'data'),
           DECK_VAULT: path.join(tmp, 'vault'), DECK_NO_BACKGROUND: '1', DECK_CLI: 'off', ...env },
    stdio: 'ignore',
  });
  const origin = `http://localhost:${port}`;
  const raw = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, init);
  const api = (p, method = 'GET', body) => raw(p, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  t.after(async () => {
    await raw('/api/shutdown', { method: 'POST' }).catch(() => {});
    await sleep(300);
    child.killTree();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  for (const end = Date.now() + 10000; !(await api('/api/version').then(r => r.status === 200, () => false));) {
    if (Date.now() > end) throw new Error('the gateway did not answer');
    await sleep(100);
  }
  return { api, raw, port, origin, home: tmp };
}
