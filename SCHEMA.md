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

**Checker:** `node a11y-check.js` lints module.json for missing alt text, missing captions, unlabeled hotspots/drag items, low text contrast (where both colors are set) and timed auto-advance. Errors exit with code 1. Still do a keyboard-only and screen-reader pass (NVDA on Windows is free) before publishing.
