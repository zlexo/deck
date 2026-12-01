import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../fixtures/gateway.mjs';

const PAGES = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));

// The house rules, on every page: the shared look, no native <select>, no
// confirm() (it answers false in Deck's webviews, silently), no em dashes.
test('every page loads the shared look and keeps the house rules', () => {
  for (const f of PAGES) {
    const html = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
    assert.match(html, /<link rel="stylesheet" href="\/deck\.css">/, `${f} loads deck.css`);
    assert.doesNotMatch(html, /<select[\s>]/i, `${f} has a native <select>`);
    assert.doesNotMatch(html, /\b(confirm|alert|prompt)\(/, `${f} calls a native dialog`);
    assert.doesNotMatch(html, /[\u2013\u2014]|&mdash;|&#8212;|&ndash;|&#8211;/, `${f} has an em or en dash`);
  }
  const sheet = fs.readFileSync(path.join(ROOT, 'public', 'deck.css'), 'utf8');
  assert.match(sheet, /scrollbar-width:\s*none/, 'no visible scrollbars');
  assert.match(sheet, /::-webkit-scrollbar\s*\{[^}]*display:\s*none/, 'in WebKit either');
});

// Deck's own pages open beside the rail in the home tab (deck.go), never as
// tabs of their own: no page may open one by its old tab id.
test("no page opens one of Deck's pages as a tab", () => {
  for (const f of PAGES) {
    const html = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
    assert.doesNotMatch(html, /['"`]v2-|vault-console/, `${f} opens a Deck page as a tab`);
  }
});
