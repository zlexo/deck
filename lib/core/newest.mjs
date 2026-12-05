// What server.js asks bash, find and BSD stat for on macOS, in Node, for
// Windows, which has neither: the newest file a glob matches, the newest
// change under a folder, and a folder's most recently changed notes.
import fs from 'node:fs';
import path from 'node:path';

const mtimeOf = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

// Every file under `dir` (the folder's own path first), with the parts of its
// path below `dir`. Unreadable folders are skipped.
function walk(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true }); } catch { return []; }
  return entries.filter(e => e.isFile()).map(e => {
    const full = path.join(e.parentPath ?? e.path, e.name);
    return { full, parts: path.relative(dir, full).split(/[\\/]/) };
  });
}

// The newest file (or folder) a glob matches, by modification time, as
// `ls -td` picks it; `*` and `**` as bash's globstar reads them. Null if none.
export function newestMatch(glob) {
  if (!glob) return null;
  let hits = [];
  try { hits = fs.globSync(glob.replace(/\\/g, '/')); } catch { return null; }
  let best = null, bestM = -1;
  for (const f of hits) { const m = mtimeOf(f); if (m > bestM) { best = f; bestM = m; } }
  return best ? path.normalize(best) : null;
}

// The newest change (ms) to a file under `dir`, leaving out .git and build
// folders, as the find in server.js does. 0 when there is none.
export function newestMtimeUnder(dir) {
  let best = 0;
  for (const { full, parts } of walk(dir)) {
    if (parts.slice(0, -1).some(p => p === '.git' || p === 'build')) continue;
    best = Math.max(best, mtimeOf(full));
  }
  return Math.floor(best / 1000) * 1000; // whole seconds, as stat -f %m gives them
}

// The `count` most recently changed notes (*.md) under `dir`, newest first,
// leaving out anything under a folder whose name starts with a dot.
export function recentNotes(dir, count = 14) {
  return walk(dir)
    .filter(({ full, parts }) => full.endsWith('.md') && !parts.some(p => p.startsWith('.')))
    .map(({ full }) => ({ full, m: mtimeOf(full) }))
    .sort((a, b) => b.m - a.m)
    .slice(0, count)
    .map(({ full }) => full);
}
