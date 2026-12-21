// Edit this list in code to change what's blocked — intentionally not
// exposed as editable UI, so blocking a new site takes real friction.
const BLOCKED_SITES = [
    'linkedin.com', 'x.com', 'twitter.com', 'youtube.com', 'instagram.com',
    'facebook.com', 'reddit.com', 'tiktok.com', 'twitch.tv', 'netflix.com',
    'disneyplus.com', 'pinterest.com', 'openfront.io', 'crunchyroll.com',
];

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

const MAX_HISTORY = 50;
const UNLOCK_MS = 60 * 60 * 1000;
const CODE_TTL_MS = 3 * 60 * 1000;
// Excludes 0/O/1/I/L — characters that get misread when hand-typing a code
// off the screen, which would add friction for the wrong reason.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

// Single-site unlock, started from the blocked page itself. The cost is
// meant to be tiny for a real need and annoying for a habit: you name the
// task, pick a time box, and sit through a pause that doubles with every
// unlock you've already taken today.
const SITE_UNLOCK_MINUTES = [5, 15, 30];
const SITE_WAIT_BASE_MS = 20 * 1000;
const SITE_WAIT_MAX_MS = 5 * 60 * 1000;
const MIN_REASON_LENGTH = 15;
// How many recently blocked pages the countdown menu lists (see timer.js).
const RECENT_IN_OVERLAY = 5;
// Sites where an unlock also strips the feed/recommendations (see focus.js).
const FOCUS_SITES = ['youtube.com'];

function generateCode() {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    return code;
}

function getHostname(url) {
    try { return new URL(url).hostname; } catch { return null; }
}

function matchedBlockedDomain(hostname) {
    return BLOCKED_SITES.find(site => hostname === site || hostname.endsWith('.' + site));
}

// Skips logging a duplicate entry if the same URL got blocked again within
// a few seconds (page reloads/redirect loops shouldn't spam the history).
async function addToHistory(url, domain, extra = {}) {
    const { blockedHistory = [] } = await chrome.storage.local.get('blockedHistory');
    const now = Date.now();
    const last = blockedHistory[0];
    if (!extra.type && last && !last.type && last.url === url && now - last.time < 3000) return;

    blockedHistory.unshift({ url, domain, time: now, ...extra });
    blockedHistory.length = Math.min(blockedHistory.length, MAX_HISTORY);
    await chrome.storage.local.set({ blockedHistory });
}

function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// Resets by comparing the stored date to today instead of a midnight alarm,
// which could be missed while the worker is asleep.
async function getSiteUnlockStats() {
    const { siteUnlockStats = {} } = await chrome.storage.local.get('siteUnlockStats');
    return siteUnlockStats.date === todayKey()
        ? siteUnlockStats
        : { date: todayKey(), count: 0, minutes: 0 };
}

function siteWaitMs(countToday) {
    return Math.min(SITE_WAIT_MAX_MS, SITE_WAIT_BASE_MS * 2 ** countToday);
}

async function getSiteUnlocks() {
    const { siteUnlocks = {} } = await chrome.storage.local.get('siteUnlocks');
    return siteUnlocks;
}

// One alarm serves the full unlock and every single-site unlock: it is
// always set to whichever of them ends next, and re-armed after it fires.
async function scheduleUnlockAlarm() {
    const [{ unlockUntil = 0 }, siteUnlocks] = await Promise.all([
        chrome.storage.sync.get('unlockUntil'),
        getSiteUnlocks(),
    ]);
    const now = Date.now();
    const live = Object.fromEntries(Object.entries(siteUnlocks).filter(([, u]) => u.until > now));
    if (Object.keys(live).length !== Object.keys(siteUnlocks).length) {
        await chrome.storage.local.set({ siteUnlocks: live });
    }
    const ends = [unlockUntil, ...Object.values(live).map(u => u.until)].filter(t => t > now);
    if (ends.length === 0) return chrome.alarms.clear(UNLOCK_END_ALARM);
    return chrome.alarms.create(UNLOCK_END_ALARM, { when: Math.min(...ends) });
}

async function blockAllTabsIfNeeded() {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map(tab => blockTabIfNeeded(tab.id, tab.url)));
}

async function siteUnlockInfo(hostname) {
    const domain = matchedBlockedDomain(hostname || '');
    if (!domain) return { ok: false, reason: 'not-blocked' };
    const stats = await getSiteUnlockStats();
    return {
        ok: true,
        domain,
        count: stats.count,
        minutes: stats.minutes,
        waitMs: siteWaitMs(stats.count),
        options: SITE_UNLOCK_MINUTES,
        minReasonLength: MIN_REASON_LENGTH,
        focus: FOCUS_SITES.includes(domain),
    };
}

const UNLOCK_END_ALARM = 'unlockEnd';

// Reads unlockUntil fresh from storage on every check rather than caching it
// in a module-level variable — MV3 service workers get suspended and woken
// per event, resetting any in-memory cache, which previously let a stale
// "not unlocked" reading slip through a race right after a wake-up.
async function blockTabIfNeeded(tabId, url) {
    if (!url || url.startsWith('chrome://') || url.startsWith('chrome-extension://')) return;

    const hostname = getHostname(url);
    if (!hostname) return;

    const blockedDomain = matchedBlockedDomain(hostname);
    if (!blockedDomain) return;

    const { unlockUntil = 0 } = await chrome.storage.sync.get('unlockUntil');
    if (Date.now() < unlockUntil) return;

    const siteUnlock = (await getSiteUnlocks())[blockedDomain];
    if (siteUnlock && Date.now() < siteUnlock.until) return;

    addToHistory(url, hostname);
    const interstitial = chrome.runtime.getURL('blocked.html')
        + '?domain=' + encodeURIComponent(hostname)
        + '&url=' + encodeURIComponent(url);
    chrome.tabs.update(tabId, { url: interstitial });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'loading') return;
    blockTabIfNeeded(tabId, tab.url);
});

// A tab left open on a blocked site through an unlock window needs to be
// caught the moment it ends, not on its next navigation — chrome.alarms
// survives service worker suspension, unlike setTimeout, so it fires
// reliably even if the worker napped for the whole hour.
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name !== UNLOCK_END_ALARM) return;
    await blockAllTabsIfNeeded();
    await scheduleUnlockAlarm();
});

// Covers the case where the service worker restarts (extension reload,
// browser restart) mid-unlock and the alarm never got created for this run.
scheduleUnlockAlarm();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'getBlockedSites') {
        chrome.storage.sync.get(['unlockUntil', 'unlockSource']).then(({ unlockUntil = 0, unlockSource = null }) => {
            sendResponse({ blockedSites: BLOCKED_SITES, unlockUntil, unlockSource });
        });
        return true;
    } else if (message.action === 'requestUnlockCode') {
        const code = generateCode();
        const expiresAt = Date.now() + CODE_TTL_MS;
        chrome.storage.session.set({ pendingCode: code, pendingCodeExpiresAt: expiresAt })
            .then(() => sendResponse({ code, expiresAt }));
        return true;
    } else if (message.action === 'submitUnlockCode') {
        const entered = (message.code || '').trim().toUpperCase();
        chrome.storage.session.get(['pendingCode', 'pendingCodeExpiresAt']).then(async ({ pendingCode, pendingCodeExpiresAt = 0 }) => {
            if (!pendingCode || Date.now() > pendingCodeExpiresAt) {
                sendResponse({ ok: false, reason: 'expired' });
                return;
            }
            if (entered !== pendingCode) {
                sendResponse({ ok: false, reason: 'mismatch' });
                return;
            }
            const unlockUntil = Date.now() + UNLOCK_MS;
            await Promise.all([
                chrome.storage.sync.set({ unlockUntil, unlockSource: 'full' }),
                chrome.storage.session.remove(['pendingCode', 'pendingCodeExpiresAt']),
            ]);
            await scheduleUnlockAlarm();
            sendResponse({ ok: true, unlockUntil });
        });
        return true;
    } else if (message.action === 'relock') {
        // With a domain: end just that site's unlock. Without: lock everything.
        (async () => {
            if (message.domain) {
                const siteUnlocks = await getSiteUnlocks();
                delete siteUnlocks[message.domain];
                await chrome.storage.local.set({ siteUnlocks });
            } else {
                await Promise.all([
                    chrome.storage.sync.set({ unlockUntil: 0, unlockSource: null }),
                    chrome.storage.local.set({ siteUnlocks: {} }),
                ]);
            }
            await scheduleUnlockAlarm();
            await blockAllTabsIfNeeded();
            sendResponse({ ok: true });
        })();
        return true;
    } else if (message.action === 'getUnlockEnd') {
        // For the countdown overlay (timer.js): when does this page get blocked again?
        (async () => {
            const domain = matchedBlockedDomain(message.hostname || '');
            if (!domain) return sendResponse({ blocked: false });
            const [{ unlockUntil = 0 }, siteUnlocks] = await Promise.all([
                chrome.storage.sync.get('unlockUntil'),
                getSiteUnlocks(),
            ]);
            const now = Date.now();
            const site = siteUnlocks[domain]?.until > now ? siteUnlocks[domain] : null;
            const fullUntil = unlockUntil > now ? unlockUntil : 0;
            const [stats, { blockedHistory = [] }] = await Promise.all([
                getSiteUnlockStats(),
                chrome.storage.local.get('blockedHistory'),
            ]);
            sendResponse({
                blocked: true, domain, site, fullUntil,
                recent: blockedHistory.filter(entry => !entry.type).slice(0, RECENT_IN_OVERLAY)
                    .map(({ url, time }) => ({ url, time })),
                until: Math.max(fullUntil, site?.until || 0),
                today: { count: stats.count, minutes: stats.minutes },
            });
        })();
        return true;
    } else if (message.action === 'getSiteUnlockInfo') {
        siteUnlockInfo(message.hostname).then(sendResponse);
        return true;
    } else if (message.action === 'requestSiteUnlock') {
        // The pause starts here, after the reason and time box are fixed, so
        // it is spent looking at your own stated reason rather than at a form.
        (async () => {
            const info = await siteUnlockInfo(message.hostname);
            if (!info.ok) return sendResponse(info);
            const reason = (message.reason || '').trim();
            if (reason.length < MIN_REASON_LENGTH) return sendResponse({ ok: false, reason: 'reason-too-short' });
            if (!SITE_UNLOCK_MINUTES.includes(message.minutes)) return sendResponse({ ok: false, reason: 'bad-duration' });
            const pending = {
                domain: info.domain, reason, minutes: message.minutes,
                startedAt: Date.now(), waitMs: info.waitMs,
            };
            await chrome.storage.session.set({ ['siteUnlockPending_' + sender.tab.id]: pending });
            sendResponse({ ok: true, waitMs: info.waitMs });
        })();
        return true;
    } else if (message.action === 'confirmSiteUnlock') {
        (async () => {
            const key = 'siteUnlockPending_' + sender.tab.id;
            const { [key]: pending } = await chrome.storage.session.get(key);
            if (!pending) return sendResponse({ ok: false, reason: 'no-request' });
            if (Date.now() - pending.startedAt < pending.waitMs) return sendResponse({ ok: false, reason: 'too-early' });

            const now = Date.now();
            const until = now + pending.minutes * 60 * 1000;
            const [siteUnlocks, stats] = await Promise.all([getSiteUnlocks(), getSiteUnlockStats()]);
            siteUnlocks[pending.domain] = { until, reason: pending.reason, minutes: pending.minutes, startedAt: now };
            await Promise.all([
                chrome.storage.local.set({
                    siteUnlocks,
                    siteUnlockStats: { date: stats.date, count: stats.count + 1, minutes: stats.minutes + pending.minutes },
                }),
                chrome.storage.session.remove(key),
                addToHistory(message.url || '', pending.domain, { type: 'unlock', reason: pending.reason, minutes: pending.minutes }),
            ]);
            await scheduleUnlockAlarm();
            sendResponse({ ok: true, until });
        })();
        return true;
    }
});

// TEMPORARY, remove after use: one-time reset of today's unlock count so the
// pause before an unlock is back to its 20-second start. The flag makes it
// run only on the first start after this code was added.
chrome.storage.local.get('resetOnce_20261221').then(({ resetOnce_20261221 }) => {
    if (resetOnce_20261221) return;
    chrome.storage.local.set({
        siteUnlockStats: { date: todayKey(), count: 0, minutes: 0 },
        resetOnce_20261221: true,
    });
});
