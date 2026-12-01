// What every Deck page shares: fetching the gateway, the toast, escaping, and
// how one page opens another. Deck's own pages (Reviews, Apps, Mod Lab, CI,
// Claude, Vault) and the project page open beside the rail in the home tab,
// never as tabs of their own: inside the home tab that is the page around this
// one; in a project tab the home tab comes forward first (the shell's activate,
// then a deck:go event the home page listens for); in a plain browser this
// window goes to the home page.
(function () {
  const tauri = window.__TAURI__;
  const invoke = tauri && tauri.core && tauri.core.invoke;
  const events = tauri && tauri.event;
  let home = null;
  try { home = window.parent !== window && window.parent.deckHome ? window.parent.deckHome : null; } catch { home = null; }
  if (home) document.documentElement.classList.add('embedded');

  async function api(u, o) {
    const r = await fetch(u, o);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'failed'), { status: r.status, body: j });
    return j;
  }
  const send = (method, u, body) => api(u, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const post = (u, body) => send('POST', u, body);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function toast(text, ms = 2600) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = text; el.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), ms);
  }

  // A route: 'today', 'p/<id>', a page name ('ci', 'reviews', 'apps',
  // 'modlab', 'claude', 'vault', with an optional '?query'), or 'palette'.
  async function go(route) {
    if (window.deckHome) return window.deckHome.go(route);
    if (home) return home.go(route);
    if (invoke && events) {
      await invoke('activate', { target: 'deck' });
      await events.emit('deck:go', { route });
      return;
    }
    location.href = '/#/' + route;
  }

  // A tab of its own: a tool, a project site, a log, a project as a tab.
  async function tab(id, name, url) {
    if (invoke) { try { await invoke('open_tool', { id, name, url }); } catch (e) { toast('open failed: ' + e); } }
    else window.open(url, '_blank');
  }

  // ⌘K from any Deck page opens the palette in the home tab.
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K') && !window.deckHome) { e.preventDefault(); go('palette'); }
  });

  // Ago, short: "4 min", "3 h", "12 Oct".
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function when(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? t : `${d.getDate()} ${MON[d.getMonth()]} ${t}`;
  }

  // A project's main Open, from its full detail (/api/projects/<id>): the dev
  // client's Run when it has one; else the first site Deck runs locally that
  // is neither live nor off (the thing being built), else its first site;
  // else its only tool. Null when there is nothing to open.
  function mainOpen(p) {
    if (!p) return null;
    if (p.devClientSpec) return { kind: 'client', label: p.devClientSpec.label || 'Run Client' };
    const sites = p.sites && p.sites.length ? p.sites : p.site ? [p.site] : [];
    const work = sites.findIndex(s => s.dev && s.stateKind !== 'live' && s.stateKind !== 'off');
    const i = work >= 0 ? work : sites.length ? 0 : -1;
    if (i >= 0) return { kind: 'site', index: i, label: sites[i].cta || 'Open ' + (sites[i].name || 'site') };
    if ((p.tools || []).length === 1) return { kind: 'tool', id: p.tools[0], label: 'Open' };
    return null;
  }
  const sitesOf = p => p && p.sites && p.sites.length ? p.sites : p && p.site ? [p.site] : [];
  const host = u => String(u || '').replace(/^https?:\/\//, '').replace(/\/$/, '');

  window.deck = { api, post, send, esc, toast, go, tab, when, mainOpen, sitesOf, host, invoke, events, embedded: !!home };
})();
