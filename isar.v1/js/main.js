// main.js — navigation and start-up. Loaded LAST, so everything it calls already exists.

// Like a native tab bar: switching closes any open menu and starts the new tab at the top;
// tapping the tab you're already on scrolls it back to the top.
function switchTab(tabName, btnElement) {
    const content = document.querySelector('.phone-frame > .content');
    closeAllMenus();
    if (btnElement.classList.contains('active')) {
        content.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });   // Reduce Motion: jump (F5)
        return;
    }
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    document.getElementById('panel-' + tabName).classList.add('active');

    // aria-current tells VoiceOver which tab is open ("Home, current page") (F6).
    document.querySelectorAll('.nav-btn').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
    btnElement.classList.add('active');
    btnElement.setAttribute('aria-current', 'page');
    content.scrollTop = 0;
    refreshActiveTab();
    updateGlobeRunning();
}

function isTabActive(tabName) {
    return document.getElementById('panel-' + tabName).classList.contains('active');
}

// Globe and Insights add up every account, so they're only redrawn while they're on screen.
function refreshActiveTab() {
    if (isTabActive('globe')) renderGlobeTab();
    if (isTabActive('insights')) renderInsightsTab();
}

// The globe only animates while it can be seen, which saves battery.
function updateGlobeRunning() {
    const covered = document.querySelector('.phone-frame').classList.contains('screen-open');
    if (isTabActive('globe') && !covered) startGlobe();
    else stopGlobe();
}

// Initialize instantly with fallback rates so the UI never shows a blank state,
// then fetch live rates and re-render once they arrive.
function startApp() {
    applySavedRates();                  // first, so everything below uses the newest rates this device has
    upgradeLinkedAccounts();
    revalueHoldings();                  // investment accounts with holdings work out their balance
    recordDailySnapshot();
    renderUser();
    renderSettings();
    renderAccounts();
    renderConnectTab();
    renderCurrencyMenu();
    selectCurrency(SAVED.displayCurrency || BASE_CURRENCY);
    initPerfScrub();
    initPerfHover();
    initDismissMenus();
    initScreenTransitions();
    initSwipeBack();
    initPullToRefresh();
    initViewportFit();                  // the app fits above the iPhone keyboard (ui.js)
    initGlobe();
    refreshRateHistory();
    // The daily summary waits for live rates, so it compares real numbers.
    fetchLiveRates(false).then(() => { if (!needsSetup()) showDailySummary(); });
    refreshHoldingPrices();             // live crypto prices (and, once the server exists, broker sync and share prices)
    // Real accounts: compare with the online copy, then upload changes.
    // Coming back from a bank's approval page: save it, then pull the first balances, but only
    // once the online comparison is done (syncConnectedBanks waits for it), so a newer online
    // copy can't replace the accounts it adds.
    // First of all: is the app lock on, turned on from another device (lock.js)? Then the page is
    // already reloading to the lock screen, and a bank's one-time code is kept for after it.
    checkLockOnOpen().then(open => {
        if (!open) return;
        const cloudCheck = startCloudSync();
        Promise.all([cloudCheck, finishBankConnect()]).then(() => syncConnectedBanks());
    });
    // Back in the app: read the banks again, unless that happened in the last 5 minutes. After
    // connecting a bank elsewhere (e.g. in Safari) it always reads, so the bank shows straight away.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) appReturned(); });
    // Keep an open dashboard current without relying on a page reload.
    setInterval(() => { fetchLiveRates(false); refreshHoldingPrices(); keepCloudInSync(); syncConnectedBanks(); }, 5 * 60 * 1000);
}

// Keeps the app's own files (page, styles, scripts, icons) on the device so Isar opens offline
// (sw.js). It never stores Isar's server, Supabase or any bank answer: none of your money data.
function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost')) return;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .catch(e => console.warn('Offline support could not start:', e));
}

// --- Start-up: runs last, once every function and variable above exists ---
// Nobody signed in: only the sign-in screen. Signing in reloads the page and lands here again.
// Signed in for the first time: the app starts underneath and the setup screens show on top.
// App lock on: only the lock screen. Your data is loaded after the server says it's you (lock.js).
function openApp() {
    startApp();
    if (needsSetup()) showSetup();
}

const START_LOCKED = needsUnlock();     // lock.js
if (!START_LOCKED) initStorage();       // your saved data, settings and accounts (storage.js)
initCloud();                            // what this device knows about the online copy (cloud.js)
takeBankReturn();                       // back from a bank: keep its code until someone is signed in (bankconnect.js)
watchSignIn();                          // checks the sign-in with Supabase, and handles links from Isar's emails
registerServiceWorker();
if (START_LOCKED) {
    openThroughLock();
} else if (getSession()) {
    openApp();
} else {
    showAuthScreen();
}
