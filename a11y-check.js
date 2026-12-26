'use strict';
/**
 * Accessibility checker for module.json (WCAG 2.1 AA-oriented).
 * Run: node a11y-check.js [path/to/module.json]
 *
 * ERROR = fix before publishing. WARN = review. Exit code 1 if any ERROR.
 * It checks what can be checked from content: alt text, captions, labels,
 * text contrast where both colors are known, and timed auto-advance.
 * It can't judge whether alt text is *good*, or check reading level; a human
 * keyboard + screen-reader pass is still needed (see SCHEMA.md → Accessibility).
 */
const fs = require('fs');
const file = process.argv[2] || 'module.json';
const mod = JSON.parse(fs.readFileSync(file, 'utf8'));

const issues = [];
const add = (level, where, msg) => issues.push({ level, where, msg });

// ── Contrast helpers (WCAG relative luminance) ──────────────────────────────
function parseColor(c) {
  if (!c || c === 'none' || c === 'transparent') return null;
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map(x => x + x).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(c.trim());
  if (m) {
    const p = m[1].split(',').map(s => parseFloat(s));
    return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 };
  }
  return null;
}
function lum({ r, g, b }) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const pxSize = s => parseFloat(String(s || '').replace('px', '')) || 16;

// ── Module-level ────────────────────────────────────────────────────────────
if (!mod.title) add('ERROR', 'module', 'No "title": the page title and screen-reader slide labels use it.');

for (const [name, c] of Object.entries(mod.characters || {})) {
  if (!c.alt && !c.name) {
    add('WARN', `characters.${name}`, `No "alt" or "name": alt text will fall back to the key "${name}". Add e.g. "alt": "Ms. Rivera, a patient in her 60s".`);
  }
}

// ── Slides ──────────────────────────────────────────────────────────────────
const slides = mod.slides || [];
for (const s of slides) {
  const at = `slide ${s.id}`;

  if (!s.menuTitle && !s.card?.title && !s.heading && !s.ariaLabel && ['info', 'title', 'results'].includes(s.type)) {
    add('WARN', at, 'No menuTitle/heading/ariaLabel: screen readers will announce only "slide N of M".');
  }

  // Background images: decorative unless described.
  if (s.bg && s.bgAlt == null && s.bgDecorative !== true) {
    add('WARN', at, 'Background image has no "bgAlt". If it carries meaning (a setting the learner needs), describe it; otherwise set "bgDecorative": true.');
  }

  // Audio needs captions.
  if (s.audio?.src && !s.audio.captions) add('ERROR', at, `Narration "${s.audio.src}" has no "captions" (WCAG 1.2.1/1.2.2).`);
  for (const trg of s.triggers || []) {
    for (const a of trg.do || []) {
      if (a.action === 'playAudio' && !a.captions) add('ERROR', at, `playAudio "${a.src}" (trigger ${trg.on}) has no "captions".`);
      // "autoAdvanceOk": "<reason>" marks a timed slide that shows nothing the learner still needs
      // (no text, or only the line they just chose), so WCAG 2.2.1 doesn't apply.
      if (trg.on === 'afterDelay' && a.action === 'goto' && !s.autoAdvanceOk) {
        add('WARN', at, `Auto-advances after ${trg.delay ?? 1}s. Learners who need more time can't stop it (WCAG 2.2.1). Prefer a Continue button.`);
      }
    }
  }

  // Overlays: image alt + text contrast.
  const checkOverlays = (list, where, styles = s._textStyles) => {
    for (const ov of list || []) {
      if (ov.type === 'image' && ov.alt == null) {
        add('ERROR', `${where} overlay ${ov.id}`, 'Image overlay has no "alt". Use "alt": "" only if purely decorative.');
      }
      if (ov.type === 'text') {
        const bg = parseColor(ov.bgColor);
        if (bg && bg.a >= 0.8) {
          const keys = ov.blocks?.length ? ov.blocks.map(b => `_ov_${ov.id}|${b.id}`) : [`_ov_${ov.id}`];
          for (const k of keys) {
            const st = styles?.[k];
            const fg = parseColor(st?.color);
            if (!fg) continue;
            const ratio = contrast(fg, bg);
            const large = pxSize(st.fontSize) >= 24 || (pxSize(st.fontSize) >= 18.66 && String(st.fontWeight) >= '700');
            const need = large ? 3 : 4.5;
            if (ratio < need) add('ERROR', `${where} overlay ${ov.id}`, `Text contrast ${ratio.toFixed(2)}:1 (${st.color} on ${ov.bgColor}); needs ${need}:1.`);
          }
        }
      }
    }
  };
  checkOverlays(s.overlays, at);

  // Legacy elements.
  for (const el of s.elements || []) {
    if (el.type === 'image' && el.alt == null) add('ERROR', `${at} element ${el.id || '?'}`, 'Image element has no "alt".');
  }

  // Hotspots need an accessible name.
  for (const hs of s.hotspots || []) {
    if (!hs.label && !hs.tooltip && !hs.popup?.heading) {
      add('ERROR', `${at} hotspot ${hs.id}`, 'Hotspot has no label/tooltip/popup heading, so screen readers would just say "More information".');
    }
  }

  // Layers.
  for (const ly of s.layers || []) {
    if (ly.modal && !ly.label && !['correct', 'incorrect', 'tryAgain'].includes(ly.id)) {
      add('WARN', `${at} layer ${ly.id}`, 'Modal layer has no "label"; the dialog will be announced by its id.');
    }
    checkOverlays(ly.overlays, `${at} layer ${ly.id}`, ly._textStyles);
  }

  // Questions.
  if (s.type === 'question' && !s.question) add('ERROR', at, 'Question slide has no "question" text (it labels the answer group).');

  // Drag and drop.
  if (s.type === 'dragdrop') {
    for (const it of s.items || []) {
      if (!it.label && !it.alt) add('ERROR', `${at} item ${it.id}`, 'Drag item has no "label" or "alt".');
    }
    for (const t of s.targets || []) {
      if (!t.label && !t.alt) add('ERROR', `${at} target ${t.id}`, 'Drop target has no "label" or "alt".');
    }
  }
}

// ── Report ──────────────────────────────────────────────────────────────────
const errors = issues.filter(i => i.level === 'ERROR');
const warns  = issues.filter(i => i.level === 'WARN');
// Group identical messages so one fix reads as one line.
const groups = new Map();
for (const i of [...errors, ...warns]) {
  const k = `${i.level}|${i.msg}`;
  if (!groups.has(k)) groups.set(k, { ...i, wheres: [] });
  groups.get(k).wheres.push(i.where);
}
for (const g of groups.values()) {
  const w = g.wheres.length > 3 ? `${g.wheres.slice(0, 3).join(', ')} +${g.wheres.length - 3} more` : g.wheres.join(', ');
  console.log(`${g.level.padEnd(5)}  ${w}: ${g.msg}`);
}
console.log(`\n${slides.length} slides checked · ${errors.length} error(s) · ${warns.length} warning(s)`);
if (!issues.length) console.log('No problems found. Still do a keyboard-only and screen-reader pass.');
process.exit(errors.length ? 1 : 0);
