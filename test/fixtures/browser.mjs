// One headless Chrome for the page tests, spoken to over the DevTools protocol
// with Node's own WebSocket: nothing to install. Muted, with a mock keychain
// (a fresh profile otherwise asks the macOS keychain on the user's screen),
// and a throwaway profile removed afterwards. launch() answers null when no
// Chrome is installed, so the tests that need one skip instead of failing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CANDIDATES = [
  process.env.DECK_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);

export const chromePath = () => CANDIDATES.find(f => fs.existsSync(f)) || null;

// A stand-in for the native shell's API in a page: every invoke and emit is
// recorded on window.__shell, answers come from window.__shell.answers, and
// window.__shell.fire(name, payload) delivers an event to the page's listeners.
export const FAKE_SHELL = `(() => {
  const shell = window.__shell = { calls: [], emits: [], listeners: {}, answers: {} };
  shell.fire = (name, payload) => (shell.listeners[name] || []).forEach(cb => cb({ payload }));
  window.__TAURI__ = {
    core: { invoke: (cmd, args) => { shell.calls.push([cmd, args || {}]); return Promise.resolve(shell.answers[cmd] ?? null); } },
    event: {
      listen: (name, cb) => { (shell.listeners[name] ||= []).push(cb); return Promise.resolve(() => {}); },
      emit: (name, payload) => { shell.emits.push([name, payload]); shell.fire(name, payload); return Promise.resolve(); },
    },
  };
})();`;

export async function launch() {
  const bin = chromePath();
  if (!bin) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-look-chrome-'));
  const child = spawn(bin, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    '--mute-audio', '--use-mock-keychain', '--password-store=basic',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], detached: true }); // its own process group: close() takes every helper with it
  const port = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not start: ${err}`)), 15000);
    child.stderr.on('data', d => {
      err += d;
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(err);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited (${code}): ${err}`)); });
  });
  const base = `http://127.0.0.1:${port}`;

  async function page(url, { width = 1280, height = 820, init = [] } = {}) {
    const target = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0;
    const pending = new Map(), waiters = [];
    const console_ = [], errors = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id); pending.delete(m.id);
        m.error ? reject(new Error(`${m.error.message} ${m.error.data || ''}`)) : resolve(m.result);
      } else if (m.method) {
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled') console_.push(m.params.args.map(a => a.value ?? a.description).join(' '));
        for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m.params); }
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const next = method => new Promise(resolve => waiters.push({ method, resolve }));
    await send('Page.enable');
    await send('Runtime.enable');
    // A page that navigates must not hide the others (headless quirk).
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    for (const source of [].concat(init)) await send('Page.addScriptToEvaluateOnNewDocument', { source });
    // A load that never comes (a change of the #hash alone is not a load)
    // fails the test instead of hanging it.
    const loadOf = async (start, what) => {
      const loaded = next('Page.loadEventFired');
      await start();
      let timer;
      await Promise.race([loaded, new Promise((_, j) => { timer = setTimeout(() => j(new Error(`no load event for ${what} in 15 s`)), 15000); })]).finally(() => clearTimeout(timer));
    };
    const go = u => loadOf(() => send('Page.navigate', { url: u }), u);
    const reload = () => loadOf(() => send('Page.reload'), 'a reload');
    await go(url);
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    // Waits until the expression is truthy; answers its value.
    const until = async (expression, ms = 8000) => {
      const end = Date.now() + ms;
      for (;;) {
        const v = await evaluate(expression).catch(() => undefined);
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for: ${expression}`);
        await new Promise(r => setTimeout(r, 50));
      }
    };
    const shot = async (file, opts = {}) => {
      const r = await send('Page.captureScreenshot', { format: file.endsWith('.jpg') ? 'jpeg' : 'png', quality: file.endsWith('.jpg') ? 88 : undefined, ...opts });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    };
    const resize = (w, h, dpr = 1) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    const close = async () => { try { ws.close(); } catch {} await fetch(`${base}/json/close/${target.id}`).catch(() => {}); };
    return { send, evaluate, until, go, reload, shot, resize, close, errors, console: console_ };
  }

  // Chrome and all its helpers: SIGTERM to the group, then SIGKILL to what is
  // left, then the profile (a helper may still be writing to it for a moment).
  async function close() {
    const exited = child.exitCode !== null ? Promise.resolve() : new Promise(r => child.once('exit', r));
    try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  return { page, close, pid: child.pid };
}
