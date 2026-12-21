// Runs on sites listed under content_scripts in the manifest. While a
// single-site unlock is active it tags the page so focus.css can strip the
// parts built to keep you there (home feed, Shorts, "up next"). Search and
// the video you came for keep working. A full unlock from the side panel
// leaves the site untouched.
const FOCUS_DOMAIN = 'youtube.com';

function shortsToWatch() {
  const match = location.pathname.match(/^\/shorts\/([^/?]+)/);
  if (match && document.documentElement.classList.contains('pom-focus')) {
    location.replace('/watch?v=' + match[1]);
  }
}

async function applyFocus() {
  const { siteUnlocks = {} } = await chrome.storage.local.get('siteUnlocks');
  const unlock = siteUnlocks[FOCUS_DOMAIN];
  document.documentElement.classList.toggle('pom-focus', !!unlock && Date.now() < unlock.until);
  shortsToWatch();
}

applyFocus();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.siteUnlocks) applyFocus();
});
// YouTube swaps pages without a real navigation, so re-check on its own event.
window.addEventListener('yt-navigate-finish', shortsToWatch);
