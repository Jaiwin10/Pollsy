# Design system & creative direction

## Concept: liquid consensus

A room's opinion behaves like ink in water: it starts scattered, it moves when people move, and it settles into a shape — the room's answer. Every visual decision serves that idea:

- **The opening** is a membrane of cream paper carrying the welcome line. A WebGL fluid simulation turns the pointer into a current that dissolves the membrane and reveals the real product underneath. Holding down pours the room in.
- **Results are vessels.** Each answer fills with liquid; each vote falls in as a droplet; waves keep moving while a poll is live. The leader glows; at close, the winner gets a stamped **ROOM’S PICK** sticker and the presenter screen bursts into droplets.
- **The pulse** of a room (answers, joins, questions, reactions) is a flowing line rather than a stack of KPI cards.

- **The living background.** Every screen sits on a light, cool backdrop that never stops moving: soft colour fields (lavender, sky, mint, peach, a hint of lime) flow slowly, two deep indigo/plum currents drift along the edges for a light–dark mix, faint contour lines slide sideways, and minimal figures (rings, dots, squiggles, plus signs, pills, triangles) float and turn. Reading-heavy screens (phones, presenter, host tools) get a quieter version with fewer, fainter figures.
- **Boxes that breathe.** Cards carry a slowly rotating gradient border with a faint colour wash, feature boxes get a periodic light sheen and morphing shapes, live chips shimmer, and the demo's answer dots pulse.

Effects that support the concept were kept; everything else was cut. Used: fluid reveal (signature), liquid vessels, a 3D cylinder carousel for activity types, clip-path reveals, a cursor-following light, a grain overlay and a marquee. Each one has a reduced-motion fallback.

## Colour

| Token | Hex | Role |
|---|---|---|
| `--bg` | `#ECEFF8` | Cool light base under the moving background |
| `--ink-2` / `--card-bg` | white at 64–90 % + blur | Frosted-glass surfaces |
| `--ink` | `#0D0C14` | Text, and the deliberate **dark panels** (live demo, “every vote counted” section, phone preview, product mock-ups, toasts, spotlight card, intro membrane) |
| `--paper` | `#F3EDE0` | Text on dark panels |
| `--lime` | `#D4FF3A` | **The only “live” signal** — used as a fill or highlighter (never thin text on light): live status, primary actions, the winner |
| `--coral` | `#FF5C39` | Secondary action, destructive confirmation, the slash in the wordmark |
| `--lavender`, `--sky`, `--butter`, `--pink`, `--mint`, `--cobalt` | | **Data palette** — reserved for answers so results never look like buttons |

States use shape and text as well as colour (status chips say “Live / Paused / Closed”; the paused chip is butter, closed is neutral), so colour is never the only signal.

## Type

- **Syne Variable (800)** — display: the wordmark, questions, big numbers. Tight tracking (−0.04em), huge sizes (presenter questions up to 112 px, hero wordmark ~14 vw).
- **Instrument Sans Variable** — interface and reading text.
- **JetBrains Mono Variable** — room codes, counts, eyebrows; codes are split `7KQ 4ZP` for reading aloud.

All fonts are self-hosted (`@fontsource`), so the CSP can forbid third-party origins and the projector works offline-ish once loaded.

Scale per experience: participant questions are 30–52 px for one-handed reading; presenter questions 40–112 px for the back row; host screens stay denser.

## Components

Buttons (`btn` + `lime / coral / paper / ink / ghost / danger`, sizes sm/lg/icon) with a liquid fill that grows from the pointer's entry point; inputs and textareas with lime focus rings; switches; segmented controls; chips; cards; modals with focus trap and Escape; toasts; skeletons; empty states with illustrations; QR; countdown ring that turns coral in the last five seconds; connection badge (Live sync / Reconnecting / Catching up / Offline).

## Performance of the background

The colour fields and contour lines are drawn into **one canvas at about a third of the screen's resolution** (they're soft by design, so the scale is invisible) and redrawn at ~30 fps; figures animate `transform` only; the dot grid and grain are static textures. Measured in headless Chromium **without a GPU**, the landing page, phone join screen and 1080p presenter screen all hold 60 fps (an earlier version with nine overlapping CSS layers ran the presenter at 27 fps). Phones skip the backdrop blur on cards; reduced-motion users get a still background.

## Motion principles

1. **Motion means data changed.** Vessels fill, numbers count, droplets fall, words bloom — only when something real happened.
2. **Springs over curves** for anything the user caused (votes, toggles, reordering); long ease-outs (`cubic-bezier(.16,1,.3,1)`) for reveals.
3. **Debounce to human speed.** The server coalesces updates (~120 ms results, ~600 ms presence), so screens move smoothly rather than flicker.
4. **Never block.** Intros are skippable, transitions are short, nothing waits for an animation to finish before accepting input.
5. **Respect `prefers-reduced-motion`:** the intro becomes static, smooth scroll and carousel drift are disabled, CSS animations collapse to an instant change.

## Three experiences, one world

| | Participant | Host | Presenter |
|---|---|---|---|
| Feeling | speed, clarity | control, power | spectacle, legibility |
| Density | one question per screen | three columns (run of show · stage · room) | one huge question |
| Input | one tap per answer, thumb zone dock for reactions/Q&A | keyboard shortcuts, confirmations for irreversible actions | keyboard only (F full screen, Q toggle QR), cursor hides when idle |
| Colour | room accent tints the background | lime for live controls | room accent for the code and counts |

## Accessibility

Keyboard paths everywhere (skip links, focus-visible rings, arrow-button alternatives to drag-to-rank and drag-to-reorder), ARIA roles for radio groups, timers, meters and live regions, descriptive labels on result vessels (“Spaces: 3 (75%)”), contrast-safe text on ink and paper, touch targets ≥44 px, no horizontal scroll at 390 px.
