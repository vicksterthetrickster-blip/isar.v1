// ui.js — app-wide touch behaviour that makes Isar feel like a native app:
// menus that close themselves, slide-over screens with iOS-style swipe-back, and an
// in-app confirmation pop-up (instead of the browser's own confirm() box).
// Only defines functions; main.js calls the init* functions on start-up.

// --- Drop-down menus ---
// Each menu with the element that opens it. Tapping anywhere else closes it.
const MENU_TRIGGERS = [
    ['curr-menu', 'curr-btn'],
    ['acct-curr-menu', 'acct-curr-btn'],
    ['bank-results', 'bank-search'],
    ['leak-menu', 'leak-btn']
];

function closeAllMenus() {
    document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
    const results = document.getElementById('bank-results');
    if (results) results.style.display = 'none';
}

function initDismissMenus() {
    initKeyboardAccess();
    document.addEventListener('pointerdown', e => {
        MENU_TRIGGERS.forEach(([menuId, triggerId]) => {
            const menu = document.getElementById(menuId), trigger = document.getElementById(triggerId);
            if (!menu || menu.contains(e.target) || (trigger && trigger.contains(e.target))) return;
            if (menuId === 'bank-results') menu.style.display = 'none';
            else menu.classList.remove('open');
        });
    }, true);
}

// --- Slide-over screens ---
// The function that closes each screen (used by swipe-back).
const SCREEN_CLOSERS = {
    'bank-screen': () => closeBank(),
    'account-screen': () => closeAccount(),
    'perf-screen': () => closePerformance(),
    'profile-screen': () => closeProfile(),
    'info-screen': () => closeInfoScreen()
};

// Watches the screens: whenever one opens or closes, the app behind it slides aside or back
// (the .screen-open class in styles.css) and any open menu is closed.
function initScreenTransitions() {
    const frame = document.querySelector('.phone-frame');
    const screens = Object.keys(SCREEN_CLOSERS).map(id => document.getElementById(id));
    const update = () => {
        frame.classList.toggle('screen-open', screens.some(s => s.classList.contains('open')));
        closeAllMenus();
        updateGlobeRunning();
    };
    const observer = new MutationObserver(update);
    screens.forEach(s => observer.observe(s, { attributes: true, attributeFilter: ['class'] }));
}

// iOS-style swipe-back: drag from the left edge of a screen to the right to close it.
// Past a third of the width (or a quick flick) it closes; otherwise it springs back.
const SWIPE_EDGE_PX = 28;

function initSwipeBack() {
    Object.keys(SCREEN_CLOSERS).forEach(id => {
        const screen = document.getElementById(id);
        let startX = null, startY = 0, startTime = 0, dx = 0, dragging = false;

        screen.addEventListener('touchstart', e => {
            const t = e.touches[0];
            const left = screen.getBoundingClientRect().left;
            if (e.touches.length !== 1 || t.clientX - left > SWIPE_EDGE_PX) return;
            startX = t.clientX; startY = t.clientY; startTime = Date.now(); dx = 0; dragging = false;
        }, { passive: true });

        screen.addEventListener('touchmove', e => {
            if (startX === null) return;
            const t = e.touches[0];
            dx = Math.max(0, t.clientX - startX);
            if (!dragging) {
                if (Math.abs(t.clientY - startY) > Math.abs(dx)) { startX = null; return; }   // vertical scroll, not a swipe
                if (dx < 6) return;
                dragging = true;
                screen.style.transition = 'none';
            }
            screen.style.transform = 'translateX(' + dx + 'px)';
            e.preventDefault();
        }, { passive: false });

        const finish = () => {
            if (startX === null) return;
            startX = null;
            if (!dragging) return;
            const fast = dx / Math.max(1, Date.now() - startTime) > 0.5;
            screen.style.transition = '';
            screen.style.transform = '';        // the CSS transition carries it on from where the finger let go
            if (dx > screen.offsetWidth / 3 || fast) SCREEN_CLOSERS[id]();
        };
        screen.addEventListener('touchend', finish);
        screen.addEventListener('touchcancel', finish);
    });
}

// --- Pull to refresh (Home) ---
// Pulling the Home tab down from the very top reads your banks again (skipping the 5-minute
// pause, since you asked), with fresh exchange rates and prices. Pulled far enough, it refreshes
// when you let go; otherwise it springs back. The spinner stays until everything has answered.
const PULL_TRIGGER_PX = 64;
const PULL_MAX_PX = 96;

let pullRefresh = null;          // the refresh in progress, if any

function refreshHome() {
    if (pullRefresh) return pullRefresh;
    pullRefresh = Promise.allSettled([syncConnectedBanks(), fetchLiveRates(false), refreshHoldingPrices()])
        .then(() => { pullRefresh = null; renderBalanceFreshness(); });
    return pullRefresh;
}

// The same refresh from a button on the net worth card, for a mouse or keyboard (pulling down
// needs a touch screen). It spins until everything has answered.
function refreshFromButton() {
    const button = document.getElementById('refresh-btn');
    if (button) { button.classList.add('spinning'); button.setAttribute('aria-busy', 'true'); }
    return refreshHome().then(() => {
        if (button) { button.classList.remove('spinning'); button.removeAttribute('aria-busy'); }
    });
}

function initPullToRefresh() {
    const content = document.querySelector('.phone-frame > .content');
    const indicator = document.getElementById('pull-indicator');
    let startY = null, pull = 0;
    const show = px => {
        indicator.style.height = px + 'px';
        indicator.classList.toggle('ready', px >= PULL_TRIGGER_PX);
    };
    content.addEventListener('touchstart', e => {
        if (pullRefresh || e.touches.length !== 1 || content.scrollTop > 0 || !isTabActive('accounts')) return;
        startY = e.touches[0].clientY;
        pull = 0;
        indicator.classList.add('pulling');
    }, { passive: true });
    content.addEventListener('touchmove', e => {
        if (startY === null) return;
        const dy = e.touches[0].clientY - startY;
        if (dy <= 0 || content.scrollTop > 0) { startY = null; indicator.classList.remove('pulling'); return show(0); }
        pull = Math.min(PULL_MAX_PX, dy * 0.5);         // half the finger's distance: it feels heavy, like iOS
        show(pull);
    }, { passive: true });
    const finish = () => {
        if (startY === null) return;
        startY = null;
        indicator.classList.remove('pulling');
        if (pull < PULL_TRIGGER_PX) return show(0);
        indicator.classList.add('refreshing');
        show(40);
        refreshHome().then(() => { indicator.classList.remove('refreshing'); show(0); });
    };
    content.addEventListener('touchend', finish);
    content.addEventListener('touchcancel', finish);
}

// --- The shared pop-up (#secure-modal) ---
// One box for forms, notices and confirmations. For screen readers it's a dialog: its heading
// (id="modal-heading") names it, focus moves into it and goes back to where it was when it
// closes, Tab stays inside it, and Escape closes it.
// Notices and confirmations that arrive while it's already open wait their turn (modalQueue),
// so a background message (e.g. "a bank couldn't update") never wipes out what you're doing.
const modalQueue = [];
let modalReturnFocus = null;

function isModalOpen() {
    return document.getElementById('secure-modal').style.display === 'flex';
}

// `alert`: true for a question that needs an answer (a confirmation).
function openModal(html, alert) {
    const box = document.getElementById('modal-content-box');
    if (!isModalOpen()) modalReturnFocus = document.activeElement;
    box.innerHTML = html;
    box.setAttribute('role', alert ? 'alertdialog' : 'dialog');
    box.setAttribute('aria-modal', 'true');
    if (box.querySelector('#modal-heading')) box.setAttribute('aria-labelledby', 'modal-heading');
    else box.removeAttribute('aria-labelledby');
    document.getElementById('secure-modal').style.display = 'flex';
    const first = box.querySelector('input, select, textarea') || box.querySelector('button');
    if (first) first.focus();
}

// Closes the pop-up, puts focus back, then shows the next waiting notice (if any).
function closeModalAndReset() {
    document.getElementById('secure-modal').style.display = 'none';
    document.getElementById('modal-content-box').innerHTML = '';
    pendingConfirm = null;
    const back = modalReturnFocus;
    modalReturnFocus = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    const next = modalQueue.shift();
    if (next) next();
}

// --- In-app confirmation pop-up ---
// Replaces the browser's confirm(), which shows the website address and looks out of place.
// `onConfirm` runs only if the user taps the confirm button.
let pendingConfirm = null;

// For pop-ups built in other files (dataprivacy.js): sets what the confirm button runs.
function setPendingConfirm(onConfirm) {
    pendingConfirm = onConfirm;
}

function showConfirmDialog(title, message, confirmLabel, onConfirm) {
    if (isModalOpen()) return modalQueue.push(() => showConfirmDialog(title, message, confirmLabel, onConfirm));
    openModal(
        '<div>' +
            '<h3 id="modal-heading" style="font-size: 1rem; font-weight: 700; color: #fff; margin-bottom: 4px;">' + escapeHTML(title) + '</h3>' +
            '<p style="font-size: 0.8125rem; color: #A1A1AA; line-height: 1.4;">' + escapeHTML(message) + '</p>' +
        '</div>' +
        '<div style="display: flex; gap: 10px;">' +
            '<button onclick="cancelConfirmDialog()" class="interactive-btn" style="flex: 1; background: #27272A; border: none; border-radius: 12px; padding: 12px; color: #fff; font-size: 0.875rem; font-weight: 600;">Cancel</button>' +
            '<button onclick="acceptConfirmDialog()" class="interactive-btn" style="flex: 1; background: #FF4D6D; border: none; border-radius: 12px; padding: 12px; color: #000; font-size: 0.875rem; font-weight: 700;">' + escapeHTML(confirmLabel) + '</button>' +
        '</div>', true);
    pendingConfirm = onConfirm;
}

// A message with a single OK button. Waits if another pop-up is open.
function showNotice(title, message) {
    if (isModalOpen()) return modalQueue.push(() => showNotice(title, message));
    openModal(
        '<div>' +
            '<h3 id="modal-heading" style="font-size: 1rem; font-weight: 700; color: #fff; margin-bottom: 4px;">' + escapeHTML(title) + '</h3>' +
            '<p style="font-size: 0.8125rem; color: #A1A1AA; line-height: 1.4;">' + escapeHTML(message) + '</p>' +
        '</div>' +
        '<button onclick="closeModalAndReset()" class="interactive-btn" style="background: #00FF85; border: none; border-radius: 12px; padding: 12px; color: #000; font-size: 0.875rem; font-weight: 700; width: 100%;">OK</button>');
}

function cancelConfirmDialog() {
    pendingConfirm = null;
    closeModalAndReset();
}

function acceptConfirmDialog() {
    const action = pendingConfirm;
    pendingConfirm = null;
    closeModalAndReset();
    if (action) action();
}

// --- Short message ---
// Slides in at the top for a few seconds, e.g. to confirm that something was saved.
const TOAST_MS = 3200;
let toastTimer = null;

// The toast is a polite live region (index.html), so screen readers read it out. The text goes
// in AFTER it's visible: a reader ignores changes to something that's hidden.
function showToast(message) {
    const toast = document.getElementById('toast');
    toast.hidden = false;
    toast.innerText = message;
    restartAnimation(toast, 'show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, TOAST_MS);
}

// --- Keyboard and screen-reader access ---
// Rows that act like buttons but are <div>s (role="button" tabindex="0") and settings switches
// (role="switch") work with Enter and Space, like a real button. Escape closes the top-most
// thing: a pop-up, the sign-out question, a menu, then a slide-over screen. Tab stays inside an
// open pop-up. One listener for the whole app, so new rows only need the role and tabindex.
const SCREENS_TOP_FIRST = ['info-screen', 'profile-screen', 'account-screen', 'bank-screen', 'perf-screen'];

function openDialogBox() {
    if (isModalOpen()) return document.getElementById('modal-content-box');
    const signout = document.getElementById('signout-dialog');
    return signout && signout.style.display === 'flex' ? signout : null;
}

function handleEscape() {
    if (isModalOpen()) return pendingConfirm ? cancelConfirmDialog() : closeModalAndReset();
    if (openDialogBox()) return closeSignOutDialog();
    if (document.querySelector('.dropdown-menu.open')) return closeAllMenus();
    const results = document.getElementById('bank-results');
    if (results && results.style.display === 'block') return closeAllMenus();
    const top = SCREENS_TOP_FIRST.find(id => document.getElementById(id).classList.contains('open'));
    if (top) SCREEN_CLOSERS[top]();
}

// Keeps Tab and Shift+Tab cycling through the open pop-up's buttons and fields.
function keepFocusInside(box, e) {
    const items = [...box.querySelectorAll('button, input, select, textarea, a[href], [tabindex="0"]')].filter(el => !el.disabled && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

function initKeyboardAccess() {
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') return handleEscape();
        if (e.key === 'Tab') {
            const box = openDialogBox();
            if (box) keepFocusInside(box, e);
            return;
        }
        const el = e.target;
        if ((e.key === 'Enter' || e.key === ' ') && el.matches && el.matches('[role="button"], [role="switch"]') && el.tagName !== 'BUTTON') {
            e.preventDefault();         // Space would otherwise scroll the page
            el.click();
        }
    });
}
