const params = new URLSearchParams(window.location.search);
document.getElementById('domain-name').textContent = params.get('domain') || '';

const savedUrl = params.get('url');
if (savedUrl) {
  const savedUrlEl = document.getElementById('saved-url');
  savedUrlEl.textContent = savedUrl;
  savedUrlEl.href = savedUrl;
  document.getElementById('saved-url-row').classList.add('visible');

  document.getElementById('copy-btn').addEventListener('click', async (e) => {
    await navigator.clipboard.writeText(savedUrl);
    const btn = e.currentTarget;
    const original = btn.textContent;
    btn.textContent = 'Copied';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = original;
      btn.classList.remove('copied');
    }, 1200);
  });
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// Avoids picking the same item twice in a row, so plain randomness
// doesn't feel repetitive on a small pool of lines/images.
function pickRandomExcluding(arr, storageKey) {
  const last = localStorage.getItem(storageKey);
  const pool = arr.length > 1 ? arr.filter(item => item !== last) : arr;
  const pick = pickRandom(pool);
  localStorage.setItem(storageKey, pick);
  return pick;
}

fetch(chrome.runtime.getURL('content.json'))
  .then(r => r.json())
  .then(({ lines, images }) => {
    if (lines.length > 0) {
      document.getElementById('headline').textContent = pickRandomExcluding(lines, 'lastBlockedLine');
    }

    if (images.length > 0) {
      const src = chrome.runtime.getURL('images/' + pickRandomExcluding(images, 'lastBlockedImage'));
      const backdrop = document.getElementById('backdrop');
      backdrop.style.backgroundImage = `url("${src}")`;
      const probe = new Image();
      probe.onload = () => {
        const tall = probe.naturalWidth < probe.naturalHeight;
        backdrop.classList.toggle('tall', tall);
        const fill = document.getElementById('backdrop-fill');
        fill.style.backgroundImage = `url("${src}")`;
        fill.classList.toggle('visible', tall);
      };
      probe.src = src;
    }
  });

function closeTab() {
  chrome.tabs.getCurrent(tab => {
    if (tab) chrome.tabs.remove(tab.id);
  });
}
document.getElementById('close-btn').addEventListener('click', closeTab);
document.getElementById('close-light').addEventListener('click', closeTab);

// --- Movable window ----------------------------------------------------
const windowEl = document.getElementById('window');
const titlebarEl = document.getElementById('titlebar');

// Keeps the whole window on screen, also when it grows (unlock form opens)
// or the browser is resized after it was dragged somewhere.
function placeWindow(left, top) {
  const maxLeft = Math.max(0, window.innerWidth - windowEl.offsetWidth);
  const maxTop = Math.max(0, window.innerHeight - windowEl.offsetHeight);
  windowEl.style.left = Math.min(Math.max(0, left), maxLeft) + 'px';
  windowEl.style.top = Math.min(Math.max(0, top), maxTop) + 'px';
}

// Until the first drag the window is placed by CSS (bottom centre). From
// then on it is pinned by its top-left corner instead.
function pinWindow() {
  const rect = windowEl.getBoundingClientRect();
  windowEl.style.transform = 'none';
  windowEl.style.bottom = 'auto';
  placeWindow(rect.left, rect.top);
  return rect;
}

titlebarEl.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('.lights')) return;
  const rect = pinWindow();
  const offsetX = e.clientX - rect.left;
  const offsetY = e.clientY - rect.top;
  windowEl.classList.add('dragging');
  titlebarEl.setPointerCapture(e.pointerId);

  const move = ev => placeWindow(ev.clientX - offsetX, ev.clientY - offsetY);
  const stop = () => {
    windowEl.classList.remove('dragging');
    titlebarEl.removeEventListener('pointermove', move);
    titlebarEl.removeEventListener('pointerup', stop);
    titlebarEl.removeEventListener('pointercancel', stop);
  };
  titlebarEl.addEventListener('pointermove', move);
  titlebarEl.addEventListener('pointerup', stop);
  titlebarEl.addEventListener('pointercancel', stop);
});

function keepWindowOnScreen() {
  if (windowEl.style.top) placeWindow(windowEl.offsetLeft, windowEl.offsetTop);
}
new ResizeObserver(keepWindowOnScreen).observe(windowEl);
window.addEventListener('resize', keepWindowOnScreen);

function toggleCollapsed() {
  windowEl.classList.toggle('collapsed');
}
document.getElementById('collapse-light').addEventListener('click', toggleCollapsed);
titlebarEl.addEventListener('dblclick', e => {
  if (!e.target.closest('.lights')) toggleCollapsed();
});

// --- Unlock this site -------------------------------------------------
// Flow: name the task -> pick a time box -> sit through a pause looking at
// your own words -> open. The pause is what kills an impulse; the stated
// task and the time box are what keep a real visit from turning into a drift.

const blockedHostname = params.get('domain') || '';
const needBtn = document.getElementById('need-btn');
const unlockPanel = document.getElementById('unlock-panel');
const stepReason = document.getElementById('step-reason');
const stepWait = document.getElementById('step-wait');
const reasonInput = document.getElementById('reason-input');
const durationsEl = document.getElementById('durations');
const unlockStatsEl = document.getElementById('unlock-stats');
const reasonContinueBtn = document.getElementById('reason-continue');
const waitHeadingEl = document.getElementById('wait-heading');
const statedReasonEl = document.getElementById('stated-reason');
const unlockProgressEl = document.getElementById('progress-fill');
const waitLabelEl = document.getElementById('wait-label');
const goBtn = document.getElementById('go-btn');
const panelErrorEl = document.getElementById('panel-error');

let unlockInfo = null;
let chosenMinutes = null;

function send(message) {
  return new Promise(resolve => chrome.runtime.sendMessage(message, resolve));
}

function formatWait(ms) {
  const s = Math.ceil(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function updateContinueState() {
  const longEnough = reasonInput.value.trim().length >= unlockInfo.minReasonLength;
  reasonContinueBtn.disabled = !(longEnough && chosenMinutes);
}

needBtn.addEventListener('click', async () => {
  unlockInfo = await send({ action: 'getSiteUnlockInfo', hostname: blockedHostname });
  if (!unlockInfo || !unlockInfo.ok) return;

  durationsEl.innerHTML = '';
  for (const minutes of unlockInfo.options) {
    const btn = document.createElement('button');
    btn.textContent = `${minutes} min`;
    btn.addEventListener('click', () => {
      chosenMinutes = minutes;
      for (const b of durationsEl.children) b.classList.toggle('selected', b === btn);
      updateContinueState();
    });
    durationsEl.appendChild(btn);
  }

  const nth = unlockInfo.count + 1;
  const sofar = unlockInfo.count > 0
    ? `Unlock #${nth} today, ${unlockInfo.minutes} min so far. `
    : 'First unlock today. ';
  unlockStatsEl.textContent = sofar
    + `The pause before it opens is ${formatWait(unlockInfo.waitMs)} and doubles every time.`
    + (unlockInfo.focus ? ' Home feed, Shorts and recommendations stay hidden.' : '');

  needBtn.style.display = 'none';
  unlockPanel.classList.add('visible');
  stepReason.classList.add('visible');
  reasonInput.focus();
});

reasonInput.addEventListener('input', updateContinueState);

reasonContinueBtn.addEventListener('click', async () => {
  const reason = reasonInput.value.trim();
  const r = await send({
    action: 'requestSiteUnlock', hostname: blockedHostname, reason, minutes: chosenMinutes,
  });
  if (!r || !r.ok) return;

  stepReason.classList.remove('visible');
  stepWait.classList.add('visible');
  waitHeadingEl.textContent = `You said you need ${unlockInfo.domain} for ${chosenMinutes} minutes to:`;
  statedReasonEl.textContent = reason;
  goBtn.textContent = `Open ${unlockInfo.domain} for ${chosenMinutes} min`;
  runWait(r.waitMs);
});

// Only time spent looking at this tab counts. Otherwise the pause could be
// started and then skipped by scrolling something else until it's over.
function runWait(waitMs) {
  let watched = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (document.visibilityState === 'visible') watched += now - last;
    last = now;
    const remaining = waitMs - watched;
    unlockProgressEl.style.width = `${Math.min(100, (watched / waitMs) * 100)}%`;
    if (remaining > 0) {
      waitLabelEl.textContent = `Still true? ${formatWait(remaining)} — pauses when you leave this tab.`;
      return;
    }
    clearInterval(timer);
    waitLabelEl.textContent = 'Do that one thing, then leave. It locks again by itself.';
    goBtn.disabled = false;
  }, 100);
}

goBtn.addEventListener('click', async () => {
  goBtn.disabled = true;
  const r = await send({ action: 'confirmSiteUnlock', url: savedUrl });
  if (r && r.ok) {
    location.replace(savedUrl || `https://${blockedHostname}/`);
  } else {
    panelErrorEl.textContent = 'That did not go through. Reload this page and try again.';
  }
});
