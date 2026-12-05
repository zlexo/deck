import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homeEnv, spawnNode } from '../fixtures/env.mjs';

// Opening a project site or a tool whose dev server is still starting gave a
// blank tab that never recovered (2026-11-30: Modplex Studio from Deck). The
// gateway now answers a site's start, and a tool's `ready`, only once the port
// takes connections, and a site's dev server log can be read. All on the real
// server.js.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const connects = (port, host = '127.0.0.1') => new Promise(resolve => {
  const s = net.connect({ port, host });
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

// Prints a line, waits `delay` ms, then serves on `port` (on `host`), like a
// dev server that needs a moment before it listens.
const SLOW = (port, delay, host = '127.0.0.1') => [process.execPath, '-e',
  `console.log('booting'); setTimeout(() => require('http').createServer((q, s) => s.end('page')).listen(${port}, '${host}', () => console.log('ready on ${port}')), ${delay})`];
// Prints why, then exits without ever listening.
const BROKEN = [process.execPath, '-e', "console.error('Error: Cannot find module vite'); process.exit(1)"];

async function gateway(t, { tools = [], projects = [], env = {} }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-site-open-'));
  const config = path.join(tmp, 'config');
  fs.mkdirSync(path.join(config, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(config, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(config, 'state.json'), JSON.stringify({ scanRoots: [] }));
  for (const m of tools) fs.writeFileSync(path.join(config, 'tools', `${m.id}.json`), JSON.stringify({ name: m.id, cwd: tmp, ...m }));
  for (const p of projects) fs.writeFileSync(path.join(config, 'projects', `${p.id}.json`), JSON.stringify(p));

  const port = await freePort();
  const child = spawnNode(['server.js'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, ...homeEnv(tmp), PORT: String(port), DECK_CONFIG: config, DECK_DATA: path.join(tmp, 'data'), DECK_VAULT: path.join(tmp, 'vault'), DECK_NO_BACKGROUND: '1', DECK_CLI: 'off', ...env },
    stdio: 'ignore',
  });
  const api = (p, method = 'GET') => fetch(`http://127.0.0.1:${port}${p}`, { method }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  t.after(async () => {
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: 'POST' }).catch(() => {});
    await sleep(300);
    child.killTree();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  for (const end = Date.now() + 10000; !(await api('/api/version').then(r => r.status === 200, () => false));) {
    if (Date.now() > end) throw new Error('the gateway did not answer');
    await sleep(100);
  }
  return { api, home: tmp };
}

const project = sites => ({ id: 'demo', name: 'Demo', repos: [], sites: sites.map(dev => ({ name: 'Demo site', url: `http://localhost:${dev.port}`, dev: { cwd: os.tmpdir(), ...dev } })) });
const site = (t, sites, env) => gateway(t, { projects: [project(sites)], env });

describe('opening a project site', () => {
  test('answers with the url only once the dev server takes connections', async t => {
    const port = await freePort();
    const { api } = await site(t, [{ port, cmd: SLOW(port, 1500) }]);
    const t0 = Date.now();
    const r = await api('/api/projects/demo/site/start/0', 'POST');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.url, `http://localhost:${port}`);
    assert.ok(await connects(port), `port ${port} refused a connection when the url came back after ${Date.now() - t0} ms`);
  });

  test('counts a dev server that listens on IPv6 only', async t => {
    const port = await freePort();
    const { api } = await site(t, [{ port, cmd: SLOW(port, 800, '::1') }], { DECK_READY_MS: '8000' });
    const r = await api('/api/projects/demo/site/start/0', 'POST');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(await connects(port, '::1'));
  });

  test('a dev server that exits first: an error with the end of its log, not a url', async t => {
    const port = await freePort();
    const { api } = await site(t, [{ port, cmd: BROKEN }], { DECK_READY_MS: '8000' });
    const r = await api('/api/projects/demo/site/start/0', 'POST');
    assert.equal(r.status, 504, JSON.stringify(r.body));
    assert.match(r.body.error, /^Demo site exited before it answered/);
    assert.ok(r.body.logs.some(l => l.includes('Cannot find module vite')), JSON.stringify(r.body.logs));
  });

  test('one that never listens: an error after the wait, with its log', async t => {
    const port = await freePort();
    const { api } = await site(t, [{ port, cmd: SLOW(port, 60000) }], { DECK_READY_MS: '1500' });
    const t0 = Date.now();
    const r = await api('/api/projects/demo/site/start/0', 'POST');
    assert.equal(r.status, 504, JSON.stringify(r.body));
    assert.match(r.body.error, new RegExp(`nothing answered on port ${port} after 2 s`));
    assert.ok(Date.now() - t0 >= 1400, 'it waited');
    assert.ok(r.body.logs.includes('booting'), JSON.stringify(r.body.logs));
  });
});

describe('a project site\'s log', () => {
  test('reads what its dev server printed, by the site\'s index', async t => {
    const a = await freePort(), b = await freePort();
    const { api } = await site(t, [{ port: a, cmd: SLOW(a, 0) }, { port: b, cmd: SLOW(b, 0) }]);
    assert.equal((await api('/api/projects/demo/site/start/1', 'POST')).status, 200);
    const one = (await api('/api/projects/demo/site/logs/1')).body;
    assert.equal(one.running, true);
    assert.equal(one.port, b);
    assert.ok(one.logs.includes(`ready on ${b}`), JSON.stringify(one.logs));
    const zero = (await api('/api/projects/demo/site/logs/0')).body;
    assert.equal(zero.running, false);
    assert.deepEqual(zero.logs, []);
    assert.equal((await api('/api/projects/demo/site/logs/7')).status, 404);
  });
});

describe('a tool\'s ready', () => {
  const tool = (port, cmd) => ({ id: 'slow', cmd, url: 'http://localhost:{port}', portKey: 'port', config: { port: { type: 'number', default: port } } });

  test('answers once the started tool takes connections', async t => {
    const port = await freePort();
    const { api } = await gateway(t, { tools: [tool(port, SLOW(port, 1500))] });
    assert.equal((await api('/api/tools/slow/start', 'POST')).status, 200);
    const r = await api('/api/tools/slow/ready');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(await connects(port));
  });

  test('a tool that exits first: an error with its log', async t => {
    const port = await freePort();
    const { api } = await gateway(t, { tools: [tool(port, BROKEN)], env: { DECK_READY_MS: '8000' } });
    await api('/api/tools/slow/start', 'POST');
    const r = await api('/api/tools/slow/ready');
    assert.equal(r.status, 504, JSON.stringify(r.body));
    assert.match(r.body.error, /^slow exited before it answered/);
    assert.ok(r.body.logs.some(l => l.includes('Cannot find module vite')));
  });
});

// The pages must wait for the gateway before they open the tab. Read from the
// files: what goes red if a page opens the tab first again.
describe('the pages open a tab only after the wait', () => {
  const fn = (file, name) => {
    const src = fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
    const at = src.indexOf(`async function ${name}(`);
    assert.ok(at >= 0, `${file} has ${name}`);
    return src.slice(at, src.indexOf('\n}\n', at));
  };
  const before = (body, first, then) => {
    const a = body.indexOf(first), b = body.indexOf(then);
    assert.ok(a >= 0 && b > a, `"${first}" comes before "${then}"`);
  };
  test('workspace: a site', () => before(fn('workspace.html', 'openSite'), '/site/start/', 'deck.tab('));
  test('workspace: a tool card', () => before(fn('workspace.html', 'openTool'), '/ready`', 'deck.tab('));
  test('home: a tool', () => before(fn('index.html', 'openToolById'), "/ready'", 'deck.tab('));
  test('home: a site of the main project', () => before(fn('index.html', 'openSite'), '/site/start/', 'deck.tab(`site:'));
});
