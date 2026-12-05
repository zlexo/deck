// Opening things on the desktop: a web page or an app link (obsidian://) in
// whatever the system opens it with, and a folder, or the folder a file is in
// with the file selected, in the Finder or File Explorer. DECK_OPEN names
// another command for URLs, for the tests, which must not open anything.
import { execFile } from 'node:child_process';
import { isWindows } from './win.mjs';

const quiet = () => {};

export function openUrl(url) {
  if (process.env.DECK_OPEN) return execFile(process.env.DECK_OPEN, [url], quiet);
  // explorer.exe hands a URL to its protocol's handler, as a double-click would.
  if (isWindows) return execFile('explorer.exe', [url], { windowsHide: true }, quiet);
  return execFile('open', [url], quiet);
}

export function revealPath(p, isDir) {
  if (!isWindows) return execFile('open', isDir ? [p] : ['-R', p], quiet); // -R selects the file in its folder
  if (isDir) return execFile('explorer.exe', [p], quiet);
  // explorer.exe reads "/select," and the path as one argument, the path in
  // quotes, written as is (a Windows path cannot hold a quote).
  return execFile('explorer.exe', [`/select,"${p}"`], { windowsVerbatimArguments: true }, quiet);
}
