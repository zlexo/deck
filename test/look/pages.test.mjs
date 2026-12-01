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

describe("the home tab: Deck's pages and projects beside the rail", { skip }, () => {
  let gw;
  before(async () => {
    gw = await gateway(owner, {
      projects: [{ id: 'demo', name: 'Demo', color: '#f472b6', repos: [] }, { id: 'other', name: 'Other', color: '#38e1ff', repos: [] }],
    });
  });
  const home = (hash = '') => browser.page(`${gw.origin}/${hash}`, { width: 1280, height: 774, init: [FAKE_SHELL] });
  const ready = p => p.until(`document.querySelectorAll('.ritem[data-pid]').length === 2`);
  const opened = p => p.evaluate(`window.__shell.calls.filter(c => c[0] === 'open_tool')`);

  test('a page chosen in the rail loads beside it in the home tab, never as a tab of its own', async () => {
    const p = await home();
    try {
      await ready(p);
      const TITLES = { reviews: 'Reviews', apps: 'Apps', ci: 'CI', claude: 'Claude', vault: 'Vault' };
      for (const [name, title] of Object.entries(TITLES)) {
        await p.evaluate(`document.querySelector('.pg[data-page="${name}"]').click()`);
        await p.until(`document.getElementById('frame').getAttribute('src') === '/${name}.html' && document.getElementById('frame').contentDocument.title === '${title}'`);
        assert.equal(await p.evaluate('location.hash'), '#/' + name, 'the address says so, for a reload');
        assert.equal(await p.evaluate(`document.querySelector('.pg[data-page="${name}"]').classList.contains('on')`), true, `${name} is marked in the rail`);
        assert.equal(await p.evaluate(`document.getElementById('today').hidden`), true);
      }
      const box = await p.evaluate(`(() => { const f = document.getElementById('frame').getBoundingClientRect(), r = document.getElementById('rail').getBoundingClientRect(); return { left: f.left, rail: r.right, width: f.width }; })()`);
      assert.equal(box.left, box.rail, 'the page starts where the rail ends');
      assert.ok(box.width >= 1000, `and takes the rest: ${box.width}`);
      assert.deepEqual(await opened(p), [], 'no page opened as a tab');
      await p.evaluate(`document.getElementById('todaylink').click()`);
      await p.until(`!document.getElementById('today').hidden`);
      assert.equal(await p.evaluate(`document.getElementById('frame').getAttribute('src')`), 'about:blank', 'a page left behind is unloaded (pages poll)');
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  test('a project chosen in the rail opens beside it and the tab bar hears which; ⌘-click or a middle click opens it as its own tab', async () => {
    const p = await home();
    try {
      await ready(p);
      await p.evaluate(`document.querySelector('.ritem[data-pid="demo"]').click()`);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/workspace.html?p=demo'`);
      assert.equal(await p.evaluate(`document.querySelector('.ritem[data-pid="demo"]').classList.contains('on')`), true);
      const told = await p.evaluate(`window.__shell.emits.filter(e => e[0] === 'deck:home').map(e => e[1].project && e[1].project.id)`);
      assert.equal(told[told.length - 1], 'demo', 'deck:home names the project for the focus timer');
      assert.deepEqual(await opened(p), []);
      await p.evaluate(`document.querySelector('.ritem[data-pid="other"]').dispatchEvent(new MouseEvent('click', { metaKey: true, bubbles: true, cancelable: true }))`);
      await p.evaluate(`document.querySelector('.ritem[data-pid="other"]').dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))`);
      const tabs = await opened(p);
      assert.equal(tabs.length, 2);
      for (const [, a] of tabs) assert.deepEqual(a, { id: 'proj:other', name: 'Other', url: `${gw.origin}/workspace.html?p=other` });
      assert.equal(await p.evaluate('location.hash'), '#/p/demo', 'the home tab stays where it was');
    } finally { await p.close(); }
  });

  test('another tab asking for a page (deck:go) brings it up here, and a reload keeps the view', async () => {
    const p = await home();
    try {
      await ready(p);
      await p.evaluate(`window.__shell.fire('deck:go', { route: 'reviews' })`);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/reviews.html'`);
      await p.evaluate(`location.hash = '#/claude'`);
      await p.reload();
      await ready(p);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/claude.html'`);
      assert.equal(await p.evaluate(`document.querySelector('.pg[data-page="claude"]').classList.contains('on')`), true);
    } finally { await p.close(); }
  });

  test('⌘K opens the palette, and a page chosen there opens beside the rail', async () => {
    const p = await home();
    try {
      await ready(p);
      await p.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))`);
      await p.until(`document.getElementById('pal').classList.contains('show')`);
      await p.evaluate(`(() => { const q = document.getElementById('palq'); q.value = 'claude'; q.dispatchEvent(new Event('input')); })()`);
      await p.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/claude.html'`);
      assert.equal(await p.evaluate(`document.getElementById('pal').classList.contains('show')`), false);
      assert.deepEqual(await opened(p), []);
    } finally { await p.close(); }
  });
});

describe('the project page', { skip }, () => {
  let gw;
  // Mod Lab is a stub on this branch (no /api/modlab), so the page is told a
  // bench exists, to show its Mod Lab button.
  const BENCH = `(() => { const f = window.fetch; window.fetch = (u, o) => String(u).endsWith('/api/modlab')
    ? Promise.resolve(new Response(JSON.stringify({ benches: [{ project: 'demo' }] }), { headers: { 'content-type': 'application/json' } })) : f(u, o); })();`;
  before(async () => {
    gw = await gateway(owner, {
      tools: [{ id: 'solo', name: 'Solo tool', group: 'Solo', cmd: ['true'] }],
      projects: [
        { id: 'demo', name: 'Demo', color: '#f472b6', repos: [], sites: [
          { name: 'Home page', url: 'https://demo.example', state: 'live', stateKind: 'live' },
          { name: 'Studio', url: 'http://localhost:5999', state: 'local', cta: 'Open Studio', dev: { port: 5999, cmd: ['true'], cwd: '/tmp' } },
          { name: 'Shop', url: 'http://localhost:5998', state: 'not deployed', stateKind: 'off', dev: { port: 5998, cmd: ['true'], cwd: '/tmp' } }] },
        { id: 'client', name: 'Client', repos: [], devClient: { label: 'Run Client', cmd: ['true'], cwd: '/tmp' }, sites: [{ name: 'Site', url: 'http://localhost:5997' }] },
        { id: 'solo', name: 'Solo', match: ['Solo'], repos: [] },
      ],
    });
  });

  test('beside the rail, its Mod Lab button opens Mod Lab beside the rail too', async () => {
    const p = await browser.page(`${gw.origin}/#/p/demo`, { width: 1280, height: 774, init: [FAKE_SHELL, BENCH] });
    try {
      await p.until(`(() => { const d = document.getElementById('frame').contentDocument; return d && d.querySelector('[data-act="modlab"]'); })()`);
      assert.equal(await p.evaluate(`getComputedStyle(document.getElementById('frame').contentDocument.querySelector('a.back')).display`), 'none', 'no way back to draw: the rail is there');
      await p.evaluate(`document.getElementById('frame').contentDocument.querySelector('[data-act="modlab"]').click()`);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/modlab.html?p=demo'`);
      assert.equal(await p.evaluate('location.hash'), '#/modlab?p=demo');
      assert.deepEqual(await p.evaluate(`window.__shell.calls.filter(c => c[0] === 'open_tool')`), []);
    } finally { await p.close(); }
  });

  test('as a tab of its own, Mod Lab brings the home tab forward instead of opening a tab', async () => {
    const p = await browser.page(`${gw.origin}/workspace.html?p=demo`, { width: 1280, height: 774, init: [FAKE_SHELL, BENCH] });
    try {
      await p.until(`document.querySelector('[data-act="modlab"]')`);
      assert.notEqual(await p.evaluate(`getComputedStyle(document.querySelector('a.back')).display`), 'none', 'a way back to Deck');
      await p.evaluate(`document.querySelector('[data-act="modlab"]').click()`);
      await p.until(`window.__shell.emits.some(e => e[0] === 'deck:go')`);
      assert.deepEqual(await p.evaluate(`window.__shell.calls.filter(c => c[0] !== 'get_tabs')`), [['activate', { target: 'deck' }]]);
      assert.deepEqual(await p.evaluate(`window.__shell.emits.find(e => e[0] === 'deck:go')[1]`), { route: 'modlab?p=demo' });
    } finally { await p.close(); }
  });

  test('the main Open: the site being built, else the dev client, else the only tool', async () => {
    const label = async id => {
      const p = await browser.page(`${gw.origin}/workspace.html?p=${id}`, { width: 1280, height: 774, init: [FAKE_SHELL] });
      try { return await p.until(`(() => { const b = document.querySelector('.ph .acts .btn.primary'); return b && b.textContent.trim(); })()`); }
      finally { await p.close(); }
    };
    assert.equal(await label('demo'), 'Open Studio', 'the local site Deck runs, not the live one or the one not deployed');
    assert.equal(await label('client'), 'Run Client', 'a dev client comes first');
    assert.equal(await label('solo'), 'Open Solo tool', 'a one-tool project opens its tool');
  });
});

describe("Deck's other pages beside the rail", { skip }, () => {
  test("the Vault page's link to Apps opens Apps beside the rail", async () => {
    const gw = await gateway(owner);
    const fs = await import('node:fs'), path = await import('node:path');
    fs.mkdirSync(path.join(gw.home, 'vault', 'Daily'), { recursive: true }); // a vault Deck can read (DECK_VAULT)
    const p = await browser.page(`${gw.origin}/#/vault`, { width: 1280, height: 774, init: [FAKE_SHELL] });
    try {
      await p.until(`(() => { const d = document.getElementById('frame').contentDocument; return d && d.querySelector('[data-apps]'); })()`, 15000);
      await p.evaluate(`document.getElementById('frame').contentDocument.querySelector('[data-apps]').click()`);
      await p.until(`document.getElementById('frame').getAttribute('src') === '/apps.html'`);
      assert.equal(await p.evaluate('location.hash'), '#/apps');
      assert.deepEqual(await p.evaluate(`window.__shell.calls.filter(c => c[0] === 'open_tool')`), []);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });

  test('every page loads beside the rail without a script error', async () => {
    const gw = await gateway(owner, { projects: [{ id: 'demo', name: 'Demo', repos: [] }] });
    for (const r of ['reviews', 'apps', 'modlab', 'ci', 'claude', 'vault', 'p/demo']) {
      const p = await browser.page(`${gw.origin}/#/${r}`, { width: 1280, height: 774, init: [FAKE_SHELL] });
      try {
        await p.until(`(() => { const d = document.getElementById('frame').contentDocument; return d && d.readyState === 'complete' && d.querySelector('h1'); })()`, 15000);
        await sleep(900);
        assert.deepEqual(p.errors, [], r);
        // Pages catch their own failures and print the message: none may show one.
        const text = await p.evaluate(`document.getElementById('frame').contentDocument.body.innerText`);
        assert.doesNotMatch(text, /TypeError|ReferenceError|Cannot read propert|is not defined|is not a function/, `${r} shows a script failure`);
        assert.equal(await p.evaluate(`document.getElementById('frame').contentDocument.documentElement.classList.contains('embedded')`), true, `${r} knows it is beside the rail`);
      } finally { await p.close(); }
    }
  });
});
