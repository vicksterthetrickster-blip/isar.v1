# Isar full UI review (25 Dec 2026)

Reviewer: UI Expert (`ui-expert`). Review only: no app code changed.
Scope: every user-facing front-end file: `isar.v1/index.html`, `isar.v1/css/styles.css`, and the UI parts of
`isar.v1/js/` (ui.js, util.js, main.js, rates.js, accounts.js, graph.js, performance.js, globe.js,
transactions.js, insights.js, connect.js, bankconnect.js, profile.js, setup.js, signin.js, holdings.js).
Knowledge base: `.claude/ui-expert/knowledge.md`.

## Plain-language summary (read this first)

- **Overall: 69%** of the checks pass (51 points out of 74 checks).
- **Money clarity is Isar's strongest area: 96%** (11.5 of 12). Amounts are exact, line up, carry a +/− sign and
  an arrow (not only colour), say how fresh they are, and hide properly with Hide balances.
- **Good UI principles (Laws of UX + NN/g heuristics): 74%** (12.5 of 17).
- **iOS feel: 59%** (9.5 of 16). Split in two, the story is clear: Isar **looks** like iOS (94%, 7.5 of 8) but
  does not yet **move** like iOS (25%, 2 of 8). Drags let go at a fixed pace instead of at your finger's
  speed, pull-to-refresh stops dead instead of stretching, and the bottom sheet has a grab handle you can't grab.
- **Accessibility: 56%** (9.5 of 17). Strong basics (contrast, focus ring, dialogs, reduced motion in CSS) but
  small tap targets, screens that don't move keyboard/screen-reader focus, and a few unnamed controls.
- **Motion and performance: 67%** (8 of 12).

What the jargon means:
- *Spring / velocity hand-off*: when you let go of something you were dragging, it should keep moving at the speed
  your finger had, then settle. A fixed-time animation ("timer") forgets that speed, so it feels slightly dead.
- *Rubber band*: dragging past an edge gets heavier and heavier but never hits a wall.
- *Touch target*: the invisible area you can tap. Apple says at least 44 × 44 points.
- *Inert*: telling the browser "everything behind this screen is switched off", so keyboard and screen reader
  can't wander into it.

Top fixes, in order: (1) show refreshed money straight away (F1), (2) accept "1,234.50" in money boxes (F2),
(3) move focus into slide-over screens (F3), (4) bigger tap areas (F4), (5) rubber-band pull-to-refresh (F10).

---

## Method

1. Read the knowledge base (Laws of UX, NN/g, WWDC18/23, HIG targets, WCAG 2.2, money-app rules).
2. Read every UI file above (index.html 1-729, styles.css 1-520, ui.js 1-310, util.js 1-148, main.js 1-97,
   rates.js 1-345, accounts.js 1-515, graph.js 1-117, performance.js 1-321, globe.js 120-404, transactions.js
   228-383, plus targeted reads/searches of the rest).
3. Wrote the rubric below **before** scoring. Each check: pass = 1, partial = 0.5, fail = 0, n/a excluded.
   Category % = points ÷ applicable checks. Overall % = all points ÷ all applicable checks.
4. Contrast ratios computed with the WCAG 2.x relative-luminance formula in Node (numbers below).
5. Static review only: no phone, no browser run. Anything that needs a finger on a real iPhone is listed at the end.

## Rubric and scores

### A. Good-UI principles (Laws of UX, NN/g heuristics): 12.5 / 17 = 74%

| ID | Check | Score | Evidence |
|---|---|---|---|
| A1 | Jakob's Law: iOS patterns exist **and** behave like iOS | 0.5 | Tab bar, swipe-back, sheet, pull-to-refresh exist (styles.css:102, ui.js:61, styles.css:499, ui.js:127). But sheet handle can't be dragged (styles.css:506, ui.js:183/190) and tab switch slides (styles.css:129) |
| A2 | Fitts's Law: key actions in thumb reach; small icons get a bigger hit area | 0.5 | Tab bar at bottom (styles.css:102). Eye 26 px + refresh 26 px side by side (styles.css:467, index.html:47/52); rates button 24 px (styles.css:139) with no enlarged hit area |
| A3 | Hick's Law: choices grouped and ordered | 1 | Add tab: Connect / Search / Your accounts / Suggested / By hand (index.html:179-209); settings in labelled groups (index.html:458-532) |
| A4 | Doherty threshold: < 400 ms or visible progress | 0.5 | Spinners and freshness lines (rates.js:331-345, ui.js:117-125). But manual rate refresh holds new numbers for up to 1.2 s on purpose (rates.js:106, 158-161) |
| A5 | Goal-gradient: progress shown in multi-step flows | 1 | Setup progress dots (index.html:571, styles.css:262-264) |
| A6 | Peak-end: the best moment feels good | 1 | Setup "You're all set" + first net worth with pop-in tick (index.html:593-601, styles.css:283-285) |
| A7 | Miller's Law: long lists chunked | 1 | Account groups with subtotals (accounts.js:265-275); transactions by day (transactions.js:292); "Show more" paging (transactions.js:307) |
| A8 | Serial position: most important first | 1 | Net worth card is first on Home (index.html:42-84) |
| A9 | Von Restorff: accent colours reserved for what matters | 0.5 | Green means money in, active, primary button, positive change, rate status and avatar ring (styles.css:15 comment; rates.js:54; index.html:450). Danger red is reserved well |
| A10 | Postel's Law: money inputs accept "1,234.5", "1.234,5", spaces | 0 | `type="number"` + `Number(raw)` rejects "1,234.50" (accounts.js:452, 474-476; connect.js:323) |
| A11 | Tesler's Law: Isar carries the complexity (conversion) | 1 | Converted amounts with ≈ shown automatically (accounts.js:18-24, 169-173) |
| A12 | NN/g 1 Visibility of system status | 1 | "Bank data from 15 Dec", stale dot, red warning (accounts.js:59-105); rate status (rates.js:47-71); toasts (ui.js:254) |
| A13 | NN/g 3 User control and freedom | 0.5 | Back buttons, Escape, swipe-back, Cancel (ui.js:276-284). Sheet can't be closed by tapping outside or dragging down (ui.js:183, 190: no listeners) |
| A14 | NN/g 4 Consistency and standards | 0.5 | Two confirm styles: centred pop-up for sign-out (index.html:538-549) vs bottom sheet for every other confirm (ui.js:210-222). 202 hard-coded hex colours and 109 `style="` in JS, 125 `style="` in index.html bypass the tokens (styles.css:5-26) |
| A15 | NN/g 5 Error prevention | 1 | Confirm before remove (connect.js:280, holdings.js:502); delete account needs a ticked box (dataprivacy.js:6) |
| A16 | NN/g 9 Error messages in plain words that fit the error | 0.5 | Plain words, but "Enter an amount of 0 or more." is shown for "1,234.50", which is not the problem (accounts.js:476) |
| A17 | Aesthetic-usability: consistent, polished look | 1 | Tokens for colour, space and type (styles.css:5-26); consistent radii and surfaces |

### B. iOS-likeness: 9.5 / 16 = 59% (looks 7.5 / 8 = 94%; moves 2 / 8 = 25%)

| ID | Check | Group | Score | Evidence |
|---|---|---|---|---|
| B1 | Tab bar: bottom, icon + 11 px label, frosted glass, re-tap scrolls to top | Looks | 1 | styles.css:102-115; main.js:8-11 |
| B2 | Tab switch is instant, like iOS | Looks | 0.5 | Panels slide up 8 px over 0.25 s (styles.css:129). Subtle, but iOS doesn't animate tab content |
| B3 | Push screens slide in from the right, app behind drifts −25% and dims | Looks | 1 | styles.css:209-219 |
| B4 | Swipe-back from left edge, direction lock, 1:1 tracking from the grab point | Moves | 1 | ui.js:66-85 (edge 28 px, vertical-vs-horizontal lock, `translateX(dx)`) |
| B5 | Gesture starts after ~10 pt (hysteresis) | Moves | 0.5 | 6 px for swipe-back (ui.js:79), 5 px for globe (globe.js:24). Has hysteresis, but about half Apple's figure |
| B6 | Release decision uses speed at release (last ~100 ms) | Moves | 0 | Average speed over the whole drag: `dx / (Date.now() - startTime)` (ui.js:91) |
| B7 | Release hands the finger's speed to the settle animation | Moves | 0 | Releases into a fixed 0.42 s CSS curve (ui.js:92-93, styles.css:212-216) |
| B8 | Interruptible without a jump; background follows the finger | Moves | 0.5 | CSS transitions retarget from the current spot (no jump) but restart at zero speed; app behind stays at −25% during the drag (ui.js:83 moves only the screen; styles.css:219) |
| B9 | Rubber band at edges (no hard stop) | Moves | 0 | Pull-to-refresh: `Math.min(PULL_MAX_PX, dy * 0.5)`, straight line then a wall at 96 px (ui.js:106, 145) |
| B10 | Native scroll bounce kept inside scroll areas; always draggable | Looks | 1 | `.content` `overscroll-behavior: contain` + 1 px-taller strip (styles.css:67, 72-77) |
| B11 | Bottom sheet look: rises from bottom, grab handle, round top, safe area | Looks | 1 | styles.css:499-507, 226 |
| B12 | Sheet behaviour: drag down / tap outside to close; animated exit | Moves | 0 | Closes by `display = 'none'` at once (ui.js:190); no overlay tap or drag listener anywhere |
| B13 | Pull-to-refresh: threshold, ready state, spinner until all done | Looks | 1 | ui.js:105-159; styles.css:490-491 |
| B14 | Press feedback on touch (scale on `:active`, ~100 ms) | Looks | 1 | styles.css:95, 112, 117, 131-132 (0.12 s) |
| B15 | System feel: no tap flash, no text select, no callout, no double-tap delay, safe areas, standalone, 16 px inputs | Looks | 1 | styles.css:85-90, 162-180; index.html:5-17 |
| B16 | Momentum after a free drag (globe flick keeps spinning, then slows) | Moves | 0 | Drag stops dead on release (globe.js:322-325); spin then resumes at a fixed rate (globe.js:247-248) |
| B17 | Haptics | — | n/a | iOS Safari doesn't support `navigator.vibrate`; not possible on the web today |

### C. Accessibility: 9.5 / 17 = 56%

| ID | Check | Score | Evidence |
|---|---|---|---|
| C1 | `prefers-reduced-motion` covers every CSS animation/transition | 1 | styles.css:182-192 (universal 0.01 ms + named rules) |
| C2 | Reduced motion respected in JS | 0.5 | Globe still (globe.js:130, 234, 260). Tapping the active tab scrolls with `behavior: 'smooth'` (main.js:9); an explicit JS `smooth` overrides the CSS `scroll-behavior: auto` |
| C3 | Progress stays visible with reduced motion | 0.5 | Refresh button: the intended slow 2.4 s spin (styles.css:474) loses to the universal `!important` rule (styles.css:188), so the icon doesn't move at all and nothing else changes on screen. Rates button keeps text "Refreshing rates…" (rates.js:81) |
| C4 | Text contrast ≥ 4.5:1 | 1 | Computed: faint #8A8A93 on bg 5.81, on surface 5.46, on #1E1E24 4.85; danger #FF4D6D on bg 6.19; accent on bg 14.82; black on accent 15.64 |
| C5 | Non-text contrast ≥ 3:1 (input and control edges) | 0 | Input border #27272A on #121216 = 1.25:1 (styles.css:514, 253; accounts.js:453); inputs inside the sheet use the same fill as the sheet (styles.css:502 vs 514) |
| C6 | Visible keyboard focus | 1 | `:focus-visible` 2 px accent ring (styles.css:194) |
| C7 | Dialogs: role, name, focus in, focus trap, Escape, focus back | 1 | ui.js:175-198, 286-310; sign-out alertdialog (index.html:539) |
| C8 | Slide-over screens move focus in; content behind is inert | 0 | No focus move on open (accounts.js:296-307, performance.js:202-207, profile.js:111-117); no `inert` anywhere in js/ or index.html |
| C9 | Icon-only controls have accessible names | 0.5 | Good: eye, refresh, back (index.html:47, 52, 238). Avatar has only `title`, its name is the initials (index.html:30); rates refresh `title` only (index.html:79); bank filter has placeholder only (bankconnect.js:172) |
| C10 | Targets ≥ 24 × 24 CSS px (WCAG 2.2 AA 2.5.8) | 1 | Smallest found: `.rates-btn` 24 (styles.css:139), `.eye-btn` 26 (styles.css:467). Leak bars width depends on period count (insights.js:188): not measured |
| C11 | Targets ≥ 44 × 44 pt (Apple HIG) | 0 | 24 (styles.css:139), 26 (styles.css:467), 38 back (styles.css:494), 38 avatar (index.html:30), "Remove"/"+ Link" ~28 tall (connect.js:142, 152), timeframe ~28 (accounts.js:324) |
| C12 | Custom controls: roles + keyboard | 1 | `role="button"`/`role="switch"` with Enter/Space (ui.js:296-309); `aria-pressed`/`aria-checked` (profile.js:40-61, transactions.js:285) |
| C13 | Charts have a text alternative; interactive parts not hidden | 0.5 | Globe canvas labelled + list (index.html:130-131). Leak chart is `role="img"` but contains buttons, which `role="img"` hides from screen readers (insights.js:186-188) |
| C14 | Text resizable, zoom allowed, nothing tiny | 0.5 | Zoom allowed (index.html:6), rem tokens (styles.css:21-25). Graph markers use `font-size="9"` inside an SVG stretched by `preserveAspectRatio="none"` (graph.js:96; index.html:103, 380): roughly 8 px tall and stretched |
| C15 | Status messages announced | 1 | Toast `role="status" aria-live="polite"` (index.html:690); form errors `role="alert"` (accounts.js:442, connect.js:326) |
| C16 | Current tab exposed to assistive tech | 0 | Only a CSS class `.active` (main.js:15-16); no `aria-current` (index.html:217-232) |
| C17 | Setup step exposed ("Step 1 of 3") | 0 | Dots are `aria-hidden="true"`, no text equivalent (index.html:571) |

### D. Motion and performance: 8 / 12 = 67%

| ID | Check | Score | Evidence |
|---|---|---|---|
| D1 | Hot paths animate only transform/opacity | 0.5 | Swipe-back uses transform (ui.js:83). Pull-to-refresh writes `height` every touchmove (ui.js:132) and transitions `height` (styles.css:486) |
| D2 | No layout reads inside touchmove after writes | 1 | Swipe-back touchmove only writes (ui.js:73-85); one `offsetWidth` read at release (ui.js:94) |
| D3 | Durations within 100-500 ms | 0.5 | Most fit (0.12, 0.25, 0.36, 0.42 s). `valueRefresh` on the balance is 0.55 s (styles.css:147) |
| D4 | Touch feedback ~100 ms | 1 | 0.12 s press scale (styles.css:131-132) |
| D5 | Sheet/modal entry 200-300 ms | 0.5 | sheetUp 0.36 s (styles.css:226), popIn 0.32 s (styles.css:225) |
| D6 | Exits exist and are shorter than entrances | 0 | Screens exit at the same 0.42 s (styles.css:212 vs 216); sheet has no exit at all (ui.js:190) |
| D7 | Ease-out curves for entrances, no overshoot on money | 1 | `cubic-bezier(0.32, 0.72, 0, 1)`, `(0.16, 1, 0.3, 1)` (styles.css:96, 212, 226) |
| D8 | No `transition: all` | 0 | `.card { transition: all 0.25s … }` (styles.css:96) |
| D9 | Expensive effects kept small | 0.5 | `backdrop-filter: blur(20px)` on tab bar (styles.css:104), `blur(8px)` overlays (styles.css:500, index.html:538), `filter: blur(2px)` on the balance (styles.css:138). Not measured on a low-end phone |
| D10 | Animation loops stop when hidden / still | 1 | Globe runs only while visible (main.js:33-37) and stops when nothing moves (globe.js:254-261) |
| D11 | Frame-rate independent timing | 1 | Globe eases by elapsed time, capped at 50 ms (globe.js:232, 243) |
| D12 | Code waits for animation end, not guessed timers | 1 | `whenAnimationEnds` (util.js:21-40; setup.js:129; signin.js:30) |

### E. Money clarity: 11.5 / 12 = 96%

| ID | Check | Score | Evidence |
|---|---|---|---|
| E1 | Tabular figures on every amount | 1 | styles.css:451-453 plus `.amount` on generated amounts (accounts.js:122, 182; rates.js:285) |
| E2 | Exact, locale-correct formatting; real minus; never a fake $0.00 | 1 | util.js:51-100 (`Intl.NumberFormat`, "−", `NO_AMOUNT = '—'`) |
| E3 | Gain/loss never by colour alone | 1 | ↑/↓ + sign (rates.js:324-325; performance.js:107; transactions.js:297, 302; graph.js:54) |
| E4 | Motion never hides or delays a balance change | 0.5 | Manual rate refresh holds new values up to 1.2 s (rates.js:106, 158-161), then fades the balance in from 30% opacity with blur over 0.55 s (rates.js:92; styles.css:138, 147) |
| E5 | No count-up from zero | 1 | No such code: only `requestAnimationFrame` user is the globe |
| E6 | Freshness shown and honest | 1 | "Bank data from…" vs "Checked…" vs "Updated…" (accounts.js:59-83); totals line (rates.js:331-345) |
| E7 | Hide balances covers everything | 1 | Masked at source (util.js:80-100) + CSS mask (styles.css:455-466); chart label hides too (insights.js:183) |
| E8 | No fake value while loading | 1 | "…" placeholder (index.html:63), then saved/fallback rates (main.js:39-42; rates.js:203-210) |
| E9 | Money-affecting actions confirmed; never gesture-only | 1 | connect.js:280; holdings.js:502; dataprivacy.js:6 |
| E10 | Converted amounts marked approximate; native shown | 1 | "≈" (accounts.js:23; transactions.js:265); "Native:" (accounts.js:377) |
| E11 | Calm motion on money screens (no bounce) | 1 | No overshoot curves anywhere on money UI (styles.css:96, 147, 212) |
| E12 | Amounts can be selected and copied | 1 | styles.css:92-94 |

### Totals

| Category | Points | Checks | % |
|---|---|---|---|
| A. Good-UI principles | 12.5 | 17 | 74% |
| B. iOS-likeness | 9.5 | 16 | 59% |
| B, looks only | 7.5 | 8 | 94% |
| B, moves only | 2 | 8 | 25% |
| C. Accessibility | 9.5 | 17 | 56% |
| D. Motion and performance | 8 | 12 | 67% |
| E. Money clarity | 11.5 | 12 | 96% |
| **Overall** | **51** | **74** | **69%** |

Rows: 75 (A 17 + B 17 + C 17 + D 12 + E 12). 1 n/a (B17 haptics). 74 scored. The B "looks/moves" lines are a
split of B's 16 scored checks, not extra checks.

---

## What's good (keep it; don't undo)

- **Money is handled with care.** One formatter for every amount (util.js:90-100): local style, real minus sign,
  each currency's own decimals, a dash instead of a made-up $0.00, and Hide balances at the source.
- **Sign and arrow, not only colour**, for every change (rates.js:324; transactions.js:297).
- **Honest freshness**: "Bank data from 15 Dec" vs "Checked 5m ago" (accounts.js:59-83). Rare, and right.
- **Reduced motion** in CSS is thorough (styles.css:182-192) and the globe stops its loop for it (globe.js:254-261).
- **Dialogs** are done properly: role, name, focus trap, Escape, focus returns, queue (ui.js:161-245).
- **Native feel basics**: no tap flash, no double-tap delay, safe areas, 16 px inputs, always-bouncy scroll area
  (styles.css:72-90, 162-180).
- **Swipe-back** tracks the finger 1:1 with a direction lock (ui.js:66-85); push screens use the iOS parallax
  (styles.css:209-219).
- **Animations end by events**, not guessed timers (util.js:21-40).
- **Contrast** of all text colours passes AA (computed, C4).

---

## Ranked findings

Order: money first, then accessibility, then gesture and motion feel, then polish.

### Money

**F1** · rates.js:106, 158-161, 92 + styles.css:138, 147 · Money rule "never hide or delay a balance change";
Doherty threshold (400 ms) · After tapping the rates refresh button, Isar already has the new rates but waits
until 1.2 s have passed before showing them, then fades the balance in from 30% opacity with a blur for 0.55 s.
Up to ~1.75 s where the number you came to read is old or blurry. · Fix: draw the new numbers as soon as they
arrive; keep only the **spinner** up for the minimum time; make the number change a short opacity-only fade.
```js
// rates.js, in fetchLiveRates(): render first, then hold only the spinner
ratesRefreshing = false;
revalueHoldings(); recordDailySnapshot(); renderPortfolioValue(); renderGraph();
refreshAccountViews(); renderCurrencyMenu(); updateRatesStatus();
if (manual && succeeded) playRefreshAnimations();
if (manual) {
    const wait = MIN_REFRESH_MS - (Date.now() - started);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
}
setRatesRefreshingUI(false);
```
```css
/* styles.css: short, no blur, starts readable */
@keyframes valueRefresh { from { opacity: 0.6; } to { opacity: 1; } }
.value-refresh { animation: valueRefresh 0.2s ease-out; }
```
· Verify: open the currency menu, tap ⟳ on a fast connection. The balance should change at once while the ⟳ keeps
spinning; no blur.

**F2** · accounts.js:452, 474-476; connect.js:323 · Postel's Law; NN/g error messages · Typing "1,234.50" (or
"1.234,50" in Germany) is refused with "Enter an amount of 0 or more.", which isn't the real problem. People copy
balances from bank apps with commas. · Fix: a forgiving parser, `type="text" inputmode="decimal"`.
```js
// util.js: accepts "1,234.50", "1.234,50", "1 234,5", "$1,234"; NaN if it can't tell
function parseMoneyInput(raw) {
    let s = String(raw).replace(/[^\d.,\-−]/g, '').replace('−', '-');
    const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
    const decimalMark = lastComma > lastDot && s.length - lastComma - 1 <= 2 ? ',' : '.';
    s = decimalMark === ',' ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    return s === '' ? NaN : Number(s);
}
```
Then `const balance = parseMoneyInput(raw);` in `saveUpdatedBalance()`. Must be covered by a test before use: a
wrong parse changes saved money. · Verify: enter "1,234.50", "1.234,50", "1234" → all save as 1234.50 / 1234.

### Accessibility

**F3** · accounts.js:296-307, performance.js:202-207, profile.js:111-117 (+ openBank accounts.js:203-210);
no `inert` in the codebase · WCAG 2.4.3 focus order; NN/g consistency · When a screen slides over, keyboard and
VoiceOver focus stays on the row behind it, which is still reachable. A screen-reader user hears nothing new.
· Fix (ui.js, inside `initScreenTransitions`' `update`):
```js
const anyOpen = screens.some(s => s.classList.contains('open'));
frame.classList.toggle('screen-open', anyOpen);
document.querySelectorAll('.phone-frame > .header, .phone-frame > .content, .phone-frame > .nav-bar')
    .forEach(el => { el.inert = anyOpen; });
const top = SCREENS_TOP_FIRST.map(id => document.getElementById(id)).find(s => s.classList.contains('open'));
if (top) top.querySelector('.back-btn').focus({ preventScroll: true });
```
(Lower screens also need `inert` while a higher one is open; focus should go back to the row on close.)
· Verify: keyboard Tab after opening an account lands on "Back"; VoiceOver reads the screen title.

**F4** · styles.css:139 (24 px), 467 (26 px), 494 (38 px); index.html:30 (38 px); connect.js:142, 152 (~28 px);
accounts.js:324 (~28 px) · Apple HIG 44 × 44 pt; Fitts's Law · The hide-balances eye and refresh are 26 px and
6 px apart: easy to hit the wrong one. · Fix: grow the invisible area, not the icon.
```css
.eye-btn, .rates-btn, .back-btn { position: relative; }
.eye-btn::after, .rates-btn::after, .back-btn::after {
    content: ''; position: absolute; inset: 50% auto auto 50%; width: 44px; height: 44px; transform: translate(-50%, -50%); }
```
(Eye and refresh sit 6 px apart, so give them `gap: 12px` too, or the 44 px areas overlap.) · Verify: in
DevTools, hover the `::after` box; on a phone, tap the eye's edge repeatedly without hitting refresh.

**F5** · styles.css:188 vs 474; main.js:9 · Reduced motion must still show progress; JS must respect it · With
Reduce Motion on, the refresh icon doesn't spin and nothing else changes, so it looks like the tap did nothing.
Re-tapping the Home tab still smooth-scrolls. · Fix:
```css
@media (prefers-reduced-motion: reduce) { #refresh-btn.spinning { opacity: 0.4; } }   /* still state, clearly busy */
```
```js
content.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
```
· Verify: macOS/iOS Reduce Motion on, tap refresh: button dims until done; tap Home twice: jumps to top.

**F6** · index.html:217-232 + main.js:15-16; index.html:571 · WCAG 4.1.2 name/role/value · VoiceOver can't tell
which tab is open or which setup step you're on. · Fix: `b.removeAttribute('aria-current')` for all, then
`btnElement.setAttribute('aria-current', 'page')`; add `<p class="visually-hidden" id="setup-step-text">Step 1 of 3</p>`
updated in `showSetupStep`. · Verify: VoiceOver on the tab bar reads "Home, current page".

**F7** · styles.css:514, 253; accounts.js:453; styles.css:502 · WCAG 1.4.11 non-text contrast (3:1) · Input edges
are 1.25:1; in the sheet the box has the same fill as the sheet, so the field is hard to find in bright light.
· Fix: a stronger border token for inputs only: `--c-line-strong: #6B6B74;` (3.54:1 on #121216, 3.77:1 on bg) and
`.form-input, .auth-input { border-color: var(--c-line-strong); }`. · Verify: open Update balance outdoors / at
low screen brightness; the field edge is clear.

**F8** · insights.js:186-188; index.html:30, 79; bankconnect.js:172 · WCAG 4.1.2 · Leak chart bars are buttons
inside `role="img"`, which hides them from screen readers. Avatar is announced as initials, not "Account &
settings". · Fix: drop `role="img"` from `.leak-chart` and use `role="group" aria-label="…"`; add
`aria-label="Account and settings"` to `#user-avatar`, `aria-label="Refresh rates"` to `#rates-refresh-btn`,
`aria-label="Search banks"` to `#bank-filter`. · Verify: VoiceOver swipes through each bar on the Leak Finder page.

**F9** · graph.js:96; index.html:103, 380 · Readability; text ≥ 12 px rule in styles.css:2-4 · "Added" labels are
`font-size="9"` inside an SVG squashed by `preserveAspectRatio="none"`: about 8 px tall and stretched sideways.
· Fix: draw marker labels as HTML positioned over the graph (like `#perf-tooltip`), at `var(--text-xs)`. · Verify:
Home graph with an "added" marker: label same size as the date labels and not stretched.

### Gesture and motion feel

**F10** · ui.js:106, 131-133, 145; styles.css:485-486 · Rubber band (reverse-engineered 0.55 curve, WWDC18 "softly
indicates boundaries"); transform not height · Pull-to-refresh moves half your finger's distance then stops dead at
96 px, and changes `height`, which re-lays out the page every frame. · Fix:
```js
// iOS-style rubber band (reverse-engineered UIScrollView curve, not documented by Apple). x, d in CSS px.
function rubberBand(x, d, c = 0.55) { return x <= 0 ? 0 : (1 - 1 / (x * c / d + 1)) * d; }
// touchmove:
pull = rubberBand(dy, content.clientHeight);     // read clientHeight once in touchstart, not here
```
Keep the 64 px trigger. Later: move the indicator with `transform: translateY()` instead of `height`.
· Verify: on a phone, pull slowly: it keeps moving but gets heavier, no wall at any distance.

**F11** · ui.js:87-95; styles.css:212-216 · WWDC18 "use the touch's history for release speed"; WWDC23 springs keep
velocity · A quick flick that slows at the end can still count as "fast" (average), and a slow drag-then-flick can
fail. After release the screen always leaves at the same fixed pace, not your finger's. · Fix step 1 (small):
```js
// keep the last few moves; speed over the last ~100 ms, in px per ms
samples.push({ x: dx, t: performance.now() });
while (samples.length > 2 && samples[samples.length - 1].t - samples[0].t > 100) samples.shift();
const first = samples[0], last = samples[samples.length - 1];
const speed = (last.x - first.x) / Math.max(1, last.t - first.t);
const projected = dx + speed * 0.998 / (1 - 0.998);   // WWDC18-style projection, speed in px/ms [Unverified reconstruction]
if (projected > screen.offsetWidth / 2) SCREEN_CLOSERS[id]();
```
Step 2 (later): settle with the hand-written `springStep()` from the knowledge base, seeded with `speed`, and
skip it when `prefersReducedMotion()`. · Verify: flick fast from the edge: the screen leaves at your speed;
drag slowly then flick: it closes; drag halfway and stop: it returns.

**F12** · ui.js:83; styles.css:219 · One-to-one tracking of everything that moves · During swipe-back the app
behind stays still at −25%, then jumps into motion on release. · Fix: in touchmove,
`const p = dx / screen.offsetWidth;` (read width once in touchstart) and set the three `.phone-frame >` children to
`translateX(${-25 * (1 - p)}%)` and `opacity: ${0.5 + 0.5 * p}` with transitions off; clear on release.
· Verify: swipe back slowly: the Home screen slides in from the left with your finger.

**F13** · styles.css:506; ui.js:183, 190 · Jakob's Law; NN/g user control · The sheet shows a grab handle but
can't be dragged, can't be closed by tapping the dark area, and vanishes with no exit animation. · Fix step 1:
tap outside closes non-alert sheets; animated exit.
```js
// ui.js, once in initDismissMenus(): tap the dark area to close (not for confirmations)
document.getElementById('secure-modal').addEventListener('click', e => {
    if (e.target.id === 'secure-modal' && !pendingConfirm) closeModalAndReset();
});
```
Exit: add a `.closing` class with `sheetDown` (0.25 s, shorter than 0.36 s entry), and hide in
`whenAnimationEnds()`. Step 2: drag-to-dismiss with `rubberBand()` upwards and release speed. · Verify: open
Update balance, tap above the sheet: it slides down. A confirmation does not close on an outside tap.

**F14** · globe.js:304-325 · WWDC18 "reward momentum" · Flicking the globe stops it dead the moment you lift your
finger. · Fix: record the last move speed in `pointermove`; on `pointerup` keep `globeFlick = speed` and decay it in
`globeLoop` (`globeFlick *= Math.exp(-elapsed / 325)`), skipped when `prefersReducedMotion()`. · Verify: flick the
globe: it coasts and slows to a stop.

### Polish

**F15** · styles.css:129 · Jakob's Law (iOS tab switches are instant) · Each tab slides up 8 px. Harmless but
not iOS. · Fix: `animation: none` on `.tab-panel`, or opacity-only 0.15 s. · Verify: switching tabs feels instant.

**F16** · styles.css:212, 216 · NN/g: exits shorter than entrances · Closing a screen takes as long as opening it.
· Fix: closed state `transition: transform 0.3s cubic-bezier(0.32, 0.72, 0, 1), visibility 0s linear 0.3s;` keep
0.42 s on `.open`. · Verify: back feels snappier than open.

**F17** · styles.css:96 · Animate only what you mean · `.card { transition: all … }` can animate layout changes.
· Fix: `transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);` · Verify: no visual change on tap.

**F18** · index.html:538-549 vs ui.js:210-222; 202 hex colours + 109 `style="` in js/, 125 in index.html · NN/g
consistency · Sign-out is a centred pop-up while every other question is a bottom sheet; colours typed by hand
drift from the tokens. · Fix: use `showConfirmDialog('Sign out of Isar?', …, 'Sign out', confirmSignOut)`; move
repeated inline styles into classes using `var(--c-…)`, one screen at a time. · Verify: all confirmations look the same.

**F19** · styles.css:234; setup.js:42-48 · Jakob's Law (back slides from the left) · Going back a setup step slides
in from the right, like going forward. · Fix: add a `.back` class to the view when `n` is lower than the current
step, with `slideInLeft`. · Verify: Back in setup slides the other way.

---

## Things I could not check (need a real device)

1. On an iPhone, install Isar to the Home Screen, open Home, and pull down slowly. Check whether iOS's own
   bounce and Isar's indicator both move (double movement). The knowledge base marks `overscroll-behavior`
   support on iOS as unverified.
2. In Safari (not installed), swipe from the left edge on an account screen. Check whether Safari's own
   back-navigation fires instead of Isar's swipe-back.
3. On a low-end Android phone, scroll Home with the tab bar's `backdrop-filter` and tap refresh rates. Check for
   dropped frames (Chrome DevTools > Performance, 4× CPU slowdown, as a rough stand-in).
4. Turn on iOS Settings > Accessibility > Display & Text Size > Larger Text. Check whether Isar's text grows.
   `rem` follows the browser setting, but iOS Dynamic Type needs `font: -apple-system-body` to reach web pages
   [Unverified].
5. With VoiceOver on, walk through Home, an account screen and the Leak Finder. Confirm findings F3, F6 and F8.
6. Measure the Leak Finder bar widths with the longest period (C10).

## Mobile app notes (Expo vs Capacitor)

- **Capacitor**: same web code in a WebView, so every finding and fix above applies unchanged.
- **Expo / React Native**: F10-F14 go away with native parts (`ScrollView` bounce, native stack swipe-back,
  `@gorhom/bottom-sheet`-style sheets, Reanimated `withSpring({ velocity })`); F1-F9 and the money rules still apply
  and must be rebuilt in components (`accessibilityState={{ selected }}` for F6, `hitSlop` for F4).
