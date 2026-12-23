# Design

## Concept: a crowd becomes an answer

Pollsy turns a room full of people into one clear picture, so the interface is built from people. The crowd engine (`frontend/src/lib/crowd.ts`) moves sprites on a single 2D canvas between *formations*: columns, rows, a podium, sampled words.

| Where | What the crowd does |
|---|---|
| Home page | Acts out the poll you are typing (labelled as a pretend crowd) |
| Home page carousel | Each card on the 3D ring has its own crowd, which regroups when the card comes to the front |
| Waiting screen, presenter lobby | One person per person really in the room; yours has a marker |
| Sign-in, 404 | Decoration |

It pauses off screen and in hidden tabs, caps pixel ratio at 2, allocates nothing per frame, and with reduced motion draws the finished formation once.

## The living background

`frontend/src/lib/world.ts` is a small WebGL2 renderer (no library): a satin liquid lit from its own slope, and inflated 3D objects with simple physics. The cursor leaves ripples; objects can be grabbed, thrown and bumped into each other, and they steer away from text. Dark sections marked `data-night` switch the liquid to a night palette at their exact edge.

Public pages get everything, work screens get the liquid only, embeds get nothing. It renders the liquid at low resolution, lowers quality when frames run long, and hands over to a drifting CSS gradient on machines that still can't keep up or have no WebGL. Reduced motion shows one still frame.

## Foundations

- **Colour:** cool daylight `#eef1f7`, white surfaces, ink `#0e1220`. Lime `#d4ff3a` means *live* or *go*. Greys are tinted blue. Answers use a reserved set of distinct hues.
- **Type:** Funnel Display for headings and numbers, Instrument Sans for text. Syne is kept for the logo and the liquid intro. Headings 1.04–1.25 line height, body 1.4–1.5.
- **Depth:** two three-layer shadows, tokens `--shadow-1` and `--shadow-2`. Cards are solid, so text never sits on glass.
- **Controls:** label is about half the control's height, side padding twice the top, 44 px touch targets.
- **Words:** sentence case; buttons say what they do; every empty state has a next step.

## Motion

Work screens stay still. Motion is saved for things that happened: a vote landing, a rank changing, a reaction, a question closing.

## Accessibility

Visible focus, labelled fields, text at 4.5:1 or better, live regions for toasts and connection state, right answers marked with an icon as well as colour, and full keyboard use. The canvas is hidden from assistive technology because it repeats what the text says.

## Third-party UI

[Border Beam](https://libraries.dev) and [Thinking Orbs](https://libraries.dev) (both MIT) show that AI is working.
