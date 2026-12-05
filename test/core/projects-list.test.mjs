import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { gateway, freePort, sleep } from '../fixtures/gateway.mjs';

// The projects list feeds the rail and the tab bar every few seconds, so it
// stays cheap (no git, no port probes) and says only what they need: each
// project's tool ids, and the servers and dev client Deck started for it
// that still run.
const server = port => [process.execPath, '-e', `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`];

test('the list names each project\'s tools and the servers Deck runs for it', async t => {
  const port = await freePort();
  const { api } = await gateway(t, {
    tools: [{ id: 'one', group: 'Demo', cmd: server(await freePort()) }, { id: 'two', projects: ['Demo', 'Other'], cmd: server(await freePort()) }, { id: 'stray', group: 'Nobody' }],
    projects: [
      { id: 'demo', name: 'Demo', repos: [], servers: [{ id: 'srv', label: 'Demo server', cmd: server(port), cwd: os.tmpdir(), port }] },
      { id: 'other', name: 'Other', repos: [] },
    ],
  });
  const list = async () => Object.fromEntries((await api('/api/projects')).body.projects.map(p => [p.id, p]));
  let p = await list();
  assert.deepEqual(p.demo.tools.sort(), ['one', 'two']);
  assert.deepEqual(p.other.tools, ['two']);
  assert.equal(p.demo.toolCount, 2);
  assert.deepEqual(p.demo.live, [], 'nothing started yet');

  const r = await api('/api/projects/demo/servers/srv/start', 'POST');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  p = await list();
  assert.deepEqual(p.demo.live, [{ kind: 'server', id: 'srv', label: 'Demo server' }]);
  assert.deepEqual(p.other.live, []);

  await api('/api/projects/demo/servers/srv/stop', 'POST');
  for (const end = Date.now() + 8000; (await list()).demo.live.length && Date.now() < end;) await sleep(100);
  assert.deepEqual((await list()).demo.live, [], 'gone once it has stopped');
});
