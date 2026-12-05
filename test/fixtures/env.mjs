// What a test's child process needs to run against a throwaway home folder.
// On Windows os.homedir() reads USERPROFILE, not HOME, so both point at it, and
// a Windows program needs a few system variables to start at all. APPDATA is
// left out on purpose: a default that reaches for it lands in the throwaway home.
import { spawn, spawnSync } from 'node:child_process';

export const isWindows = process.platform === 'win32';

// A test's skip option for what macOS has and Windows does not: false on
// macOS, the reason on Windows. `{ skip: macOnly('the cleanup drawer') }`.
export const macOnly = what => isWindows && `macOS only: ${what}`;

const WINDOWS_BASICS = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];

export function homeEnv(home) {
  if (!isWindows) return { HOME: home };
  const env = { HOME: home, USERPROFILE: home };
  for (const k of WINDOWS_BASICS) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

// For tests that change process.env itself: the same home for this process.
export function useHome(home) {
  process.env.HOME = home;
  if (isWindows) process.env.USERPROFILE = home;
}

// node with these arguments. On Windows through PowerShell, which turns Ctrl-C
// handling back on first: a process inherits "ignore Ctrl-C" from whatever
// started it (a shell that runs commands in a group of their own does that),
// and Deck stops a tool there with a Ctrl-C. The gateway is started that way
// by its Windows launcher, so the tests start it the same way. kill() ends the
// whole tree.
export function spawnNode(args, options = {}) {
  if (!isWindows) {
    const child = spawn(process.execPath, args, options);
    child.killTree = () => { try { process.kill(child.pid, 'SIGKILL'); } catch {} };
    return child;
  }
  const quoted = [process.execPath, ...args].map(a => `'${String(a).replace(/'/g, "''")}'`);
  const script = [
    "Add-Type -Namespace DeckTest -Name Console -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);'",
    '[void][DeckTest.Console]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)',
    `& ${quoted[0]} ${quoted.slice(1).join(' ')}`,
    'exit $LASTEXITCODE',
  ].join('\n');
  // By its full path: a test may run the gateway on a PATH without System32.
  const powershell = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { ...options, windowsHide: true });
  child.killTree = () => { spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); };
  return child;
}
