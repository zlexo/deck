// Windows, where the gateway runs from source (`node server.js`) beside a
// browser window. Three things work differently from macOS, and each is
// handled here so the rest of Deck stays the same on both:
//
// 1. Starting a command. Node starts an .exe by name, but npm, npx and most
//    launchers on Windows are .cmd files, which only cmd.exe can run (Node
//    refuses to spawn one without a shell since 2024). So a command is looked
//    up on PATH with PATHEXT first, and a .cmd or .bat runs through cmd.exe on
//    a line where every character cmd treats as special is escaped.
// 2. Consoles. `detached` on Windows starts a child with no console at all, so
//    every console program it starts in turn (npm's node, git, java) opens a
//    window of its own. A child gets a hidden console instead, which
//    everything it starts shares.
// 3. Stopping. There is no SIGTERM and there are no process groups. Stop sends
//    the tool's console a Ctrl-C, which reaches every process in it as a
//    terminal's Ctrl-C does, waits out the tool's grace, then ends whatever is
//    left with taskkill: what is under the tool, and what is still in its
//    console though its parent has gone (npm runs a script through cmd.exe, and
//    what cmd started outlives a cmd that is ended).
import { spawn, spawnSync, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const isWindows = process.platform === 'win32';

// PATH under whichever case the environment spells it (Windows has Path).
export function pathOf(env = process.env) {
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
  return (key && env[key]) || '';
}

function extensions(env) {
  return (env.PATHEXT || process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(e => e.trim().toLowerCase()).filter(Boolean);
}

const isFile = f => { try { return fs.statSync(f).isFile(); } catch { return false; } };

// Every file `cmd` names, in the order Windows tries them: the name as written
// when it ends in a PATHEXT extension, else the name with each extension in
// turn. A bare name is looked up on PATH only, never in the current folder (a
// project that holds an npm.cmd of its own must not win). A name with a folder
// in it is taken from `cwd`.
export function commandFiles(cmd, { cwd = process.cwd(), env = process.env } = {}) {
  const exts = extensions(env);
  const forms = base => (exts.includes(path.extname(base).toLowerCase()) ? [base] : exts.map(e => base + e));
  if (/[\\/]/.test(cmd)) return forms(path.resolve(cwd, cmd)).filter(isFile);
  const out = [];
  for (const dir of pathOf(env).split(';')) {
    if (dir) for (const f of forms(path.join(dir, cmd))) if (isFile(f)) out.push(f);
  }
  return out;
}

export const findCommand = (cmd, opts) => commandFiles(cmd, opts)[0] || null;

// One argument as a program's C runtime splits its command line back up:
// quoted, each run of backslashes before a quote (or before the closing quote)
// doubled, and the quote itself escaped.
export function quoteArg(arg) {
  let out = '', slashes = 0;
  for (const ch of String(arg)) {
    if (ch === '\\') { slashes++; continue; }
    out += '\\'.repeat(ch === '"' ? slashes * 2 + 1 : slashes) + ch;
    slashes = 0;
  }
  return `"${out}${'\\'.repeat(slashes * 2)}"`;
}

// cmd.exe's special characters. Each gets a caret, the quotes included, so cmd
// neither acts on them nor changes its quoting state: the program gets the line
// exactly as quoteArg wrote it.
const CMD_SPECIAL = /[()\][%!^"`<>&|;, *?]/g;
const caret = s => s.replace(CMD_SPECIAL, '^$&');

// The line cmd.exe runs for a .cmd or .bat with these arguments. npm's shims
// in node_modules\.bin pass their arguments through cmd once more (%*), so
// theirs are escaped twice, as cross-spawn does.
export function cmdLine(file, args) {
  const twice = /node_modules[\\/]\.bin[\\/][^\\/]+\.(cmd|bat)$/i.test(file);
  return [caret(file), ...args.map(a => (twice ? caret(caret(quoteArg(a))) : caret(quoteArg(a))))].join(' ');
}

// A .cmd that passes its arguments on (%*), as npm.cmd and every
// node_modules\.bin shim do, has cmd.exe read them a second time. A double
// quote inside an argument ends its quoting there, and a line break ends the
// command, so what follows would run as a command of its own. No escaping
// holds for every .cmd, so such an argument is refused: Node refuses to start
// a .cmd at all for this reason. Without them every argument stays quoted.
const UNSAFE_FOR_CMD = /["\r\n\0]/;

// spawn(), with the same options on both systems. On Windows `detached` is
// dropped for a hidden console (point 2 above), and a .cmd or .bat runs
// through cmd.exe. A command that is not found is spawned as written, so it
// fails the way a missing command fails on macOS: with an 'error' event.
export function spawnCommand(cmd, args = [], options = {}) {
  if (!isWindows) return spawn(cmd, args, options);
  const { detached: _consoleInstead, ...rest } = options;
  const opts = { ...rest, windowsHide: true };
  const file = findCommand(cmd, { cwd: options.cwd, env: options.env || process.env }) || cmd;
  if (!/\.(cmd|bat)$/i.test(file)) return spawn(file, args, opts);
  const unsafe = args.find(a => UNSAFE_FOR_CMD.test(String(a)));
  if (unsafe !== undefined)
    throw new Error(`${path.basename(file)} runs through cmd.exe, which cannot be given an argument with a double quote or a line break safely: ${JSON.stringify(String(unsafe))}`);
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine(file, args)}"`], { ...opts, windowsVerbatimArguments: true });
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Ends `pid` and every process under it at once. True when taskkill did.
export function killTreeSync(pid) {
  if (!pid) return false;
  return spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }).status === 0;
}
const killTree = pid => new Promise(resolve => {
  execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }, err => resolve(!err));
});

// A PowerShell script that prints two lines of JSON pids and sends a Ctrl-C:
// first the pids under `pid` (by parent pid, each started after its parent, so
// the children of a recycled pid are not taken for its own); then, attached to
// the console `pid` runs in, every other process in that console. The console
// is the nearest thing Windows has to a process group: a process whose parent
// has exited has no parent left to find it by, but it is still in the console.
// Then the Ctrl-C to that console. It exits 0 when the Ctrl-C went out and 3
// when `pid` has no console to send it to.
const INTERRUPT = pid => `$ErrorActionPreference = 'Stop'
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)
$kids = @{}
foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $kids.ContainsKey($k)) { $kids[$k] = New-Object System.Collections.ArrayList }; [void]$kids[$k].Add($p) }
$tree = New-Object System.Collections.Generic.List[int]
$queue = New-Object System.Collections.Queue
foreach ($p in $all) { if ([int]$p.ProcessId -eq ${Number(pid)}) { $queue.Enqueue($p) } }
while ($queue.Count) {
  $p = $queue.Dequeue()
  $id = [int]$p.ProcessId
  if (-not $kids.ContainsKey($id)) { continue }
  foreach ($c in $kids[$id]) {
    $cid = [int]$c.ProcessId
    if ($cid -ne $id -and $c.CreationDate -ge $p.CreationDate -and -not $tree.Contains($cid)) { $tree.Add($cid); $queue.Enqueue($c) }
  }
}
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($tree.ToArray())))
[Console]::Out.Flush()
Add-Type -Namespace DeckStop -Name Console -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern bool AttachConsole(uint id);
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);
[DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList(uint[] list, uint count);
'@
[void][DeckStop.Console]::FreeConsole()
if (-not [DeckStop.Console]::AttachConsole(${Number(pid)})) { exit 3 }
$list = New-Object 'uint32[]' 1024
$n = [DeckStop.Console]::GetConsoleProcessList($list, 1024)
$others = @(for ($i = 0; $i -lt [Math]::Min($n, 1024); $i++) { if ($list[$i] -ne $PID) { $list[$i] } })
[Console]::Out.Write("\`n" + (ConvertTo-Json -Compress -InputObject @($others)))
[Console]::Out.Flush()
[void][DeckStop.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
[void][DeckStop.Console]::GenerateConsoleCtrlEvent(0, 0)
exit 0
`;

// Sends the Ctrl-C. Resolves to whether it went out and the pids that were
// under `pid` or in its console just before, `pid` left out.
export function interrupt(pid) {
  const script = Buffer.from(INTERRUPT(pid), 'utf16le').toString('base64');
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', script],
      { windowsHide: true, timeout: 30000 }, (err, stdout) => {
        const tree = new Set();
        for (const line of String(stdout).split(/\r?\n/)) {
          try { for (const p of [].concat(JSON.parse(line))) tree.add(Number(p)); } catch {}
        }
        tree.delete(Number(pid));
        resolve({ sent: !err, tree: [...tree].filter(Boolean) });
      });
  });
}

// Stops `child` (a ChildProcess) and everything under it, in the order macOS
// does: the Ctrl-C, up to graceMs for the child to exit, then taskkill of the
// child's tree if it is still running. Whatever was under it and outlived it
// (it got the Ctrl-C too) has the same grace again before taskkill ends it.
// Resolves to the child's { code, signal } once it has exited. `log` gets a
// line when something is left after the child.
export async function stopTree(child, graceMs = 5000, log = () => {}) {
  const running = () => child.exitCode === null && child.signalCode === null;
  const exited = new Promise(resolve => {
    if (!running()) resolve({ code: child.exitCode, signal: child.signalCode });
    else child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const { sent, tree } = await interrupt(child.pid);
  // cmd.exe running a .cmd asks "Terminate batch job (Y/N)?" after a Ctrl-C;
  // the end of its input answers it.
  try { if (child.stdin) child.stdin.end(); } catch {}
  if (sent && running()) {
    let timer;
    await Promise.race([exited, new Promise(r => { timer = setTimeout(r, graceMs); })]);
    clearTimeout(timer);
  }
  if (running()) await killTree(child.pid);
  let left = tree.filter(pidAlive);
  if (left.length) {
    log('[deck] stopping what it left running');
    for (const end = Date.now() + (sent ? graceMs : 0); left.length && Date.now() < end; left = left.filter(pidAlive))
      await new Promise(r => setTimeout(r, 50));
    for (const pid of left) await killTree(pid);
  }
  return exited;
}

// Git for Windows' bash, beside the git on PATH, for a tool's prelaunch steps
// (they are a bash script on both systems). Null when there is none.
export function gitBash(env = process.env) {
  for (const git of commandFiles('git', { env })) {
    const root = path.resolve(path.dirname(git), '..');
    for (const f of [path.join(root, 'bin', 'bash.exe'), path.join(root, 'usr', 'bin', 'bash.exe')]) if (isFile(f)) return f;
  }
  return null;
}
