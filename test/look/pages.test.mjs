import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, FAKE_SHELL } from '../fixtures/browser.mjs';
import { gateway, freePort, sleep } from '../fixtures/gateway.mjs';

// Deck's pages in a real browser, on the real server.js: one headless Chrome
// for this whole file (muted, throwaway profile), the native shell replaced
// by a recorder (FAKE_SHELL) so every invoke and event a page makes can be
// read back. Skipped where no Chrome is installed.
const browser = await launch();
const skip = browser ? false : 'no Chrome installed';
const cleanup = [];
const owner = { after: f => cleanup.push(f) }; // gateway() hands its teardown here
after(async () => {
  for (const f of cleanup.reverse()) await f();
  if (browser) await browser.close();
});

// A stand-in tool: a web server that says who it is.
const server = (port, text = 'stand-in') => [process.execPath, '-e',
  `require('http').createServer((q, s) => s.end(${JSON.stringify(text)})).listen(${port}, '127.0.0.1')`];
const tabs = (list, active = 'deck') => `window.__shell.answers.get_tabs = ${JSON.stringify({ tabs: list, active })};`;

describe('the tab bar', { skip }, () => {
  let gw, port;
  before(async () => {
    port = await freePort();
    gw = await gateway(owner, {
      tools: [{ id: 'stand', name: 'Stand-in', group: 'Demo', cmd: server(port), url: `http://localhost:${port}`, port }],
      projects: [{ id: 'demo', name: 'Demo', color: '#f472b6', match: ['Demo'], repos: [] }],
    });
    const r = await gw.api('/api/tools/stand/start', 'POST');
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test('renders its tabs, a live dot on a running tool and the project swatch, without a script error', async () => {
    const p = await browser.page(`${gw.origin}/chrome.html`, { width: 1280, height: 46,
      init: [FAKE_SHELL, tabs([{ id: 'stand', name: 'Stand-in' }, { id: 'proj:demo', name: 'Demo' }])] });
    try {
      await p.until(`document.querySelector('.tab[data-id="stand"] .dot.live')`);
      assert.equal(await p.evaluate(`document.querySelector('.tab[data-id="deck"]').classList.contains('on')`), true, 'the home tab is the open one');
      assert.match(await p.until(`document.querySelector('.tab[data-id="stand"] .sw').getAttribute('style')`), /#f472b6/, "the tool's project colour");
      assert.equal(await p.evaluate(`!!document.querySelector('.tab[data-id="proj:demo"] .dot')`), false, 'a project tab has no live dot');
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  test('a tab click activates it and its close button closes it, through the shell', async () => {
    const p = await browser.page(`${gw.origin}/chrome.html`, { width: 1280, height: 46, init: [FAKE_SHELL, tabs([{ id: 'stand', name: 'Stand-in' }])] });
    try {
      await p.until(`document.querySelector('.tab[data-id="stand"]')`);
      await p.evaluate(`document.querySelector('.tab[data-id="stand"] .nm').click()`);
      await p.evaluate(`document.querySelector('[data-close="stand"]').click()`);
      const calls = await p.evaluate(`window.__shell.calls.filter(c => c[0] !== 'get_tabs')`);
      assert.deepEqual(calls, [['activate', { target: 'stand' }], ['close_tool', { id: 'stand' }]]);
    } finally { await p.close(); }
  });

  test('the focus timer starts and pauses, and a project opened as a tab starts it on that project', async () => {
    const p = await browser.page(`${gw.origin}/chrome.html`, { width: 1280, height: 46, init: [FAKE_SHELL, tabs([])] });
    try {
      await p.until(`document.querySelector('#t-go')`);
      await p.evaluate(`document.getElementById('t-go').click()`);
      assert.equal(await p.evaluate(`document.getElementById('timer').classList.contains('run')`), true, 'started');
      await p.evaluate(`document.getElementById('t-go').click()`);
      assert.equal(await p.evaluate(`document.getElementById('timer').classList.contains('run')`), false, 'paused');
      await p.evaluate(`document.getElementById('t-stop').click()`);
      // A project tab opening (new to the bar) starts the clock on it.
      await p.evaluate(`window.__shell.fire('tabs:changed', { tabs: [{ id: 'proj:demo', name: 'Demo' }], active: 'proj:demo' })`);
      assert.equal(await p.evaluate(`document.getElementById('timer').classList.contains('run')`), true, 'a fresh project tab starts it');
      assert.equal(await p.evaluate(`document.getElementById('t-proj').textContent`), 'Demo');
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  test('choosing a project in the rail does not start the timer, and a running one follows it', async () => {
    const p = await browser.page(`${gw.origin}/chrome.html`, { width: 1280, height: 46, init: [FAKE_SHELL, tabs([])] });
    try {
      await p.until(`document.querySelector('#t-go')`);
      await p.evaluate(`window.__shell.fire('deck:home', { project: { id: 'demo', name: 'Demo' } })`);
      assert.equal(await p.evaluate(`document.getElementById('timer').classList.contains('run')`), false, 'the rail does not start it');
      assert.equal(await p.evaluate(`document.getElementById('t-proj').textContent`), 'Demo', 'it names the project in view');
      await p.evaluate(`document.getElementById('t-go').click()`);
      await p.evaluate(`window.__shell.fire('deck:home', { project: { id: 'other', name: 'Other' } })`);
      assert.equal(await p.evaluate(`document.getElementById('t-proj').textContent`), 'Other', 'a running clock follows the project in view');
      assert.ok((await p.evaluate(`window.__shell.emits.map(e => e[0])`)).includes('deck:ask'), 'it asks the home tab what it shows');
    } finally { await p.close(); }
  });

  test('the timer modes open inline in the bar and switch the mode', async () => {
    const p = await browser.page(`${gw.origin}/chrome.html`, { width: 1280, height: 46, init: [FAKE_SHELL, tabs([])] });
    try {
      await p.until(`document.querySelector('#t-mode')`);
      await p.evaluate(`document.getElementById('t-mode').click()`);
      // Reachable where it is drawn: the button under its own centre is itself,
      // inside the bar's 46px (the webview is no taller than that).
      const hit = await p.evaluate(`(() => { const b = document.querySelector('#modes [data-mode="flow"]'), r = b.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2; return { y, height: r.height, same: document.elementFromPoint(x, y) === b }; })()`);
      assert.ok(hit.same && hit.y > 0 && hit.y < 46 && hit.height >= 20, `the Flow button is clickable inside the bar: ${JSON.stringify(hit)}`);
      await p.evaluate(`document.querySelector('#modes [data-mode="flow"]').click()`);
      assert.equal(await p.evaluate(`document.getElementById('t-clock').textContent`), '00:00', 'Flow counts up from zero');
      assert.equal(await p.evaluate(`document.getElementById('modes').hidden`), true, 'and the row closes');
    } finally { await p.close(); }
  });
});
