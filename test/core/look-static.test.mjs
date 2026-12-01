import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gateway, ROOT } from '../fixtures/gateway.mjs';

// Every page wears one stylesheet and the three self-hosted font families
// (Deck runs offline). The gateway serves them; a page whose stylesheet 404s
// renders as bare HTML, so the types and the refusals are pinned here.
const PAGES = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));

test('the gateway serves the shared stylesheet, script and fonts with their types', async t => {
  const { raw } = await gateway(t);
  const css = await raw('/deck.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  assert.match(css.headers.get('cache-control'), /no-store/, 'read live, like the pages');
  const sheet = await css.text();
  assert.match(sheet, /--teal:\s*#2dd4bf/, "Studio's Live Teal");
  const js = await raw('/deck.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /^text\/javascript/);
  const faces = [...sheet.matchAll(/url\(\/fonts\/([\w.-]+\.woff2)\)/g)].map(m => m[1]);
  assert.ok(faces.length >= 9, `the stylesheet names its faces (${faces.length})`);
  for (const f of faces) {
    const r = await raw('/fonts/' + f);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers.get('content-type'), 'font/woff2', f);
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString(), 'wOF2', `${f} is a WOFF2 file`);
  }
});

test('nothing outside public/ and public/fonts is served', async t => {
  const { raw } = await gateway(t);
  for (const p of ['/fonts/../server.js', '/..%2Fserver.js', '/server.js', '/package.json', '/nothing.css', '/fonts/nothing.woff2', '/fonts/OFL-unbounded.txt'])
    assert.equal((await raw(p)).status, 404, p);
});

test('the three font families ship with their licence', () => {
  const dir = path.join(ROOT, 'public', 'fonts');
  for (const family of ['instrument-sans', 'unbounded', 'silkscreen']) {
    assert.ok(fs.readdirSync(dir).some(f => f.startsWith(family) && f.endsWith('.woff2')), family);
    assert.match(fs.readFileSync(path.join(dir, `OFL-${family}.txt`), 'utf8'), /SIL Open Font License, Version 1\.1/, family);
  }
});
