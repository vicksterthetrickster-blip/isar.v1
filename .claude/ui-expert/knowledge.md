# UI Expert: knowledge base

What the UI Expert learned before judging Isar's look and feel. Written 25 Dec 2026.
Main source: the TikTok "Why does iOS feel so nice to use" by @justinbuilds.mov (73 s, 25 Oct 2026).
Everything it pointed to was then researched (Apple, Nielsen Norman Group, Laws of UX, web docs).

Labels used below:
- **[Official]**: from Apple, Google, W3C/MDN/Chrome or NN/g documentation.
- **[Reverse-engineered]**: worked out by people outside Apple from Apple's binaries or behaviour. Not
  confirmed by Apple. Say so whenever you quote it.
- **[Video claim]**: said in the TikTok and not independently confirmed.
- **[Unverified]**: from memory or a secondary source; check before relying on it.

Layout of every section: principle, then how to check it in Isar, then how to build it on the web,
then notes for the future mobile app.

---

## 1. The video (summary)

The creator says he downloaded iOS 27.0 (24A446) with `ipsw download ipsw --device iPhone17,3 --latest --dyld`,
pulled UIKitCore out of `dyld_shared_cache_arm64e`, and decompiled `_UIScrollViewRubberBand` /
`OffsetWithoutDecorationForOffset`. **[Video claim]**: we can't confirm he did this himself. The formula
he shows matches the one the community reverse-engineered back in 2013 (section 2).

Two tricks, then a closing law:
1. **Rubber-band overscroll** is a hyperbola, not a logarithm (section 2).
2. **Springs, not timers**: animations that keep their speed when interrupted (section 3).
3. **Jakob's Law**: people expect your app to work like the apps they already use (section 5).

---

## 2. Rubber-band overscroll

### Principle
When you drag past the edge of a scrolling list, the content follows your finger less and less.

```
offset = (1 − 1 / (c·x/d + 1)) · d        same thing:  offset = (c·x·d) / (d + c·x)
x = how far the finger has pulled past the edge (pt / CSS px)
d = size of the view along the drag (height for vertical; the video shows d = 844 pt)
c = 0.55  (UIScrollView's coefficient)
```

- **[Reverse-engineered]** First published by Grant Paul (@chpwn) on Twitter around Jan 2013, written up by
  the "squareb" blog on 6 Jan 2013 and kept in gists. Apple has never documented it. Some write-ups find
  newer iOS differs slightly; treat 0.55 as "very close", not exact.
- Shape: each extra point of pull moves the content less. It approaches `d` but **never reaches it**, so
  the content can never move more than one screen.
- The video shows a rejected curve, `a·ln(1 + b·x)`, struck through: a logarithm has no ceiling.
- Worked example: 42 pt pull, d = 844 → 0.55·42/844 = 0.02737 → offset ≈ **22.49 pt**. (The video
  rounds down to 22.4.) At small pulls the content moves about c = 55% of the finger.
- Why it matters (Apple, WWDC18 "Designing Fluid Interfaces", **[Official]**): rubber banding "softly
  indicates boundaries". Without it "you actually wouldn't know the difference between a frozen phone,
  and phone that's just at the top of the edge of the screen". On release, content springs back inside.

### How to check in Isar
- Pull-to-refresh on Home: `initPullToRefresh()` in `isar.v1/js/ui.js`. As of 25 Dec 2026 it uses
  `pull = Math.min(PULL_MAX_PX, dy * 0.5)`: a **straight line with a hard stop** at 96 px. The finger keeps
  moving but the indicator stops dead. That is the "frozen" feeling Apple warns about. Candidate finding.
- It also animates the indicator's `height` (in `styles.css`, `.pull-indicator`), which makes the browser
  re-lay out the page every frame. `transform` is cheaper (section 4).
- Swipe-back: `initSwipeBack()` in `ui.js`. Drag beyond the allowed side (left of the start) is clamped to 0.
- Whole page bounce is off on purpose (`html, body { overscroll-behavior: none; }` in `styles.css`); the
  inner scroll area `.content` uses `overscroll-behavior: contain`. iOS Safari's own bounce gives the
  rubber band for free inside scroll areas; don't rebuild that by hand.
- Feel test: pull slowly on a real phone. Content should feel heavier the further you pull, with no
  sudden stop, and settle back smoothly when you let go.

### How to build it on the web
```js
// iOS-style rubber band (reverse-engineered UIScrollView curve). x and d in CSS px.
function rubberBand(x, d, c = 0.55) {
    if (x <= 0) return 0;
    return (1 - 1 / (x * c / d + 1)) * d;
}
// In a touchmove handler: el.style.transform = `translateY(${rubberBand(dy, viewHeight)}px)`;
```
- Use `transform`, not `height`/`top`, so only the compositor works.
- Keep the trigger distance in finger terms (e.g. trigger when `rubberBand(dy) >= 64`).
- `overscroll-behavior`: `contain` stops scroll chaining to the page (and Chrome's pull-to-refresh);
  `none` also kills the bounce. **[Unverified]** Safari support: caniuse says iOS Safari 16+; the Web
  Platform features explorer lists Safari as not shipped (WebKit bug 243452). Test on a real iPhone,
  both in Safari and as an installed home-screen app; behaviour can differ.

### Future mobile app
- React Native / Expo: `ScrollView` on iOS already bounces natively (`bounces`, `alwaysBounceVertical`).
  For custom sheets, run the same `rubberBand()` in a Reanimated worklet on the UI thread.
- Capacitor: it's the same web code inside a WebView, so the web notes apply.

---

## 3. Springs, not timers

### Principle
- **Timer (duration + easing curve)** animations have a fixed path and length. If the user interrupts
  (taps again, grabs it mid-flight), the old animation is thrown away and a new one starts **from zero
  speed**. You feel a jolt.
- **Spring** animations follow a damped harmonic oscillator: `m·x″ = −k·x − b·x′` (mass m, stiffness k,
  damping b). Interrupt one and the new spring starts **with the current velocity**. The video's demo
  shows "velocity 4.19 → 4.19". **[Official]** WWDC23 "Animate with springs": when a spring is retargeted,
  it uses its current velocity as the start velocity, so interruptions stay smooth.
- WWDC18 **[Official]**: allow "constant redirection and interruption"; "one-to-one tracking is extremely
  important" (content stays under the finger, at the point where it was grabbed, never snapped to its
  centre); a gesture starts after about **10 pt** of movement (hysteresis); use the touch's history for
  release speed, not the last sample; "reward momentum" with a little overshoot only when the gesture had
  momentum (Music: tap to open = 100% damping, swipe to dismiss = 80% damping).
- Momentum projection (WWDC18 sample code, **[Unverified]** reconstruction): where would content coast?
  `projected = position + (velocity/1000) · rate / (1 − rate)`, with `rate = 0.998` (UIScrollView
  `.normal`) or `0.99` (`.fast`); velocity in pt/s. Snap to the target nearest the projected point,
  not the release point.

### Spring maths (two ways to describe one spring)
Apple's model **[Official]**: **duration** (perceptual pace, "response") + **bounce** (−1…1). Mass = 1.
```
damping ratio  ζ = 1 − bounce                 (bounce ≥ 0)
               ζ = 1 / (1 + bounce)           (bounce < 0, overdamped)   [community derivation]
stiffness      k = (2π / duration)² · m
damping        b = 4π · ζ · m / duration
and back:      ζ = b / (2·√(k·m))
```
Checked against Apple's own `Spring` docs: `Spring(duration: 0.5, bounce: 0.3)` → mass 1.0, stiffness
157.9, damping 17.6, and `Spring(mass: 1, stiffness: 100, damping: 10)` → duration 0.63, bounce 0.5.
Both match the formulas above. Note: the equation for damping shown on the WWDC23 slide was challenged on
Apple's forums (thread 739811); the formulas above are the ones that reproduce Apple's doc numbers.

SwiftUI presets **[Official]**, all with default duration 0.5 s:
| Preset | Base bounce | ζ |
|---|---|---|
| `.smooth` | 0 | 1.0 (no overshoot) |
| `.snappy` | 0.15 | 0.85 |
| `.bouncy` | 0.3 | 0.70 |

WWDC23 advice **[Official]**: if unsure, use bounce 0. About 0.15 feels "barely bouncy", 0.3 noticeably
bouncy; be cautious above about 0.4. WWDC18: start tuning at 100% damping.

### How long things should take (NN/g "Executing UX Animations", **[Official]**)
- Most animations 100–500 ms; pick the shortest that isn't jarring. Too long is the common mistake.
- Simple feedback (toggle, checkbox) ≈ 100 ms. A modal or sheet entering ≈ 200–300 ms.
  400 ms+ only for big moves across large screens.
- Entering slightly longer than leaving (e.g. 300 ms in, 200–250 ms out). Ease-out for entrances.
- The more often an animation is seen, the shorter and subtler it should be.

### How to check in Isar
- All motion is CSS transitions/keyframes in `isar.v1/css/styles.css` with `cubic-bezier(...)` curves
  (timers). That's fine for things nobody can grab mid-flight (fades, toasts, status swaps).
- It matters where a finger can interrupt or hand off speed:
  - Slide-over screens (`.profile-screen`, `.bank-screen`, `.account-screen`, `.perf-screen`, `.info-screen`):
    0.42 s `cubic-bezier(0.32, 0.72, 0, 1)`. Swipe-back (`initSwipeBack()` in `ui.js`) releases into this
    fixed CSS transition, so the finger's speed is lost. As of 25 Dec 2026 its "flick" test uses the
    **average** speed over the whole drag (`dx / (Date.now() - startTime)`), not the speed at release.
  - Bottom sheet (`#modal-content-box`, `sheetUp`) and pull-to-refresh release.
- Feel test: start a swipe-back, flick fast, and see whether the screen leaves at the finger's speed or
  at a fixed pace. Open a screen and tap back mid-slide: does it reverse smoothly or jump?

### How to build it on the web
- Isar has **no build step and no runtime dependencies** (rule from the Fintech Engineer brief). Prefer a
  small hand-written spring over adding a library. Minimal semi-implicit Euler step, run each frame:
```js
// One spring step. Keeps velocity, so a new target mid-flight never jolts.
function springStep(s, target, dt, duration = 0.5, bounce = 0) {
    const zeta = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
    const k = (2 * Math.PI / duration) ** 2;       // mass 1
    const b = 4 * Math.PI * zeta / duration;
    const a = -k * (s.x - target) - b * s.v;
    s.v += a * dt;
    s.x += s.v * dt;
    return Math.abs(s.v) < 0.01 && Math.abs(s.x - target) < 0.01;   // at rest
}
// Drive with requestAnimationFrame; dt = (now - last) / 1000, cap at 1/30 to survive dropped frames.
// On release, seed s.v with the finger's release velocity (px/s), taken from the last ~50–100 ms of moves.
```
- **CSS `linear()` easing** can approximate a spring curve (many stops, generated by a tool). Supported in
  Chrome/Edge 113, Firefox 112, Safari 17.2. Limits **[Official, Chrome docs]**: it still needs a fixed
  duration and does **not** carry velocity when interrupted. Use it for non-interactive motion only. Give a
  `cubic-bezier()` fallback first, then the `linear()` declaration; overshoot on `opacity` can flicker.
- **Web Animations API** (`el.animate(...)`) is a timer too; good for scripted one-shots, no velocity.
- Libraries (only if a dependency is ever accepted): Motion (ex-Framer Motion): a spring set by
  `visualDuration` + `bounce` takes on the velocity of what it interrupts; one set by `duration` starts
  from rest. react-spring is physics-based (React only).
- Animate only `transform` and `opacity` (they run off the main thread). Frame budget: 16.7 ms at 60 Hz,
  8.3 ms at 120 Hz (ProMotion iPhones). Don't read layout (`offsetWidth`, `getBoundingClientRect`) inside
  a `touchmove` loop after writing styles.
- Gestures: Pointer Events (`pointerdown/move/up`, `setPointerCapture`) cover mouse and touch.
  `touch-action` tells the browser which drags it owns (Isar uses `manipulation` app-wide, `none` on the
  graph and globe). Listeners are `{ passive: true }` unless they must call `preventDefault()` (then
  `{ passive: false }` and keep the handler tiny).
- Respond to the touch in the **same frame**. WWDC18: people are "really, really sensitive to latency";
  waiting for a double-tap delays single taps (Isar already avoids this with `touch-action: manipulation`).

### Reduced motion (accessibility always wins)
- `prefers-reduced-motion: reduce` must win over any spring. Isar already has a CSS block for it in
  `styles.css` and `prefersReducedMotion()` in `util.js`. Every JS spring must check it and jump straight
  to the end state (or cross-fade). Rubber banding that follows the finger 1:1 can stay; automatic
  bounces, overshoot and parallax go.
- Apple HIG **[Official, wording not re-checked]**: with Reduce Motion on, avoid large-scale, zooming
  or parallax motion; prefer fades.

### Future mobile app
- Expo / React Native: Reanimated `withSpring` (runs on the UI thread). Reanimated 4.x supports
  `{ duration, dampingRatio }` as well as `{ mass, stiffness, damping }`. Its `duration` is perceptual,
  in **milliseconds**, and **[Unverified]** the real run time is about 1.5× that. Defaults differ between
  versions: check the installed version. `reduceMotion: ReduceMotion.System` respects the OS setting.
  Gestures: react-native-gesture-handler, passing `velocityY` into `withSpring({ velocity })`.
- Capacitor: same web code as now, inside a WebView; all web notes apply. Native haptics via a plugin.

---

## 4. Performance feel
- Doherty threshold **[Laws of UX]**: keep system responses under **400 ms** so neither side waits.
  Above that, show progress (Isar's spinners and "Checked 5m ago" freshness do this).
- Show something immediately on touch (pressed state ~100 ms), even if the data takes longer.
- Prefer `transform`/`opacity`; avoid animating `height`, `width`, `top`, `filter: blur()` on big areas
  (Isar's `valueRefresh` keyframe uses `blur(2px)`: fine on a small number, check on low-end phones).

---

## 5. Laws of UX that apply to Isar
Source: lawsofux.com (Jon Yablonski) and NN/g. Only the useful ones.

| Law | One line | Isar check |
|---|---|---|
| **Jakob's Law** (Nielsen, 2000) | "Users spend most of their time on other sites", so they expect yours to work like the ones they know | Isar copies iOS: swipe-back, bottom sheets, pull-to-refresh, tab bar. Any custom gesture must behave like iOS's, or users feel it's "off". Innovate only when it's worth the learning |
| **Fitts's Law** | Time to hit a target depends on its distance and size | Small icon buttons (e.g. 24 px `.rates-btn`) need a bigger invisible hit area; primary actions within thumb reach (bottom half) |
| **Hick's Law** | Decision time grows with the number of choices | Add tab, account types, settings lists: group and order by likelihood |
| **Doherty Threshold** | Under 400 ms keeps people productive | Bank reads take longer: show progress and the last known numbers |
| **Goal-Gradient** | Effort rises as the goal gets closer | Setup progress dots (`.setup-progress`); show how close the user is |
| **Peak-End Rule** | People judge by the best/worst moment and the end | The moment a bank connects and the first net worth appears is the peak: make it feel good. Errors at the end of a flow hurt most |
| **Aesthetic-Usability** | Good-looking design is seen as easier to use | Polish raises trust, which matters for a money app. It also hides usability problems in testing |
| **Miller's Law** | About 7 ± 2 items in working memory | Chunk long lists (accounts by group, transactions by day) |
| **Tesler's Law** | Some complexity can't be removed, only moved | Currency conversion and bank consent are complex: Isar should carry it, not the user |
| **Von Restorff** | The item that stands out is remembered | Reserve accent/danger colours for what matters (stale data warning, negative balance) |
| **Serial Position** | First and last items are best remembered | Put net worth first; put the key action last in sheets |
| **Postel's Law** | Accept liberally, send conservatively | Money inputs: accept "1,234.5", "1.234,5", spaces; store one clean format |

---

## 6. Touch targets and platform rules
- Apple HIG **[Official]**: hit targets at least **44 × 44 pt**.
- Material / Android **[Official]**: at least **48 × 48 dp**, about 8 dp apart (≈ 9 mm). A 24 dp icon can
  still get a 48 dp target through padding.
- WCAG 2.2: 2.5.8 (AA) minimum **24 × 24 CSS px**; 2.5.5 (AAA) 44 × 44.
- On the web: grow the hit area with padding or a `::after` overlay; don't scale the icon.
- Text inputs at least 16 px on iPhone, or Safari zooms in (Isar already does this).

---

## 7. Money-app (fintech) specifics
- **Numbers first.** The balance is the content. Motion must never hide or delay a balance change.
  If a number animates, it must land on the exact value, and the final value must be readable instantly
  with reduced motion. Never count-up from 0 on every visit (it hides real changes and slows reading).
- **Tabular figures.** `font-variant-numeric: tabular-nums` so digits line up and don't wobble as they
  change. Isar sets this on its amount classes in `styles.css`: new amount styles must be added there.
- **Signs and colour.** Never colour alone for gain/loss (colour-blind users): keep the sign (+/−) or an
  arrow. Use `Intl.NumberFormat` (Isar's `formatCurrency()` in `util.js`) for local style.
- **Freshness and trust.** Always say how old the data is ("Bank data from 15 Dec") and show stale data
  clearly. Don't show "Updated just now" unless it's true.
- **Hide balances** must cover anything new you add (Isar writes •••• at the source, `formatCurrency`).
- **No surprise motion on money actions.** Destructive or money-moving actions get a clear confirm
  (bottom sheet), never a gesture alone that can fire by accident.
- **Calm over playful.** Use `.smooth`-style (bounce 0) springs for screens with money; keep bounce for
  small, gesture-driven things with momentum.

---

## 8. Review checklist (quick)
1. Does every drag follow the finger 1:1 from where it was grabbed, start after ~10 px, and release with
   the finger's speed?
2. Can every animation a finger can interrupt be interrupted without a jump?
3. Do edges use a rubber band (no hard stops), and does content spring back on release?
4. Durations within 100–500 ms; feedback ~100 ms; sheets 200–300 ms; exits shorter than entrances?
5. Only `transform`/`opacity` animated in hot paths; no layout reads in `touchmove`?
6. `prefers-reduced-motion` respected by CSS **and** JS?
7. Hit targets ≥ 44 × 44 px; key actions within thumb reach?
8. Amounts: tabular, exact, never hidden by motion, covered by Hide balances, freshness shown?
9. Does it behave like iOS where it looks like iOS (Jakob's Law)?

---

## Sources
- TikTok, @justinbuilds.mov, "Why does iOS feel so nice to use" (25 Oct 2026): https://vt.tiktok.com/ZStJ3eVcW/
- Rubber band formula gist (copy of squareb blog post, 6 Jan 2013, crediting Grant Paul): https://gist.github.com/originell/6961057
- Grant Paul's tweet: https://twitter.com/chpwn/status/285540192096497664
- Holko, "UIScrollView's Inertia, Bouncing and Rubber-Banding with UIKit Dynamics": https://www.holko.pl/2014/07/06/inertia-bouncing-rubber-banding-uikit-dynamics/
- "How UIScrollView works": https://medium.com/@esskeetit/how-uiscrollview-works-e418adc47060
- Apple WWDC18 "Designing Fluid Interfaces": https://developer.apple.com/videos/play/wwdc2018/803/
- Apple WWDC23 "Animate with springs": https://developer.apple.com/videos/play/wwdc2023/10158/
- WWDC Notes, Animate with springs: https://wwdcnotes.com/documentation/wwdc23-10158-animate-with-springs/
- Apple forum, "Spring conversion equations are wrong": https://developer.apple.com/forums/thread/739811
- SwiftUI `Spring`: https://developer.apple.com/documentation/swiftui/spring
- SwiftUI `snappy(duration:extraBounce:)`: https://developer.apple.com/documentation/swiftui/animation/snappy(duration:extrabounce:)
- SwiftUI `bouncy(duration:extraBounce:)`: https://developer.apple.com/documentation/swiftui/animation/bouncy(duration:extrabounce:)
- Apple HIG (motion, gestures, accessibility): https://developer.apple.com/design/human-interface-guidelines/
- NN/g, Jakob's Law: https://www.nngroup.com/videos/jakobs-law-internet-ux/
- Jakob Nielsen, "Jakob's Law of the Internet User Experience": https://jakobnielsenphd.substack.com/p/jakobs-law
- NN/g, "Executing UX Animations: Duration and Motion Characteristics": https://www.nngroup.com/articles/animation-duration/
- Laws of UX: https://lawsofux.com/
- Chrome, CSS `linear()` easing: https://developer.chrome.com/docs/css-ui/css-linear-easing-function
- Chrome, physics-based easing: https://developer.chrome.com/docs/modern-web-guidance/guides/ui-behaviors/physics-based-easing
- Josh Comeau, linear() timing function: https://www.joshwcomeau.com/animation/linear-timing-function/
- Motion spring docs: https://motion.dev/docs/spring
- caniuse, overscroll-behavior: https://caniuse.com/css-overscroll-behavior
- Web Platform features explorer, overscroll-behavior: https://web-platform-dx.github.io/web-features-explorer/features/overscroll-behavior/
- web.dev, accessible tap targets: https://web.dev/articles/accessible-tap-targets
- Android, touch target size: https://support.google.com/accessibility/android/answer/7101858
- Reanimated spring configs (source): https://app.unpkg.com/react-native-reanimated@4.8.1/files/src/animation/spring/springConfigs.ts
