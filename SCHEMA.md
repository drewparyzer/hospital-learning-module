# Module Authoring Schema

Everything is authored in `module.json`. This documents the full engine
surface, including the Storyline-style interactivity layer. All features are
optional — existing modules run unchanged.

## Top level

```jsonc
{
  "title": "…",
  "startSlide": "intro",
  "player":  { "menu": true, "prevNext": true, "menuAll": false, "enabled": true },
  "resume":  "prompt",              // "prompt" | "auto" | "never"
  "variables": { "learnerName": "Colleague", "empathyChoices": 0 },
  "characters": { … },              // unchanged
  "meter": { … },                   // unchanged
  "slides": [ … ]
}
```

- **player** — the chrome bar: title, ☰ menu (slides with a `menuTitle`, or
  all slides when `menuAll`), progress fill (visited/total), ‹ › prev/next.
  Hidden entirely in `?layout` mode or when `enabled: false`.
- **resume** — progress (slide, score, variables, states, quiz) autosaves to
  localStorage on every navigation. `prompt` shows a "pick up where you left
  off?" bar; `auto` restores silently; `never` disables.
- **variables** — named values with initial states. Reference anywhere text
  renders with `%name%` (also `%score%`, `%quizScore%`, `%quizPoints%`).
  Interpolated text updates live when a variable changes.

## Slide types

`title`, `dialogue`, `choice`, `info` (unchanged), plus:

### `question`

```jsonc
{
  "id": "q1", "type": "question", "bg": "…",
  "question": "What's the strongest first move?",
  "mode": "single",                 // or "multiple"
  "options": [ { "label": "…" }, … ],
  "correct": [1],                   // indexes into options
  "points": 10,                     // default 10
  "attempts": 2,                    // default 1
  "submitLabel": "Submit",
  "next": "q2",                     // used when no feedback layer navigates
  "layers": [ …feedback layers named "correct" | "incorrect" | "tryAgain"… ]
}
```

Grading: exact match of chosen vs `correct`. On submit the engine shows the
`correct` / `incorrect` / `tryAgain` layer if authored (else: default shake
for retries, `next` for final outcomes), locks the options, reveals right and
wrong answers, and records points. Fires triggers `correct` / `incorrect`.

### `results`

```jsonc
{
  "id": "results", "type": "results",
  "heading": "Knowledge Check Results",
  "passingScore": 70,
  "text": "Nice work, %learnerName%.",
  "passNext": "…", "failNext": "…", "next": "…",
  "retrySlide": "q1", "retryLabel": "Try again"
}
```

Shows percentage (sum of earned points / all question points), pass/fail
color, branches accordingly, and reports score + passed/failed to the LMS.
`retrySlide` resets all quiz state and jumps there.

### `question` with `"mode": "text"` (text entry)

```jsonc
{
  "id": "t1", "type": "question", "mode": "text",
  "question": "In one word: what does he need first?",
  "placeholder": "one word…",
  "answers": ["acknowledgment", "empathy"],   // case/space-insensitive
  "saveTo": "learnerAnswer",                  // optional: store what they typed
  "points": 10, "attempts": 2, "next": "…"
}
```

Leave `answers` empty for an **open response**: anything typed is accepted (stored via `saveTo`), announced as "Response saved."

### `dragdrop`

```jsonc
{
  "id": "d1", "type": "dragdrop", "bg": "…",
  "question": "Drag each response to the shift it belongs to.",
  "targets": [ { "id": "t-de", "label": "De-escalates", "x": "54%", "y": "30%", "w": "38%", "h": "44%" } ],
  "items":   [ { "id": "i-2", "label": "“I hear you.”", "x": "40%", "y": "12%", "target": "t-de" } ],
  "points": 10, "attempts": 2, "next": "…"
}
```

Items drag freely (mouse or touch); dropping inside a target snaps them in,
dropping elsewhere returns them home. Grading: every item on its `target`.
Feedback layers / attempts / reveal coloring work exactly like `question`.

## Triggers & actions (any slide)

```jsonc
"triggers": [
  { "on": "timelineStart", "do": [ …actions… ] },
  { "on": "afterDelay", "delay": 3, "do": [ … ] },
  { "on": "click:hs-clipboard", "do": [ … ] },   // any hotspot/overlay/element id
  { "on": "layerShow:hint", "do": [ … ] },
  { "on": "correct", "do": [ … ] }                // question slides
]
```

Actions run in order; each may carry `"if": [conditions]` (ANDed):

```jsonc
{ "action": "set",    "var": "metJames", "value": true }
{ "action": "adjust", "var": "empathyChoices", "value": 1 }
{ "action": "toggle", "var": "sawHint" }
{ "action": "score",  "value": -10 }                       // the happy/angry meter
{ "action": "goto",   "slide": "wing-b", "fadeColor": "#000" }
{ "action": "back" }
{ "action": "showLayer", "layer": "hint" }
{ "action": "hideLayer", "layer": "hint" }
{ "action": "setState", "target": "hs-door", "state": "disabled" }
{ "action": "playAudio", "src": "audio/page.mp3" }
{ "action": "stopAudio" }
{ "action": "resetQuiz" }
{ "action": "complete", "status": "completed" }            // LMS lesson status
```

Conditions: `{ "var": "empathyChoices", "op": ">=", "value": 2 }` — ops
`==` `!=` `>` `>=` `<` `<=`; `var` may be `score` or `quizScore`.

`choice` slide options may also carry `"do": [ …actions… ]` alongside
`score`/`goto`.

## Conditional elements, extra classes, button actions

- **`tooltip`**: short text on any element or hotspot. It shows on hover, on keyboard focus, and for a few seconds after a tap (touch screens). Near the bottom of the slide it opens upward. Tooltip-only hotspots are focusable so keyboard and screen-reader users get the text too.
- **Language support badge**: a `text` element with `"style": "lingo-support"` and `"className"` of `ls-strong`, `ls-medium` or `ls-weak`; the word in its content (STRONG / MEDIUM / WEAK) is what screen readers hear, so change both together.
- **`showIf`**: `[{var, op, value}]` (ANDed, same ops as action `if`) on any element (slide or layer) or hotspot. In play mode the object is hidden while the conditions are false and re-checked whenever a variable changes. In the layout editor it is always shown, with a dotted outline and a tooltip listing the conditions.
- **`className`**: extra CSS classes for an element, e.g. `"good"` / `"warn"` on `screen-row` text.
- **Buttons** (`type: "button"`) accept `onClick` action lists (run on the real `<button>`), as well as the older `goto`.

The desk hub (`desk-0`, `desk-1`, `desk-2`, `desk-end`) is built from these: the computer screen is text elements (`screen-bar`, `screen-label`, `screen-card`, `screen-item`), the notepad / Lingo / Clara call / history views are modal layers, and the history rows use `showIf` on the variables the patient choices set (`p1_method`, `p1_check`, `p2_method`, `p2_cue`, `p3_plan`; first choice only). `called_desk0` drives the auto-ring: on the first desk, "See patient" shows the non-modal `ringing` layer until the phone has been picked up.

## Motion helpers

- `slide.bgEffect: "push-in"` + `slide.bgZoom: {x, y, scale, duration, ease}`: timed zoom toward a point of the background (x/y in %). Used on `p1-scene` (walk to the door), paired with an `afterDelay` goto.
- Element `enter: "fly-left"`: flies in from off-stage left (default 1.1 s).
- Element `hold: true`: on a same-background move, if the previous slide had an element with the same id it stays on screen (no fade, no entrance); only its picture/text swaps. Used for the patient and the Lingo tablet.
- Element `animDelay`: seconds before a CSS-animated style (e.g. `speech-pop`) starts. `className: "tail-right"` flips the speech bubble's tail.

## Fade length

`slide.fadeDuration`: total seconds (0.2–5) for the fade *into* this slide, split 45% out / 55% in. Applies to the automatic background-change fade and to `fadeColor` fades. Editor: Transitions tab → Length (s); empty = default (about 0.7 s automatic, 0.8 s colored).

## Slide layers

```jsonc
"layers": [
  {
    "id": "hint",
    "modal": true,            // scrim + close ✕; click-outside dismisses
    "dismissable": true,
    "hideBase": false,        // hide the base slide while shown
    "visible": false,         // show immediately on slide entry
    "enter": "fade",
    "overlays": [ …same overlay defs as slides… ],
    "elements": [ …same element defs as slides… ]
  }
]
```

Shown/hidden via `showLayer`/`hideLayer` actions (and automatically by
question grading for `correct`/`incorrect`/`tryAgain`).

## Object states

Hotspots, overlays, and elements with an `id` support states. Clicking a
triggered element auto-applies `visited` (opt out with `"autoVisited": false`).
Built-in state classes: `visited`, `selected`, `disabled`, `hidden` — style
custom ones in CSS as `.state-<name>`. Apply via the `setState` action.
Hotspots/overlays/elements may carry `"onClick": [ …actions… ]` directly.

## Audio

```jsonc
"audio": { "src": "audio/narration-3.mp3", "autoplay": true }
```

One channel; stops on navigation; also available via `playAudio` action.
(Browser autoplay rules apply until the learner's first interaction.)

## LMS / SCORM 1.2

`scorm.js` locates the LMS API automatically. The engine reports: attempt
started (incomplete), score + passed/failed at any results slide, `complete`
action for non-graded completions, and resume suspend data. Outside an LMS
everything is a silent no-op. To package: zip the folder with an
`imsmanifest.xml` referencing `index.html` (standard SCORM 1.2 single-SCO
manifest).

## Trigger authoring in the layout editor

`?layout` now has a **Triggers** panel (bottom of the side panel): every
trigger on the current slide is listed with ✎ edit / × delete, and
"+ Add trigger" opens a form — event dropdown (including `click:` entries for
every id on the slide and `layerShow:` for its layers), action rows with the
right fields per action, and an optional condition written as
`var op value` (e.g. `empathy >= 2`). Saved triggers persist with the rest of
your layout mods and ship in the exported module.json.

## SCORM packaging

```
node package-scorm.js
```

Generates `imsmanifest.xml` and writes `dist/<title>-scorm.zip` — a valid
SCORM 1.2 package (zero dependencies; stored zip) ready to upload to any LMS.
Excludes dev files (tests, packager, docs, dist itself).

## Graded slides, text boxes, live element text (added 12/23 for the end-of-shift assessment)

- **Graded slide:** any elements slide with `"graded": true` (and `"points"`, default 10) counts toward the results score, like a question slide. Score it from a button or clickable element with `{ "action": "grade", "correct": true|false, "choice": "a" }`. Only the first answer counts until the quiz is reset. Maya's messages (`a-1` … `a-6`) work this way: each option sets `aN` and grades, and `showIf` on `aN` swaps the options for the feedback card.
- **Text box element:** `{ "type": "input", "saveTo": "var", "label": "…", "placeholder": "…", "maxLength": 600 }` (multi-line; `"multiline": false` for one line). What the learner types is stored in the variable as they type. It's read-only in the editor.
- **`%var%` in element text** now fills in live in play mode (values are HTML-escaped); the editor shows the raw `%var%`.
- **Results `onRetry`:** actions run when the learner presses the retry button, after the quiz resets and before going to `retrySlide` (used to clear `a1`–`a6`).

- **`checkText` action:** `{ "action": "checkText", "check": "takeaways", "var": "learnerTakeaways" }` runs a function from `text-checks.js` on the variable and sets every variable it returns. The `takeaways` check sets `tk_medical`, `tk_verify`, `tk_emergency`, `tk_document`, `tk_routine`, `tk_count`, `tk_risky`, `tk_complete`, `mayaReply` and `mayaDone`. It gives coaching only, never a score. Word lists live at the top of `text-checks.js`; test them with `node test-text-checks.js`.
- **`live: true`** on a text element makes screen readers announce it when it appears (role=status), e.g. Maya's replies.

## Handy URLs

- `?slide=demo-quiz-1` — deep-link any slide (great for testing)
- `?layout` — the layout editor (chrome hidden, triggers inert)
- `?module=demo` — play `demo-module.json` (the original feature showcase) instead of `module.json`
- Editor **▶ Play**: previews from the current slide with unexported edits (`?preview=1`); Esc or ■ Stop returns to the editor

## Accessibility (WCAG 2.1 AA)

Built into the player (no authoring needed):

- **Keyboard:** everything works without a mouse. Tab/Shift+Tab move between controls; Enter or Space activates; Space/→ advance to the next slide when no control is focused; Escape closes popups, modal layers and the menu.
- **Screen readers:** each slide is a labelled region ("Meet Mr. James, slide 3 of 19") and focus moves to it on navigation; the page title updates per slide. Feedback, "try again" messages and drag-and-drop moves are announced through a live region. The player bar, progress bar, menu and relationship meter have labels.
- **Hotspots and clickable elements** become real buttons (focusable, named, Enter/Space).
- **Dialogs:** hotspot popups and `modal` layers trap the learner inside (background is `inert`), focus moves in, and Escape/close returns focus where it was.
- **Quizzes:** options report selected state (`aria-pressed`); results are marked with ✓/✗ and spoken text, never color alone.
- **Drag-and-drop:** keyboard alternative: focus an item, Enter to pick it up, focus a drop zone, Enter to place it. Press the picked item again to return it to the start; Escape cancels.
- **Contrast:** text overlays on light boxes automatically switch to dark text. Focus is always shown with a high-contrast ring.
- **Reduced motion:** honours the OS "reduce motion" setting (or `"reduceMotion": true` at module top level): animations become near-instant, no Ken Burns, typewriter text appears at once.
- **Captions:** a CC button appears in the player bar when any narration has captions; the learner's choice is remembered.

Authoring fields:

| Field | Where | Purpose |
|---|---|---|
| `alt` | character (`characters.<name>.alt`), image overlay, image element, drag item, drop target | Text alternative. `""` = decorative. Characters fall back to `name` + emotion ("Clara, frustrated"). |
| `characterAlt` | slide | Override the character's alt on one slide. |
| `bgAlt` | slide | Describe a background that carries meaning. Without it the background is treated as decorative. `bgDecorative: true` silences the checker. |
| `ariaLabel` | slide | Name the slide for screen readers (otherwise menuTitle / heading / title, or "Mr. James speaks", "Knowledge check"). |
| `label` | hotspot, modal layer | Accessible name. |
| `audio.captions` / `playAudio.captions` | slide audio, playAudio action | A string shown for the whole clip, or cues `[{ "start": 0, "end": 3.2, "text": "…" }]` in seconds. |
| `meter.label` | module | Name of the score meter (default "Relationship"). |
| `autoAdvanceOk` | slide | A reason string marking a timed (`afterDelay` goto) slide that shows nothing the learner still needs, so WCAG 2.2.1 (Timing Adjustable) doesn't apply and the checker skips it. Used on the room entrances (no text) and the Lingo slides that only echo the line the learner just chose. |

**Checker:** `node a11y-check.js` lints module.json for missing alt text, missing captions, unlabeled hotspots/drag items, low text contrast (where both colors are set) and timed auto-advance. Errors exit with code 1. Still do a keyboard-only and screen-reader pass (NVDA on Windows is free) before publishing.
