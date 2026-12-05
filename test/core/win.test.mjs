import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnNode } from '../fixtures/env.mjs';
import { quoteArg, cmdLine, commandFiles, spawnCommand } from '../../lib/core/win.mjs';

// lib/core/win.mjs, how Deck starts and stops commands on Windows. The quoting
// rules are plain functions and run everywhere; what needs cmd.exe or a
// console runs on Windows only.
const WIN = process.platform === 'win32';
const windowsOnly = !WIN && 'Windows only: cmd.exe and consoles';
const WIN_MJS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'core', 'win.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-win-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

test('quoteArg: quoted the way a program\'s C runtime splits its command line back up', () => {
  assert.equal(quoteArg('plain'), '"plain"');
  assert.equal(quoteArg('two words'), '"two words"');
  assert.equal(quoteArg(''), '""');
  assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteArg('C:\\dir\\'), '"C:\\dir\\\\"', 'a trailing backslash is doubled before the closing quote');
  assert.equal(quoteArg('a\\"b'), '"a\\\\\\"b"', 'backslashes before a quote are doubled, then the quote escaped');
  assert.equal(quoteArg('a\\b'), '"a\\b"', 'other backslashes stay as they are');
});

test('cmdLine: every character cmd.exe acts on gets a caret, twice for a node_modules\\.bin shim', () => {
  assert.equal(cmdLine('C:\\x\\run.cmd', ['a&b']), 'C:\\x\\run.cmd ^"a^&b^"');
  assert.equal(cmdLine('C:\\Program Files\\x.cmd', []), 'C:\\Program^ Files\\x.cmd');
  assert.equal(cmdLine('C:\\p\\node_modules\\.bin\\vite.cmd', ['a&b']), 'C:\\p\\node_modules\\.bin\\vite.cmd ^^^"a^^^&b^^^"');
});

test('commandFiles: PATH order, PATHEXT order within a folder, never the current folder for a bare name', { skip: windowsOnly }, () => {
  const [a, b, here] = ['a', 'b', 'here'].map(d => path.join(tmp, 'which', d));
  for (const d of [a, b, here]) fs.mkdirSync(d, { recursive: true });
  for (const f of [path.join(a, 'tool.cmd'), path.join(a, 'tool.exe'), path.join(b, 'tool.exe'), path.join(here, 'tool.cmd')]) fs.writeFileSync(f, '');
  const env = { PATH: [a, b].join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.deepEqual(commandFiles('tool', { cwd: here, env }), [path.join(a, 'tool.exe'), path.join(a, 'tool.cmd'), path.join(b, 'tool.exe')]);
  assert.deepEqual(commandFiles('tool.cmd', { cwd: here, env }), [path.join(a, 'tool.cmd')], 'a name with its extension is taken as written');
  assert.deepEqual(commandFiles('.\\tool', { cwd: here, env }), [path.join(here, 'tool.cmd')], 'a name with a folder in it is taken from cwd');
});

// What a program gets, through a .cmd that passes its arguments on (%*), as
// npm.cmd does, and through a node_modules\.bin shim, which cmd reads twice.
const TRICKY = ['plain', 'two words', '', 'a&b|c<d>e', 'caret^ percent% bang!', '50%', '%PATH%', '(paren) [bracket]',
  'semi;comma,equals=', 'trailing\\', 'C:\\Program Files\\x', 'wild*card?', 'tick`', 'ünïcödé'];

function echoCmd(file) {
  const echo = path.join(tmp, 'echo.js');
  fs.writeFileSync(echo, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `@"${process.execPath}" "${echo}" %*\r\n`);
  return file;
}
const argvThrough = (file, args) => new Promise((resolve, reject) => {
  const child = spawnCommand(file, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { err += d; });
  child.on('error', reject);
  child.on('close', code => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`exit ${code}: ${err}`))));
});

test('a .cmd that passes its arguments on gets each one as it was given', { skip: windowsOnly }, async () => {
  assert.deepEqual(await argvThrough(echoCmd(path.join(tmp, 'tools', 'echo.cmd')), TRICKY), TRICKY);
});

test('a node_modules\\.bin shim gets each argument as it was given', { skip: windowsOnly }, async () => {
  assert.deepEqual(await argvThrough(echoCmd(path.join(tmp, 'proj', 'node_modules', '.bin', 'echo.cmd')), TRICKY), TRICKY);
});

test('an argument with a double quote or a line break is refused for a .cmd, and reaches an .exe intact', { skip: windowsOnly }, async () => {
  const cmd = echoCmd(path.join(tmp, 'tools', 'echo.cmd'));
  for (const bad of ['say "hi"', 'a"&calc', 'line\nbreak'])
    assert.throws(() => spawnCommand(cmd, ['ok', bad]), /double quote or a line break/, JSON.stringify(bad));
  const args = [path.join(tmp, 'echo.js'), 'say "hi"', 'a"&calc'];
  const child = spawnCommand(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  await new Promise(r => child.on('close', r));
  assert.deepEqual(JSON.parse(out), args.slice(1));
});

// A launcher starts a child through cmd and, once it runs, ends cmd alone, so
// the child's parent pid names nothing by the time of the Stop: only the
// console still holds it. (Not `start /b`: that starts a program with Ctrl-C
// off.) The child ignores the Ctrl-C. Run with Ctrl-C on (spawnNode), as the
// gateway runs.
test('Stop reaches a process whose parent has exited: it gets the Ctrl-C, its grace, then taskkill', { skip: windowsOnly }, async () => {
  const dir = path.join(tmp, 'orphan');
  fs.mkdirSync(dir, { recursive: true });
  const journal = path.join(dir, 'journal');
  const files = {
    'stubborn.js': `const fs = require('fs'); const journal = process.argv[2];
fs.appendFileSync(journal, 'start ' + process.pid + '\\n');
process.on('SIGINT', () => fs.appendFileSync(journal, 'term ' + Date.now() + '\\n'));
setTimeout(() => process.exit(0), 60000);
`,
    'launcher.js': `const fs = require('fs'); const [journal, stubborn] = process.argv.slice(2);
const q = s => '"' + s + '"';
const cmd = require('child_process').spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', q([process.execPath, stubborn, journal].map(q).join(' '))],
  { stdio: 'inherit', windowsVerbatimArguments: true });
const timer = setInterval(() => {
  if (/^start /m.test(fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : '')) { clearInterval(timer); cmd.kill(); }
}, 50);
setTimeout(() => process.exit(0), 60000);
`,
    'stop.mjs': `import fs from 'node:fs';
import { spawnCommand, stopTree, pidAlive } from ${JSON.stringify(pathToFileURL(WIN_MJS).href)};
const [launcher, stubborn, journal] = process.argv.slice(2);
const child = spawnCommand(process.execPath, [launcher, journal, stubborn]);
const started = () => /^start (\\d+)$/m.exec(fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8') : '');
for (let i = 0; i < 200 && !started(); i++) await new Promise(r => setTimeout(r, 50));
const pid = started() ? Number(started()[1]) : null;
await new Promise(r => setTimeout(r, 500));
const lines = [];
const t0 = Date.now();
await stopTree(child, 1500, l => lines.push(l));
const ms = Date.now() - t0;
const alive = pid ? pidAlive(pid) : null;
if (alive) process.kill(pid);
console.log(JSON.stringify({ pid, ms, alive, lines, journal: fs.readFileSync(journal, 'utf8') }));
`,
  };
  for (const [name, src] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), src);
  const run = spawnNode([path.join(dir, 'stop.mjs'), path.join(dir, 'launcher.js'), path.join(dir, 'stubborn.js'), journal], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  run.stdout.on('data', d => { out += d; });
  run.stderr.on('data', d => { err += d; });
  await new Promise(r => run.on('close', r));
  const r = JSON.parse(out.trim().split('\n').pop() || 'null');
  assert.ok(r && r.pid, `the child started: ${out}${err}`);
  assert.match(r.journal, /^term \d+$/m, 'the Ctrl-C reached it');
  assert.ok(r.ms >= 1400, `it was given its 1.5 s grace: Stop took ${r.ms} ms`);
  assert.equal(r.alive, false, 'and was ended after it');
  assert.deepEqual(r.lines, ['[deck] stopping what it left running']);
});
