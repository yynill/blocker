// Runs on every page, but does nothing unless the page is on a blocked site
// that is currently unlocked. Then it shows a small countdown in the corner
// so the end of the unlock never comes as a surprise. The background worker
// still does the actual re-blocking when the time is up.
(() => {
  const WARN_MS = 60 * 1000;
  let until = 0;
  let host = null;
  let label = null;
  let ticker = null;

  function format(ms) {
    const total = Math.ceil(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  // Shadow DOM keeps the site's CSS out of the overlay and ours out of the site.
  function build() {
    host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      div {
        font: 600 15px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
        font-variant-numeric: tabular-nums;
        color: #fff;
        background: rgba(17, 17, 17, 0.82);
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 999px;
        padding: 8px 12px;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
        transition: background 0.3s;
      }
      div.warn { background: rgba(200, 30, 30, 0.92); }
    `;
    label = document.createElement('div');
    root.append(style, label);
  }

  // A fullscreen element (the YouTube player) hides everything outside it,
  // so the overlay moves inside it for as long as fullscreen lasts.
  function mount() {
    const parent = document.fullscreenElement || document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
  }

  function tick() {
    const left = until - Date.now();
    if (left <= 0) return stop();
    if (!host) build();
    mount();
    label.textContent = format(left);
    label.classList.toggle('warn', left <= WARN_MS);
  }

  function stop() {
    clearInterval(ticker);
    ticker = null;
    if (host) host.remove();
  }

  async function refresh() {
    let info;
    try {
      info = await chrome.runtime.sendMessage({ action: 'getUnlockEnd', hostname: location.hostname });
    } catch {
      return; // extension was reloaded; this copy of the script is orphaned
    }
    if (!info || !info.blocked) return false;
    until = info.until;
    if (until > Date.now()) {
      tick();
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
    document.addEventListener('fullscreenchange', () => { if (ticker) mount(); });
  });
})();
