// ui.js — app-wide touch behaviour that makes Isar feel like a native app:
// menus that close themselves, slide-over screens with iOS-style swipe-back, and an
// in-app confirmation pop-up (instead of the browser's own confirm() box).
// Only defines functions; main.js calls the init* functions on start-up.

// --- Drop-down menus ---
// Each menu with the element(s) that open it. Tapping anywhere else closes it.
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
    initSheetGestures();
    document.addEventListener('pointerdown', e => {
        MENU_TRIGGERS.forEach(([menuId, ...triggerIds]) => {
            const menu = document.getElementById(menuId);
            const onTrigger = triggerIds.some(id => { const t = document.getElementById(id); return t && t.contains(e.target); });
            if (!menu || menu.contains(e.target) || onTrigger) return;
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
    const base = [...document.querySelectorAll('.phone-frame > .header, .phone-frame > .content, .phone-frame > .nav-bar')];
    const stack = SCREENS_TOP_FIRST.map(id => document.getElementById(id)), access = {};
    updateScreenAccess(base, stack, access);        // focus and inert, util.js (F3)
    const update = () => {
        frame.classList.toggle('screen-open', screens.some(s => s.classList.contains('open')));
        updateScreenAccess(base, stack, access);
        closeAllMenus();
        updateGlobeRunning();
    };
    const observer = new MutationObserver(update);
    screens.forEach(s => observer.observe(s, { attributes: true, attributeFilter: ['class'] }));
}

// iOS-style swipe-back: drag from the left edge of a screen to the right to close it.
// The screen stays under the finger, and the app behind slides back in step with it (F12).
// On release it closes if the flick would carry it past half the width, judged from the finger's
// speed over its last moves, not the whole drag (F11); otherwise it springs back. Either way a
// spring (util.js) carries the finger's speed on. With reduced motion it goes straight to the end.
const SWIPE_EDGE_PX = 28;
const SWIPE_START_PX = 10;       // a swipe starts after 10 px, so a tap or a wobble isn't one (WWDC18)

function initSwipeBack() {
    const base = [...document.querySelectorAll('.phone-frame > .header, .phone-frame > .content, .phone-frame > .nav-bar')];
    Object.keys(SCREEN_CLOSERS).forEach(id => {
        const screen = document.getElementById(id);
        let startX = null, startY = 0, dx = 0, width = 1, dragging = false, moveBase = false;
        let samples = [], stopSpring = null;

        // Puts the screen `x` px to the right, and the app behind where it would be at that point
        const place = x => {
            dx = Math.max(0, x);
            screen.style.transform = 'translateX(' + dx + 'px)';
            if (!moveBase) return;
            const p = Math.min(1, dx / width);
            base.forEach(el => {
                el.style.transform = `translateX(${-25 * (1 - p)}%)`;        // a CSS length, not a percentage shown to anyone
                el.style.opacity = String(0.5 + 0.5 * p);
            });
        };
        // The finger takes over: no CSS transition fights it. The app behind only moves when it's
        // what's behind (not under another screen) and motion is allowed (it's a parallax effect).
        const beginDrag = () => {
            dragging = true;
            moveBase = !prefersReducedMotion() &&
                !Object.keys(SCREEN_CLOSERS).some(other => other !== id && document.getElementById(other).classList.contains('open'));
            [screen, ...(moveBase ? base : [])].forEach(el => { el.style.transition = 'none'; });
        };
        // Hands the screen and the app behind back to styles.css: at rest, with no second animation,
        // or (`animate`) letting its transitions carry them from where they are
        const handBack = animate => {
            [screen, ...base].forEach(el => { el.style.transition = animate ? '' : 'none'; el.style.transform = ''; el.style.opacity = ''; });
            screen.style.visibility = '';
            if (animate) return;
            void screen.offsetWidth;            // apply the end state before the transitions come back
            [screen, ...base].forEach(el => { el.style.transition = ''; });
        };

        screen.addEventListener('touchstart', e => {
            if (e.touches.length !== 1) return;
            const t = e.touches[0];
            const caught = !!stopSpring && screen.classList.contains('open');   // springing back: catch it
            if (stopSpring && !caught) return;                                  // on its way out: let it go
            if (t.clientX - screen.getBoundingClientRect().left > SWIPE_EDGE_PX) return;
            width = screen.offsetWidth || 1;
            startX = t.clientX - (caught ? dx : 0); startY = t.clientY; samples = [];
            dragging = false;
            if (caught) { stopSpring(); stopSpring = null; beginDrag(); }     // it follows the finger at once
        }, { passive: true });

        screen.addEventListener('touchmove', e => {
            if (startX === null) return;
            const t = e.touches[0];
            const x = Math.max(0, t.clientX - startX);
            if (!dragging) {
                if (Math.abs(t.clientY - startY) > x) { startX = null; return; }   // vertical scroll, not a swipe
                if (x < SWIPE_START_PX) return;
                beginDrag();
            }
            addMoveSample(samples, x, performance.now());
            place(x);
            e.preventDefault();
        }, { passive: false });

        const finish = () => {
            if (startX === null) return;
            startX = null;
            if (!dragging) return;
            dragging = false;
            const velocity = releaseVelocity(samples, performance.now());
            // Closes for real straight away (focus, menus); the spring only finishes the picture
            if (projectMomentum(dx, velocity) > width / 2) SCREEN_CLOSERS[id]();
            const closing = !screen.classList.contains('open');   // the info screen may go back a page instead
            if (closing) screen.style.visibility = 'visible';     // stays visible while it slides off
            let settled = false;                // with reduced motion it settles before runSpring returns
            const stop = runSpring(dx, velocity, closing ? width : 0, closing ? 0.3 : 0.4, x => {
                // Opened again before it finished leaving: styles.css slides it back in from here
                if (closing && !settled && screen.classList.contains('open')) { settled = true; stop(); stopSpring = null; return handBack(true); }
                place(x);
            }, () => { settled = true; stopSpring = null; handBack(); });
            if (!settled) stopSpring = stop;
        };
        screen.addEventListener('touchend', finish);
        screen.addEventListener('touchcancel', finish);
    });
}

// --- Pull to refresh (Home) ---
// Pulling the Home tab down from the very top reads your banks again (skipping the 5-minute
// pause, since you asked), with fresh exchange rates and prices. Pulled far enough, it refreshes
// when you let go; otherwise it springs back. The spinner stays until everything has answered.
// The pull is an iOS-style rubber band (rubberBand in util.js): heavier the further you pull, with
// no wall. The Home tab moves with `transform`, so the page isn't re-laid out on every frame.
const PULL_TRIGGER_PX = 64;
const PULL_REFRESHING_PX = 40;   // where Home waits, spinner showing, while the refresh runs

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
    const panel = document.getElementById('panel-accounts');
    const indicator = document.getElementById('pull-indicator');
    let startY = null, pull = 0, height = 1, samples = [], stopSpring = null;
    // Moves Home down by `px` and fades the spinner in above it
    const show = px => {
        pull = px;
        panel.style.transform = px > 0.5 ? 'translateY(' + px + 'px)' : '';
        indicator.style.opacity = String(Math.min(1, px / PULL_TRIGGER_PX));
        indicator.classList.toggle('ready', px >= PULL_TRIGGER_PX);
    };
    // Springs Home to `to`, starting at the finger's speed (straight there with reduced motion)
    const settle = (to, velocity) => {
        if (stopSpring) stopSpring();
        stopSpring = runSpring(pull, velocity, to, 0.4, show, () => { stopSpring = null; });
    };
    content.addEventListener('touchstart', e => {
        if (pullRefresh || e.touches.length !== 1 || content.scrollTop > 0 || !isTabActive('accounts')) return;
        height = content.clientHeight || 1;          // read once here, never while the finger moves
        if (stopSpring) { stopSpring(); stopSpring = null; }
        // Caught while springing back: carry on from where it is (the finger distance that gives `pull`)
        startY = e.touches[0].clientY - Math.min(rubberBandInverse(pull, height), height * 4);
        samples = [];
    }, { passive: true });
    content.addEventListener('touchmove', e => {
        if (startY === null) return;
        const dy = e.touches[0].clientY - startY;
        if (dy <= 0 || content.scrollTop > 0) { startY = null; return show(0); }
        const px = rubberBand(dy, height);
        addMoveSample(samples, px, performance.now());
        show(px);
    }, { passive: true });
    const finish = () => {
        if (startY === null) return;
        startY = null;
        if (pull <= 0) return;                       // a tap or a scroll, not a pull
        const velocity = releaseVelocity(samples, performance.now());
        if (pull < PULL_TRIGGER_PX) return settle(0, velocity);
        indicator.classList.add('refreshing');
        settle(PULL_REFRESHING_PX, velocity);
        refreshHome().then(() => { indicator.classList.remove('refreshing'); settle(0, 0); });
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
let sheetCloseToken = 0;         // goes up whenever the sheet opens or closes, so an old slide-down can't hide a new pop-up
let stopSheetSpring = null;      // the sheet springing back or sliding away after a drag
let modalEdited = false;         // something was typed or picked in the open pop-up (initSheetGestures)
let modalBusyTicket = null;      // the pop-up whose save is waiting on the network (startModalTask)

// While it slides down (.closing) it no longer counts as open: focus has gone back, and a new
// pop-up can take its place at once.
function isModalOpen() {
    const overlay = document.getElementById('secure-modal');
    return overlay.style.display === 'flex' && !overlay.classList.contains('closing');
}

// `alert`: true for a question that needs an answer (a confirmation).
function openModal(html, alert) {
    const box = document.getElementById('modal-content-box');
    if (!isModalOpen()) {
        modalReturnFocus = document.activeElement;
        // Fresh (or replacing one that's sliding away): rises in from the bottom again
        const overlay = document.getElementById('secure-modal');
        sheetCloseToken++;
        if (stopSheetSpring) { stopSheetSpring(); stopSheetSpring = null; }
        overlay.classList.remove('closing');
        overlay.inert = false;
        box.style.transform = '';
        box.style.animation = '';
        box.scrollTop = 0;
    }
    box.innerHTML = html;
    modalEdited = false;                                // new content: nothing typed in it yet
    box.setAttribute('role', alert ? 'alertdialog' : 'dialog');
    box.setAttribute('aria-modal', 'true');
    if (box.querySelector('#modal-heading')) box.setAttribute('aria-labelledby', 'modal-heading');
    else box.removeAttribute('aria-labelledby');
    document.getElementById('secure-modal').style.display = 'flex';
    const first = box.querySelector('input, select, textarea') || box.querySelector('button');
    // preventScroll: the sheet is still below the screen while it rises, and iPhone would otherwise
    // shift the whole app to show the box. fitToScreen lifts the sheet above the keyboard instead.
    if (first) first.focus({ preventScroll: true });
}

// Closes the pop-up, puts focus back, then shows the next waiting notice (if any).
// The sheet slides down first (0.25s, quicker than its rise: F13, F16), unless a notice is
// waiting, which takes its place at once, or reduced motion is on. `slideOut` (drag to dismiss,
// initSheetGestures) runs the slide itself and calls back when it's done.
function closeModalAndReset(slideOut) {
    const overlay = document.getElementById('secure-modal'), box = document.getElementById('modal-content-box');
    pendingConfirm = null;
    const back = modalReturnFocus;
    modalReturnFocus = null;
    const next = modalQueue.shift();
    const token = ++sheetCloseToken;
    const hide = () => {
        if (token !== sheetCloseToken) return;          // a new pop-up opened meanwhile
        overlay.classList.remove('closing');
        overlay.inert = false;
        overlay.style.display = 'none';
        box.style.transform = '';
        box.style.animation = '';
        box.innerHTML = '';
    };
    if (next || prefersReducedMotion() || overlay.style.display !== 'flex') hide();
    else {
        // A drag that sprang back left animation: none on the box; clear it, or the slide-down can't run
        if (typeof slideOut !== 'function') box.style.animation = '';
        overlay.classList.add('closing');
        overlay.inert = true;                           // its buttons can't be pressed or read out on the way down
        if (typeof slideOut === 'function') slideOut(hide);
        else whenAnimationEnds(box, hide, 500);
    }
    if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    if (next) next();
}

// --- A save that waits on the network (Constible review, 25 Dec 2026) ---
// Adding a coin fetches its live price before saving. While that runs, the pop-up can't be tapped
// or dragged away, and a second tap on Save starts nothing: startModalTask gives a ticket, or null
// if this pop-up's save is already running. finishModalTask ends it and says whether the SAME
// pop-up is still open, so a late answer never saves from, or closes, a pop-up that was closed
// (Escape) or replaced meanwhile.
function startModalTask() {
    if (!isModalOpen() || modalBusyTicket === sheetCloseToken) return null;
    modalBusyTicket = sheetCloseToken;
    return modalBusyTicket;
}

function finishModalTask(ticket) {
    if (modalBusyTicket === ticket) modalBusyTicket = null;
    return ticket === sheetCloseToken && isModalOpen();
}

// --- Sheet gestures (F13) ---
// Like an iOS sheet: tap the dark area above it to close it, or drag it down (by its handle, or
// anywhere once it's scrolled to the top). It follows the finger, then slides away or springs
// back at the finger's speed. Some never close this way: a question that needs an answer (a
// confirmation), a form with something typed into it, and a pop-up whose save is still running.
// They stretch a little (rubber band) and spring back, so nothing is decided or lost by accident.
// Cancel, Escape and Save still close them.
const SHEET_DRAG_START_PX = 10;
// The top strip of the sheet, around its grab handle: a drag from here always moves the sheet,
// even if the sheet's own content is scrolled (like iOS). 36px: the 12px gap, the 5px handle, and
// the start of the gap under it, so a thumb can find it.
const SHEET_HANDLE_PX = 36;

function sheetNeedsAnswer() {
    return !!pendingConfirm || modalEdited || modalBusyTicket === sheetCloseToken ||
        document.getElementById('modal-content-box').getAttribute('role') === 'alertdialog';
}

function initSheetGestures() {
    const overlay = document.getElementById('secure-modal'), box = document.getElementById('modal-content-box');
    let startY = null, startX = 0, y = 0, height = 1, dragging = false, samples = [], swallowClick = false, fromHandle = false;
    const place = px => { y = Math.max(0, px); box.style.transform = y ? 'translateY(' + y + 'px)' : ''; };
    // Confirmations stretch less and less (rubber band); others follow the finger exactly
    const follow = d => (sheetNeedsAnswer() ? rubberBand(d, height) : d);
    const fingerFor = px => (sheetNeedsAnswer() ? Math.min(rubberBandInverse(px, height), height * 4) : px);
    // Typing or picking anything in the pop-up means a stray tap or drag mustn't throw it away
    box.addEventListener('input', () => { modalEdited = true; });
    box.addEventListener('change', () => { modalEdited = true; });

    overlay.addEventListener('click', e => {
        if (e.target === overlay && isModalOpen() && !sheetNeedsAnswer()) closeModalAndReset();
    });
    // A drag that ends on a button must not press it (it could be "Remove")
    box.addEventListener('click', e => {
        if (!swallowClick) return;
        swallowClick = false;
        e.preventDefault();
        e.stopPropagation();
    }, true);

    box.addEventListener('touchstart', e => {
        startY = null;
        if (e.touches.length !== 1 || !isModalOpen()) return;
        // A chart in the sheet (data-sheet-nodrag) reads the finger itself: it never drags the sheet
        if (e.target && e.target.closest && e.target.closest('[data-sheet-nodrag]')) return;
        const t = e.touches[0];
        fromHandle = t.clientY - box.getBoundingClientRect().top < SHEET_HANDLE_PX;
        if (box.scrollTop > 0 && !fromHandle) return;  // scrolled down: this touch scrolls the sheet's content
        if (stopSheetSpring) { stopSheetSpring(); stopSheetSpring = null; }   // caught while springing back
        else y = 0;                                     // at rest (a new pop-up starts in place)
        height = box.offsetHeight || 1;
        startX = t.clientX;
        startY = t.clientY - fingerFor(y);
        samples = [];
        dragging = y > 0;
        swallowClick = false;
    }, { passive: true });

    box.addEventListener('touchmove', e => {
        if (startY === null) return;
        const t = e.touches[0];
        const d = t.clientY - startY;
        if (!dragging) {
            const sideways = Math.abs(t.clientX - startX);
            // iPhone decides on the FIRST move whether it scrolls; after that it ignores
            // preventDefault. So a downward move is claimed at once, before the 10px test: at the top
            // (or on the handle) pulling down can't scroll the sheet's content anyway.
            if (d > 0 && d >= sideways && e.cancelable) e.preventDefault();
            if (Math.max(Math.abs(d), sideways) < SHEET_DRAG_START_PX) return;
            if (d <= sideways || (box.scrollTop > 0 && !fromHandle)) { startY = null; return; }   // a scroll or a sideways move
            dragging = true;
            box.style.animation = 'none';               // the rise-in mustn't fight the finger
        }
        const px = follow(Math.max(0, d));
        addMoveSample(samples, px, performance.now());
        place(px);
        e.preventDefault();
    }, { passive: false });

    const finish = () => {
        if (startY === null) return;
        startY = null;
        if (!dragging) return;
        dragging = false;
        swallowClick = true;
        setTimeout(() => { swallowClick = false; }, 300);
        const velocity = releaseVelocity(samples, performance.now());
        if (!sheetNeedsAnswer() && projectMomentum(y, velocity) > height / 2) {
            return closeModalAndReset(hide => {
                stopSheetSpring = runSpring(y, velocity, height, 0.3, place, () => { stopSheetSpring = null; hide(); });
            });
        }
        stopSheetSpring = runSpring(y, velocity, 0, 0.4, place, () => { stopSheetSpring = null; });
    };
    box.addEventListener('touchend', finish);
    box.addEventListener('touchcancel', finish);
}

// --- The on-screen keyboard, and a screen iPhone leaves short (iPhone fixes, 25 Dec 2026) ---
// On iPhone the keyboard doesn't make the page shorter: it covers the bottom of it, so a pop-up
// sheet sat behind it, and iPhone shifted the whole app to show the text box. Some iOS versions
// also leave the visible area short or shifted after the keyboard closes (Apple developer forums
// thread 800125, WebKit bug 297779), which cut off the tab bar until the app was closed.
// So the app is fitted to the part of the screen you can actually see (window.visualViewport):
// --vv-top and --vv-bottom on .phone-frame (styles.css), .keyboard-open while the keyboard is up.
const KEYBOARD_MIN_PX = 120;     // a gap this tall at the bottom is the keyboard, not a stuck screen

// Which part of the page can be seen: `top` and `bottom` are the hidden strips (px) above and
// below it, `keyboard` says the bottom one is the keyboard. While zoomed in (pinch) the visible
// part is meant to be small, so nothing is fitted then.
function visibleArea(viewport, pageHeight) {
    if (!viewport || !(pageHeight > 0) || Math.abs((viewport.scale || 1) - 1) > 0.01) return { top: 0, bottom: 0, keyboard: false };
    const top = Math.max(0, Math.round(viewport.offsetTop || 0));
    const bottom = Math.max(0, Math.round(pageHeight - (viewport.offsetTop || 0) - viewport.height));
    return { top, bottom, keyboard: bottom >= KEYBOARD_MIN_PX };
}

// Keeps the text box you're typing in visible inside the sheet, above the keyboard. Only the
// sheet's own content scrolls, never the app behind it.
function keepFieldInSheet() {
    const box = document.getElementById('modal-content-box'), field = document.activeElement;
    if (!box || !field || field === box || !box.contains(field) || !field.getBoundingClientRect) return;
    const f = field.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (f.bottom > b.bottom - 16) box.scrollTop += f.bottom - b.bottom + 16;
    else if (f.top < b.top + 16) box.scrollTop -= b.top + 16 - f.top;
}

// Fits the app to the visible screen now. With no keyboard, anything iPhone scrolled to show a
// text box is put back to the top: nothing in Isar's frame is meant to scroll as a whole.
function fitToScreen() {
    const frame = document.querySelector('.phone-frame');
    if (!frame) return;
    const area = visibleArea(window.visualViewport, window.innerHeight);
    frame.style.setProperty('--vv-top', area.top + 'px');
    frame.style.setProperty('--vv-bottom', area.bottom + 'px');
    frame.classList.toggle('keyboard-open', area.keyboard);
    if (area.keyboard) return keepFieldInSheet();
    if (window.scrollY) window.scrollTo(0, 0);
    frame.scrollTop = 0;
}

function initViewportFit() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let queued = false;
    const queue = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; fitToScreen(); });
    };
    viewport.addEventListener('resize', queue);
    viewport.addEventListener('scroll', queue);
    window.addEventListener('resize', queue);
    // The keyboard closing (a text box losing focus) or coming back to the app re-checks it, after
    // iPhone has finished moving things (it doesn't always report the last move)
    document.addEventListener('focusout', () => setTimeout(queue, 150));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(queue, 150); });
    fitToScreen();
}

// --- In-app confirmation pop-up ---
// Replaces the browser's confirm(), which shows the website address and looks out of place.
// `onConfirm` runs only if the user taps the confirm button.
let pendingConfirm = null;

// For pop-ups built in other files (dataprivacy.js): sets what the confirm button runs.
function setPendingConfirm(onConfirm) {
    pendingConfirm = onConfirm;
}

// Built from the shared sheet classes in styles.css (.sheet-title, .sheet-btn...), the same as the
// typed confirmation in dataprivacy.js, so every question looks alike (F18).
function showConfirmDialog(title, message, confirmLabel, onConfirm) {
    if (isModalOpen()) return modalQueue.push(() => showConfirmDialog(title, message, confirmLabel, onConfirm));
    openModal(
        '<div>' +
            '<h3 id="modal-heading" class="sheet-title">' + escapeHTML(title) + '</h3>' +
            '<p class="sheet-text">' + escapeHTML(message) + '</p>' +
        '</div>' +
        '<div class="sheet-actions">' +
            '<button onclick="cancelConfirmDialog()" class="interactive-btn sheet-btn">Cancel</button>' +
            '<button onclick="acceptConfirmDialog()" class="interactive-btn sheet-btn danger">' + escapeHTML(confirmLabel) + '</button>' +
        '</div>', true);
    pendingConfirm = onConfirm;
}

// A message with a single OK button. Waits if another pop-up is open.
function showNotice(title, message) {
    if (isModalOpen()) return modalQueue.push(() => showNotice(title, message));
    openModal(
        '<div>' +
            '<h3 id="modal-heading" class="sheet-title">' + escapeHTML(title) + '</h3>' +
            '<p class="sheet-text">' + escapeHTML(message) + '</p>' +
        '</div>' +
        '<button onclick="closeModalAndReset()" class="interactive-btn sheet-btn primary">OK</button>');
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
// thing: a pop-up (the sign-out question is one too), a menu, then a slide-over screen. Tab stays inside an
// open pop-up. One listener for the whole app, so new rows only need the role and tabindex.
const SCREENS_TOP_FIRST = ['info-screen', 'profile-screen', 'account-screen', 'bank-screen', 'perf-screen'];

function openDialogBox() {
    return isModalOpen() ? document.getElementById('modal-content-box') : null;
}

function handleEscape() {
    if (isModalOpen()) return pendingConfirm ? cancelConfirmDialog() : closeModalAndReset();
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
