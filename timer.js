// Runs on every page, but does nothing unless the page is on a blocked site
// that is currently unlocked. Then it shows a small countdown in the corner
// so the end of the unlock never comes as a surprise. Clicking it opens a
// menu with what this unlock is for and a button to block the site again.
// The background worker still does the actual re-blocking.
(() => {
  const WARN_MS = 60 * 1000;
  let info = null;
  let host = null;
  let pill = null;
  let menu = null;
  let ticker = null;

  function format(ms) {
    const total = Math.ceil(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  function clock(time) {
    return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // Today shows as a time, older entries as a date.
  function when(time) {
    const d = new Date(time);
    return d.toDateString() === new Date().toDateString()
      ? clock(time)
      : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  function shortUrl(url) {
    try {
      const u = new URL(url);
      return u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname);
    } catch {
      return url;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Shadow DOM keeps the site's CSS out of the overlay and ours out of the site.
  // The host ignores the mouse; only the pill and the open menu take clicks.
  function build() {
    host = el('div');
    host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = el('style');
    style.textContent = `
      .wrap { font: 13px/1.4 -apple-system, system-ui, sans-serif; color: #fff; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      .pill, .menu {
        pointer-events: auto;
        background: rgba(17, 17, 17, 0.88);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
      }
      .pill {
        font: 600 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
        font-variant-numeric: tabular-nums;
        color: #fff;
        border-radius: 999px;
        padding: 8px 12px;
        cursor: pointer;
        transition: background 0.3s;
      }
      .pill:hover { background: rgba(40, 40, 40, 0.95); }
      .pill.warn { background: rgba(200, 30, 30, 0.92); }
      .menu { width: 260px; border-radius: 12px; padding: 14px; box-sizing: border-box; }
      .menu[hidden] { display: none; }
      .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
      .domain { font-weight: 600; font-size: 14px; }
      .close { all: unset; cursor: pointer; color: #aaa; font-size: 18px; line-height: 1; padding: 2px 6px; border-radius: 6px; }
      .close:hover { color: #fff; background: rgba(255, 255, 255, 0.12); }
      .reason { margin: 0 0 10px; padding: 8px 10px; background: rgba(255, 255, 255, 0.08); border-radius: 8px; overflow-wrap: anywhere; }
      .row { display: flex; justify-content: space-between; gap: 12px; padding: 2px 0; }
      .row span:first-child { color: #aaa; }
      .title { margin: 12px 0 4px; color: #aaa; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; }
      .row.page span:first-child { color: #fff; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .row.page span:last-child { color: #aaa; flex: none; }
      .relock {
        all: unset; box-sizing: border-box; width: 100%; margin-top: 12px; padding: 9px;
        text-align: center; font-weight: 600; cursor: pointer;
        color: #fff; background: #c81e1e; border-radius: 8px;
      }
      .relock:hover { background: #e02424; }
    `;
    pill = el('div', 'pill');
    pill.addEventListener('click', () => toggleMenu(menu.hidden));
    menu = el('div', 'menu');
    menu.hidden = true;
    const wrap = el('div', 'wrap');
    wrap.append(menu, pill);
    root.append(style, wrap);

    // Clicks inside the shadow root arrive at the document with the host as target.
    document.addEventListener('pointerdown', e => { if (e.target !== host) toggleMenu(false); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') toggleMenu(false); }, true);
    document.addEventListener('fullscreenchange', () => { if (ticker) mount(); });
  }

  function row(name, value) {
    const node = el('div', 'row');
    node.append(el('span', '', name), el('span', '', value));
    return node;
  }

  function renderMenu() {
    const { site, fullUntil, domain, today } = info;
    const head = el('div', 'head');
    const close = el('button', 'close', '×');
    close.title = 'Close';
    close.addEventListener('click', () => toggleMenu(false));
    head.append(el('span', 'domain', domain), close);
    const parts = [head];

    if (site) {
      parts.push(el('p', 'reason', site.reason));
      parts.push(row('Time box', `${site.minutes} min`));
      parts.push(row('Started', clock(site.startedAt)));
    }
    if (fullUntil) parts.push(row('Full unlock until', clock(fullUntil)));
    parts.push(row('Blocked again at', clock(info.until)));
    parts.push(row('Unlocks today', `${today.count} (${today.minutes} min)`));

    if (info.recent.length > 0) {
      parts.push(el('div', 'title', 'Recently blocked'));
      for (const page of info.recent) {
        const line = row(shortUrl(page.url), when(page.time));
        line.classList.add('page');
        line.title = page.url;
        parts.push(line);
      }
    }

    // A full unlock covers every site, so it can only be ended for all of them.
    const relock = el('button', 'relock', fullUntil ? 'Lock everything again' : 'Block this site again');
    relock.addEventListener('click', () => {
      chrome.runtime.sendMessage(fullUntil ? { action: 'relock' } : { action: 'relock', domain });
    });
    parts.push(relock);
    menu.replaceChildren(...parts);
  }

  function toggleMenu(open) {
    if (!menu || menu.hidden === !open) return;
    if (open) renderMenu();
    menu.hidden = !open;
  }

  // A fullscreen element (the YouTube player) hides everything outside it,
  // so the overlay moves inside it for as long as fullscreen lasts.
  function mount() {
    const parent = document.fullscreenElement || document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
  }

  function tick() {
    const left = info.until - Date.now();
    if (left <= 0) return stop();
    if (!host) build();
    mount();
    pill.textContent = format(left);
    pill.classList.toggle('warn', left <= WARN_MS);
  }

  function stop() {
    clearInterval(ticker);
    ticker = null;
    toggleMenu(false);
    if (host) host.remove();
  }

  async function refresh() {
    let answer;
    try {
      answer = await chrome.runtime.sendMessage({ action: 'getUnlockEnd', hostname: location.hostname });
    } catch {
      return false; // extension was reloaded; this copy of the script is orphaned
    }
    if (!answer || !answer.blocked) return false;
    info = answer;
    if (info.until > Date.now()) {
      tick();
      if (!menu.hidden) renderMenu();
      if (!ticker) ticker = setInterval(tick, 250);
    } else {
      stop();
    }
    return true;
  }

  refresh().then(onBlockedSite => {
    if (!onBlockedSite) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if ((area === 'local' && changes.siteUnlocks) || (area === 'sync' && changes.unlockUntil)) refresh();
    });
  });
})();
