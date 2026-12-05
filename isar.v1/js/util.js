// util.js — small helpers every other file uses. Loaded right after data.js, before anything
// that builds HTML, so they exist wherever they're needed.

// Makes text safe to put inside HTML (and inside a "quoted" attribute). Use it on anything that
// came from a person or a provider: bank names, account names, transaction descriptions, ids.
function escapeHTML(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// True if the person has asked their phone or computer for less motion. The browser keeps the
// answer up to date, so it's looked up once and then only read.
let reducedMotionQuery = null;
function prefersReducedMotion() {
    if (!reducedMotionQuery) reducedMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    return reducedMotionQuery.matches;
}

// Runs `done` once `el`'s CSS animation or transition has finished, instead of guessing its
// length with a timer. If the element has no animation (e.g. reduced motion turns it off), `done`
// runs straight away; `maxMs` is a safety net in case the browser never reports the end.
function whenAnimationEnds(el, done, maxMs) {
    let finished = false;
    let timer = null;
    const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        el.removeEventListener('animationend', onEnd);
        el.removeEventListener('transitionend', onEnd);
        done();
    };
    const onEnd = e => { if (e.target === el) finish(); };
    const style = getComputedStyle(el);
    const animated = style.animationName && style.animationName !== 'none' && parseFloat(style.animationDuration) > 0;
    const transitioned = parseFloat(style.transitionDuration) > 0;
    if (!animated && !transitioned) return finish();
    el.addEventListener('animationend', onEnd);
    el.addEventListener('transitionend', onEnd);
    timer = setTimeout(finish, maxMs || 1000);
}
