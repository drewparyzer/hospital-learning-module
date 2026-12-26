'use strict';

const SNAP_PX = 12;

class LayoutEditor {
  constructor(engine) {
    this.engine = engine;
    this.mods = this.loadFromStorage();
    this.undoStack = [];
    this.redoStack = [];
    this.currentSlide = null;
    this.selectedTextEl = null;
    this.selectedTextSlide = null;
    this.selectedOverlayEl = null;
    this.selectedOverlayData = null;
    this.selectedOverlaySlide = null;

    this.selectedBtnEl = null;
    this.selectedBtnKey = null;
    this.selectedBtnSlide = null;
    this.selectedDraggableEl = null;
    this.selectedDraggableSlide = null;
    this.selectedLegacyEl = null;
    this.selectedLegacyDef = null;
    this.selectedLegacySlideId = null;
    this.flowPositions = this.loadFlowPositions();

    this.originalSlideData = {};
    for (const slide of engine.module.slides) {
      this.originalSlideData[slide.id] = JSON.parse(JSON.stringify(slide));
    }

    // What's on disk right now (before any localStorage edits are re-applied),
    // so the panel can say whether there's anything left to save.
    const alt = new URLSearchParams(location.search).get('module');
    this.moduleFile = alt ? `${alt}-module.json` : 'module.json';
    this.savedJSON  = JSON.stringify(engine.module);
    this.saving     = false;
  }

  // ─── Setup ─────────────────────────────────────────────────────────────────

  init() {
    this.imgMode = 'bg'; // 'bg' | 'char' | 'img'
    this.imageList = [];

    const panel = document.getElementById('layout-panel');
    if (panel) panel.classList.remove('hidden');

    this.addGuides();
    this.initTriggerPanel();
    // Start recording undo steps once setup (and re-applied edits) is done.
    setTimeout(() => this.initUndoWatch(), 0);

    document.getElementById('layout-save')?.addEventListener('click', () => this.saveToDisk());
    document.getElementById('layout-export')?.addEventListener('click', () => this.exportJSON());
    // Warn before leaving with edits that aren't in the file yet.
    window.addEventListener('beforeunload', e => {
      if (!this.hasUnsaved()) return;
      e.preventDefault();
      e.returnValue = '';
    });
    document.getElementById('lp-play-btn')?.addEventListener('click', () => this.playFromHere());
    document.getElementById('layout-clear')?.addEventListener('click', () => {
      if (!confirm('Clear all saved layout changes? This cannot be undone.')) return;
      localStorage.removeItem('hlm_layout');
      location.reload();
    });
    document.getElementById('layout-prev')?.addEventListener('click', () => this.navSlide(-1));
    document.getElementById('layout-next')?.addEventListener('click', () => this.navSlide(1));
    document.getElementById('layout-undo')?.addEventListener('click', () => this.undo());
    document.getElementById('layout-redo')?.addEventListener('click', () => this.redo());

    // Text controls
    document.getElementById('tc-bold')?.addEventListener('click', () => this.toggleTextProp('fontWeight', 'bold', 'normal', cs => parseInt(cs.fontWeight) >= 700));
    document.getElementById('tc-italic')?.addEventListener('click', () => this.toggleTextProp('fontStyle', 'italic', 'normal', cs => cs.fontStyle === 'italic'));
    document.getElementById('tc-underline')?.addEventListener('click', () => this.toggleTextProp('textDecoration', 'underline', 'none', cs => cs.textDecorationLine?.includes('underline')));
    document.getElementById('tc-left')?.addEventListener('click', () => this.saveTextStyle('textAlign', 'left'));
    document.getElementById('tc-center')?.addEventListener('click', () => this.saveTextStyle('textAlign', 'center'));
    document.getElementById('tc-right')?.addEventListener('click', () => this.saveTextStyle('textAlign', 'right'));

    const sizeInput = document.getElementById('tc-size');
    document.getElementById('tc-size-dn')?.addEventListener('click', () => {
      if (!sizeInput) return;
      sizeInput.value = Math.max(8, parseInt(sizeInput.value) - 1);
      this.saveTextStyle('fontSize', sizeInput.value + 'px');
    });
    document.getElementById('tc-size-up')?.addEventListener('click', () => {
      if (!sizeInput) return;
      sizeInput.value = Math.min(180, parseInt(sizeInput.value) + 1);
      this.saveTextStyle('fontSize', sizeInput.value + 'px');
    });
    sizeInput?.addEventListener('change', () => {
      const v = Math.min(180, Math.max(8, parseInt(sizeInput.value) || 16));
      sizeInput.value = v;
      this.saveTextStyle('fontSize', v + 'px');
    });

    // Presets
    document.getElementById('tc-preset-h')?.addEventListener('click', () => this.applyPreset({
      fontSize: '2rem', fontWeight: '700', fontStyle: 'normal', textDecoration: 'none',
    }));
    document.getElementById('tc-preset-s')?.addEventListener('click', () => this.applyPreset({
      fontSize: '1.1rem', fontWeight: '300', fontStyle: 'normal', textDecoration: 'none',
    }));
    document.getElementById('tc-preset-p')?.addEventListener('click', () => this.applyPreset({
      fontSize: '1rem', fontWeight: '400', fontStyle: 'normal', textDecoration: 'none',
    }));

    // Color swatches
    document.querySelectorAll('.tc-swatch[data-color]').forEach(btn => {
      btn.addEventListener('click', () => this.saveTextStyle('color', btn.dataset.color));
    });
    document.getElementById('tc-color-custom')?.addEventListener('input', e => {
      this.saveTextStyle('color', e.target.value);
    });

    // Label input
    const labelInput = document.getElementById('tc-label-input');
    if (labelInput) {
      labelInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); labelInput.blur(); }
        if (e.key === 'Escape') { e.preventDefault(); labelInput.value = this.selectedTextEl?.textContent || ''; labelInput.blur(); }
      });
      labelInput.addEventListener('blur', () => {
        const el = this.selectedTextEl;
        const slide = this.selectedTextSlide;
        if (!el || !slide) return;
        const newText = labelInput.value.trim();
        const oldText = el.textContent;
        if (!newText || newText === oldText) return;
        this.pushUndo();
        if (el.dataset.legacyText) {
          // Text box on the slide itself: the words live in the element's content.
          const def = this.selectedLegacyDef;
          const elDef = (slide.elements || []).find(d => d === def || (def?.id && d.id === def.id));
          if (elDef) {
            elDef.content = newText;
            if (def !== elDef) def.content = newText;
            this.saveMod(slide.id, 'elements', JSON.parse(JSON.stringify(slide.elements)));
            this.engine.renderSlide(slide);
          }
          return;
        }
        el.textContent = newText;
        this.reapplyTextStyle(el, slide);
        if (el.dataset.blockId) {
          const ov = (slide.overlays || []).find(o => o.id === el.dataset.overlayId);
          const block = ov?.blocks?.find(b => b.id === el.dataset.blockId);
          if (ov && block) {
            block.text = newText;
            this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
            // Refresh panel preview
            const row = document.querySelector(`.oo-block-row[data-block-id="${block.id}"]`);
            if (row) { const p = row.querySelector('.oo-block-preview'); if (p) p.textContent = newText.slice(0, 24); }
          }
        } else if (el.dataset.overlayId) {
          const ov = (slide.overlays || []).find(o => o.id === el.dataset.overlayId);
          if (ov) { ov.text = newText; this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays))); }
        } else {
          const prop = el.dataset.editableText;
          if (prop) this.saveMod(slide.id, prop, newText);
        }
      });
    }

    // Clicking on empty stage area: deselect everything
    document.getElementById('stage')?.addEventListener('click', e => {
      if (this.justMarqueed) { this.justMarqueed = false; return; }
      if (!e.target.closest('.slide-element, .legacy-choices')) this.clearMultiSel();
      const onEl = e.target.closest('[data-editable-text]') ||
                   e.target.closest('[data-legacy-text]')   ||
                   e.target.closest('[data-overlay-id]')    ||
                   e.target.closest('[data-hotspot-id]');
      if (!onEl) {
        this.hideTextControls();
        if (this.selectedOverlayEl) {
          this.selectedOverlayEl.classList.remove('lp-overlay-selected');
          this.selectedOverlayEl    = null;
          this.selectedOverlayData  = null;
          this.selectedOverlaySlide = null;
          document.getElementById('lp-overlay-opts')?.classList.add('hidden');
        }
        if (this.selectedHotspotEl) {
          this.selectedHotspotEl.classList.remove('lp-hs-selected');
          this.selectedHotspotEl    = null;
          this.selectedHotspotSlide = null;
          document.getElementById('lp-hotspot-opts')?.classList.add('hidden');
        }
      }
    });

    // Drag on empty slide space: draw a box to select several elements at once.
    document.getElementById('stage')?.addEventListener('mousedown', e => this.startMarquee(e));

    // Flow map
    document.getElementById('lp-flow-btn')?.addEventListener('click', () => this.openFlowMap());
    document.getElementById('fm-close')?.addEventListener('click',    () => this.closeFlowMap());

    // Slide management
    document.getElementById('lp-duplicate')?.addEventListener('click',    () => this.duplicateSlide());
    document.getElementById('lp-delete-slide')?.addEventListener('click', () => this.deleteSlide());

    // Element opts (enter animation + delay)
    document.getElementById('eo-enter')?.addEventListener('change', e => this.saveElementEnter(e.target.value));
    document.getElementById('eo-delay')?.addEventListener('change', e => {
      const v = parseFloat(e.target.value) || 0;
      this.saveElementDelay(v);
    });
    document.getElementById('eo-delay')?.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
    document.getElementById('eo-reset-pos')?.addEventListener('click', () => this.resetElementPos());

    // Slide options
    document.getElementById('lp-keep-layer')?.addEventListener('change', e => {
      this.saveSlideOpt('keepLayer', e.target.checked || undefined);
      document.getElementById('lp-char-enter-row')?.classList.toggle('hidden', !e.target.checked);
    });
    document.getElementById('lp-char-enter')?.addEventListener('change', e => {
      this.saveSlideOpt('characterEnter', e.target.value);
    });

    // Button wiring
    document.getElementById('lp-btn-goto')?.addEventListener('change', e => {
      if (this.selectedBtnSlide && this.selectedBtnKey) {
        this.setButtonGoto(this.selectedBtnSlide.id, this.selectedBtnKey, e.target.value);
      }
    });
    document.getElementById('lp-btn-text-input')?.addEventListener('blur', e => {
      const el = this.selectedBtnEl;
      const slide = this.selectedBtnSlide;
      const key = this.selectedBtnKey;
      if (!el || !slide || !key) return;
      const newText = e.target.value.trim();
      if (!newText) return;
      this.pushUndo();
      el.textContent = newText;
      if (key === 'cta') {
        this.saveMod(slide.id, slide.type === 'title' ? 'card.cta' : 'ctaLabel', newText);
      } else if (key.startsWith('choice-')) {
        const idx = parseInt(key.split('-')[1]);
        this.saveMod(slide.id, `choices.${idx}.label`, newText);
      }
    });
    document.querySelectorAll('.lp-btn-align').forEach(b =>
      b.addEventListener('click', () => this.setBtnAlign(b.dataset.align)));
    document.getElementById('lp-btn-text-input')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') e.target.blur();
    });
    document.getElementById('lp-choice-score')?.addEventListener('blur', e => {
      const slide = this.selectedBtnSlide;
      const key = this.selectedBtnKey;
      if (!slide || !key?.startsWith('choice-')) return;
      const idx = parseInt(key.split('-')[1]);
      const val = parseInt(e.target.value) || 0;
      this.pushUndo();
      if (slide.choices?.[idx] != null) slide.choices[idx].score = val;
      this.saveMod(slide.id, `choices.${idx}.score`, val);
    });
    document.getElementById('lp-choice-score')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') e.target.blur();
    });

    // Overlay box styling controls
    document.querySelectorAll('.oo-swatch').forEach(btn => {
      btn.addEventListener('click', () => {
        const prop = btn.dataset.ooProp, val = btn.dataset.ooVal;
        if (prop) this.saveOverlayStyle(prop, val);
      });
    });
    document.getElementById('oo-bg-custom')?.addEventListener('input', e => {
      this.saveOverlayStyle('bgColor', e.target.value);
    });
    document.getElementById('oo-bd-custom')?.addEventListener('input', e => {
      this.saveOverlayStyle('borderColor', e.target.value);
    });
    document.getElementById('oo-pointer')?.addEventListener('change', e => {
      this.saveOverlayStyle('pointer', e.target.value);
    });
    document.getElementById('oo-radius')?.addEventListener('change', e => {
      this.saveOverlayStyle('borderRadius', parseInt(e.target.value));
    });
    document.getElementById('oo-add-block')?.addEventListener('click', () => this.addOverlayBlock());

    // Hotspot opts
    document.getElementById('lp-add-hotspot')?.addEventListener('click', () => this.addHotspot());
    document.getElementById('ho-label')?.addEventListener('input', e => this.saveHotspotProp('label', e.target.value));
    document.getElementById('ho-tooltip')?.addEventListener('input', e => this.saveHotspotProp('tooltip', e.target.value));
    document.getElementById('ho-popup-heading')?.addEventListener('input', e => this.saveHotspotProp('popup.heading', e.target.value));
    document.getElementById('ho-popup-body')?.addEventListener('input', e => this.saveHotspotProp('popup.body', e.target.value));

    // BG fade slider
    document.getElementById('lp-overlay-slider')?.addEventListener('input', e => {
      const val = parseFloat(e.target.value);
      const pctEl = document.getElementById('lp-overlay-val');
      if (pctEl) pctEl.textContent = Math.round(val * 100) + '%';
      document.getElementById('slide-overlay').style.opacity = val;
      if (this.currentSlide) this.currentSlide.overlay = val;
    });
    document.getElementById('lp-overlay-slider')?.addEventListener('change', e => {
      const slide = this.currentSlide;
      if (!slide) return;
      this.pushUndo();
      this.saveMod(slide.id, 'overlay', parseFloat(e.target.value));
    });

    // Add-to-slide panel
    document.getElementById('lp-add-text')?.addEventListener('click', () => this.addTextOverlay());
    document.getElementById('lp-add-choice')?.addEventListener('click', () => this.addChoice());
    document.querySelectorAll('.lp-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.imgMode = btn.dataset.mode;
        document.querySelectorAll('.lp-mode-btn').forEach(b => b.classList.toggle('tc-active', b === btn));
        this.renderImageGrid();
      });
    });

    // Default mode highlight
    document.querySelector('[data-mode="bg"]')?.classList.add('tc-active');

    this.loadImages();

    // Ctrl/Cmd+S saves from anywhere, even mid-text-edit: blur first so the
    // text being typed commits, then save on the next tick.
    document.addEventListener('keydown', e => {
      if (e.key !== 's' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const active = document.activeElement;
      if (active && active !== document.body) active.blur();
      setTimeout(() => this.saveToDisk(), 0);
    }, true);

    document.addEventListener('keydown', e => {
      const active = document.activeElement;
      const tag    = active?.tagName;
      // Range inputs have no text to undo — let Ctrl+Z pass through to layout undo
      const isRange = tag === 'INPUT' && active.type === 'range';
      if ((tag === 'INPUT' || tag === 'TEXTAREA') && !isRange) return;
      if (active?.contentEditable === 'true') return;

      // Text highlighted on the stage without double-clicking first: switch
      // that text into editing (keeping the highlight) and apply the key to it,
      // instead of ignoring the key or deleting the whole object.
      if (this.editHighlightedText(e)) return;

      const k = e.key.toLowerCase();   // Caps Lock gives 'Z'
      if (k === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault(); this.undo();
      } else if (
        (k === 'y' && (e.ctrlKey || e.metaKey)) ||
        (k === 'z' && (e.ctrlKey || e.metaKey) && e.shiftKey)
      ) {
        e.preventDefault(); this.redo();
      } else if (e.key === 'ArrowLeft' && e.altKey) {
        e.preventDefault(); this.navSlide(-1);
      } else if (e.key === 'ArrowRight' && e.altKey) {
        e.preventDefault(); this.navSlide(1);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); this.deleteSelected();
      }
    });

    // Slide ID rename
    const slideIdInput = document.getElementById('lp-slide-id');
    slideIdInput?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
      if (e.key === 'Escape') { e.target.value = this.currentSlide?.id || ''; e.target.blur(); }
    });
    slideIdInput?.addEventListener('blur', e => {
      this.renameSlide(this.currentSlide?.id, e.target.value);
    });
    // Don't propagate keyboard events from the input to the global handler
    slideIdInput?.addEventListener('keydown', e => e.stopPropagation(), true);

    this.updateModCount();

    // Apply saved mods to all slide objects so enter/delay/next props take effect
    // from the very first render, not just after saveMod is called in-session.
    for (const slideId of Object.keys(this.mods)) {
      this.rebuildSlideInEngine(slideId);
    }
    // Some edits (add/duplicate/delete/rename slide) change the module without
    // going through saveMod, so re-check the saved/unsaved label regularly.
    this.updateModCount();
    setInterval(() => { if (!this.saving) this.updateModCount(); }, 1500);

    // Stale-tab guard: remember which version of the file this tab loaded,
    // then keep checking. If the file changes on disk (Claude edits it, or
    // another tab saves) and this tab has nothing unsaved, reload onto the new
    // version so an old copy can never be saved over it. With unsaved edits,
    // say so instead; serve.py also refuses the save (409).
    this.diskVersion = null;
    this.staleWarned = false;
    this.fetchDiskVersion().then(v => { this.diskVersion = v; });
    setInterval(() => this.checkDiskVersion(), 3000);

    // Storyline-style shell (studio.js): ribbon, scenes, timeline, layers.
    if (window.StudioShell) { this.studio = window._studio = new StudioShell(this); }
  }

  addGuides() {
    const stage = document.getElementById('stage');
    for (const id of ['guide-v', 'guide-h']) {
      if (document.getElementById(id)) continue;
      const el = document.createElement('div');
      el.id = id;
      el.className = 'guide ' + id;
      stage.appendChild(el);
    }
  }

  onSlideRendered(slide) {
    this.clearMultiSel();
    this.refreshTriggerPanel(slide);
    this.currentSlide = slide;
    this.selectedOverlayEl = null;
    this.selectedOverlayData = null;
    this.selectedOverlaySlide = null;
    this.selectedBtnEl = null;
    this.selectedBtnKey = null;
    this.selectedBtnSlide = null;
    if (this.selectedDraggableEl) this.selectedDraggableEl.classList.remove('lp-el-selected');
    this.selectedDraggableEl = null;
    this.selectedDraggableSlide = null;
    if (this.selectedLegacyEl) this.selectedLegacyEl.classList.remove('lp-el-selected');
    this.selectedLegacyEl = null;
    this.selectedLegacyDef = null;
    this.selectedLegacySlideId = null;
    this.hideTextControls();
    this.hideBtnWiring();
    document.getElementById('lp-element-opts')?.classList.add('hidden');
    document.getElementById('lp-overlay-opts')?.classList.add('hidden');
    document.getElementById('lp-hotspot-opts')?.classList.add('hidden');
    if (this.selectedHotspotEl) this.selectedHotspotEl.classList.remove('lp-hs-selected');
    this.selectedHotspotEl    = null;
    this.selectedHotspotSlide = null;

    const lbl = document.getElementById('lp-slide-id');
    if (lbl) lbl.value = slide.id;

    this.refreshSlideOpts(slide);

    this.applyMods(slide);

    // Re-stamp carried-over elements so drag/text saves target the current slide
    if (slide.keepLayer) {
      document.querySelectorAll('[data-editable], [data-editable-text], [data-editable-btn]').forEach(el => {
        el.dataset.slide = slide.id;
      });
    }

    document.querySelectorAll('[data-editable]').forEach(el => {
      this.makeDraggable(el, slide);
      this.addResizeHandle(el, slide);
    });

    document.querySelectorAll('[data-editable-text]').forEach(el => {
      // skip overlay elements — they get their own handler below
      if (el.dataset.overlayId) return;
      this.makeTextEditable(el, slide);
    });

    document.querySelectorAll('[data-editable-btn]').forEach(el => {
      this.makeButtonEditable(el, slide);
    });

    document.querySelectorAll('[data-overlay-id]:not([data-block-id])').forEach(el => {
      const ov = (slide.overlays || []).find(o => o.id === el.dataset.overlayId);
      if (ov) this.makeOverlayEditable(el, slide, ov);
    });

    document.querySelectorAll('[data-hotspot-id]').forEach(el => {
      const hs = (slide.hotspots || []).find(h => h.id === el.dataset.hotspotId);
      if (hs) this.makeHotspotEditable(el, slide, hs);
    });

    this.updateNavButtons();
    this.studio?.onSlide(slide);
  }

  // ─── Slide navigation ──────────────────────────────────────────────────────

  navSlide(delta) {
    const slides = this.engine.module.slides;
    const idx = slides.findIndex(s => s.id === this.currentSlide?.id);
    if (idx === -1) return;
    const newIdx = Math.max(0, Math.min(slides.length - 1, idx + delta));
    if (newIdx === idx) return;
    this.engine.goTo(slides[newIdx].id, { skipHistory: true });
  }

  updateNavButtons() {
    const slides = this.engine.module.slides;
    const idx = slides.findIndex(s => s.id === this.currentSlide?.id);
    const prevBtn = document.getElementById('layout-prev');
    const nextBtn = document.getElementById('layout-next');
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= slides.length - 1;
  }

  // ─── Apply saved mods to DOM ───────────────────────────────────────────────

  applyMods(slide) {
    const mods = this.mods[slide.id];
    if (!mods) return;

    const apply = (selector, posKey, centered) => {
      const el  = document.querySelector(selector);
      const pos = mods[posKey];
      if (!el || !pos) return;
      if (pos.x) el.style.left = pos.x;
      if (pos.y) { el.style.top = pos.y; el.style.bottom = ''; }
      if (pos.width) el.style.width = pos.width;
      if (centered && (pos.x || pos.y)) el.style.transform = 'none';
    };

    apply('[data-editable="card"]',   '_cardPos',   slide.type === 'title' || slide.type === 'info');
    apply('[data-editable="bubble"]', '_bubblePos', false);
    apply('[data-editable="char"]',   '_charPos',   false);

    // Button offsets
    const btnMods = mods['_btns'];
    if (btnMods) {
      for (const [btnKey, btnVal] of Object.entries(btnMods)) {
        const el = document.querySelector(`[data-editable-btn="${btnKey}"][data-slide="${slide.id}"]`);
        if (!el) continue;
        if (btnVal.dx != null || btnVal.dy != null) {
          el.style.transform = `translate(${btnVal.dx || 0}px, ${btnVal.dy || 0}px)`;
        }
        if (btnVal.width) el.style.width = btnVal.width;
        this.engine.applyBtnAlign(el, btnVal.align);
      }
    }

    // Text styles
    const textStyles = mods['_textStyles'];
    if (textStyles) {
      for (const [textProp, styles] of Object.entries(textStyles)) {
        const el = document.querySelector(`[data-editable-text="${textProp}"][data-slide="${slide.id}"]`);
        if (el) Object.assign(el.style, styles);
      }
    }

    // Text styles for overlay elements (single-text and multi-block)
    if (textStyles) {
      for (const [textProp, styles] of Object.entries(textStyles)) {
        if (!textProp.startsWith('_ov_')) continue;
        const rest     = textProp.slice(4);
        const pipeIdx  = rest.indexOf('|');
        let el;
        if (pipeIdx >= 0) {
          const ovId    = rest.slice(0, pipeIdx);
          const blockId = rest.slice(pipeIdx + 1);
          el = document.querySelector(`[data-overlay-id="${ovId}"][data-block-id="${blockId}"][data-slide="${slide.id}"]`);
        } else {
          el = document.querySelector(`[data-overlay-id="${rest}"][data-slide="${slide.id}"]:not([data-block-id])`);
        }
        if (el) Object.assign(el.style, styles);
      }
    }

    // Text content overrides
    for (const [prop, val] of Object.entries(mods)) {
      if (prop.startsWith('_')) continue;
      const el = document.querySelector(`[data-editable-text="${prop}"][data-slide="${slide.id}"]`);
      if (el) el.textContent = val;
    }
  }

  // ─── Drag (cards / character) ──────────────────────────────────────────────

  makeDraggable(el, slide) {
    const DRAG_THRESHOLD = 5;
    el.addEventListener('mousedown', e => {
      if (e.target.classList.contains('layout-resize-handle')) return;
      if (e.target.closest('[data-editable-text]')) return;
      if (e.target.closest('button')) return;
      e.preventDefault();
      e.stopPropagation();

      const scale    = this.getScale();
      const stage    = document.getElementById('stage');
      const sRect    = stage.getBoundingClientRect();
      const eRect    = el.getBoundingClientRect();
      const startElX = (eRect.left - sRect.left) / scale;
      const startElY = (eRect.top  - sRect.top)  / scale;
      const startMX  = e.clientX;
      const startMY  = e.clientY;
      let moved      = false;

      const onMove = ev => {
        const dx = (ev.clientX - startMX) / scale;
        const dy = (ev.clientY - startMY) / scale;

        if (!moved) {
          if (Math.sqrt(dx * dx + dy * dy) <= DRAG_THRESHOLD) return;
          // Drag confirmed — commit state
          moved = true;
          this.pushUndo();
          el.classList.add('layout-dragging');
          el.style.transform = 'none';
          el.style.bottom    = '';
          document.getElementById('stage')?.classList.add('is-dragging');
        }

        let newX = startElX + dx;
        let newY = startElY + dy;

        const elW     = el.offsetWidth;
        const elH     = el.offsetHeight;
        const centerX = newX + elW / 2;
        const centerY = newY + elH / 2;
        const gv = document.getElementById('guide-v');
        const gh = document.getElementById('guide-h');

        if (Math.abs(centerX - STAGE_W / 2) < SNAP_PX) {
          newX = STAGE_W / 2 - elW / 2;
          gv?.classList.add('snapping');
        } else { gv?.classList.remove('snapping'); }

        if (Math.abs(centerY - STAGE_H / 2) < SNAP_PX) {
          newY = STAGE_H / 2 - elH / 2;
          gh?.classList.add('snapping');
        } else { gh?.classList.remove('snapping'); }

        el.style.left = ((newX / STAGE_W) * 100).toFixed(2) + '%';
        el.style.top  = ((newY / STAGE_H) * 100).toFixed(2) + '%';
        this.showInfo(el, newX, newY, slide.id);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        document.getElementById('stage')?.classList.remove('is-dragging');
        document.getElementById('guide-v')?.classList.remove('snapping');
        document.getElementById('guide-h')?.classList.remove('snapping');

        if (!moved) {
          // Plain click — open element options panel
          this.selectDraggable(el, slide);
          return;
        }

        const sRect2 = document.getElementById('stage').getBoundingClientRect();
        const eRect2 = el.getBoundingClientRect();
        const finX   = (eRect2.left - sRect2.left) / this.getScale();
        const finY   = (eRect2.top  - sRect2.top)  / this.getScale();
        const xPct   = ((finX / STAGE_W) * 100).toFixed(2) + '%';
        const yPct   = ((finY / STAGE_H) * 100).toFixed(2) + '%';

        const posKey = '_' + el.dataset.editable + 'Pos';
        this.mergePosMod(slide.id, posKey, { x: xPct, y: yPct });
        this.showInfo(el, finX, finY, slide.id);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });
  }

  // ─── Resize handle (cards / character) ────────────────────────────────────

  addResizeHandle(el, slide) {
    const handle = document.createElement('div');
    handle.className = 'layout-resize-handle';
    handle.title = 'Drag to resize width';

    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();

      this.pushUndo();

      const scale  = this.getScale();
      const startX = e.clientX;
      const startW = el.offsetWidth;

      el.classList.add('layout-dragging');

      const onMove = ev => {
        const dx   = (ev.clientX - startX) / scale;
        const newW = Math.max(80, startW + dx);
        el.style.width = ((newW / STAGE_W) * 100).toFixed(2) + '%';

        const eRect = el.getBoundingClientRect();
        const sRect = document.getElementById('stage').getBoundingClientRect();
        const posX  = (eRect.left - sRect.left) / scale;
        const posY  = (eRect.top  - sRect.top)  / scale;
        this.showInfo(el, posX, posY, slide.id, newW);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');

        const wPct = ((el.offsetWidth / STAGE_W) * 100).toFixed(2) + '%';
        const posKey = '_' + el.dataset.editable + 'Pos';
        this.mergePosMod(slide.id, posKey, { width: wPct });
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    el.appendChild(handle);
  }

  // ─── Button drag + resize ──────────────────────────────────────────────────

  makeButtonEditable(el, slide) {
    const btnKey = el.dataset.editableBtn;
    const DRAG_THRESHOLD = 4;

    el.addEventListener('mousedown', e => {
      if (e.target.classList.contains('layout-resize-handle')) return;
      e.stopPropagation();

      const scale   = this.getScale();
      const startMX = e.clientX;
      const startMY = e.clientY;
      const mat     = new DOMMatrix(getComputedStyle(el).transform);
      const baseDx  = mat.m41;
      const baseDy  = mat.m42;

      let moved = false;

      const onMove = ev => {
        const dx = (ev.clientX - startMX) / scale;
        const dy = (ev.clientY - startMY) / scale;
        if (!moved && Math.sqrt(dx * dx + dy * dy) > DRAG_THRESHOLD) {
          moved = true;
          this.pushUndo();
          el.classList.add('layout-dragging');
        }
        if (!moved) return;
        el.style.transform = `translate(${(baseDx + dx).toFixed(1)}px, ${(baseDy + dy).toFixed(1)}px)`;
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        if (!moved) {
          // It was a click — open the wiring panel
          this.selectBtn(el, slide, btnKey);
          return;
        }
        const finalMat = new DOMMatrix(getComputedStyle(el).transform);
        this.mergeBtnMod(slide.id, btnKey, {
          dx: Math.round(finalMat.m41),
          dy: Math.round(finalMat.m42),
        });
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    this.addButtonResizeHandle(el, slide, btnKey);
  }

  addButtonResizeHandle(el, slide, btnKey) {
    const handle = document.createElement('div');
    handle.className = 'layout-resize-handle layout-resize-handle--sm';
    handle.title = 'Drag to resize';

    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();

      this.pushUndo();

      const scale  = this.getScale();
      const startX = e.clientX;
      const startW = el.offsetWidth;

      el.classList.add('layout-dragging');

      const onMove = ev => {
        const dx   = (ev.clientX - startX) / scale;
        const newW = Math.max(60, startW + dx);
        el.style.width = newW.toFixed(0) + 'px';
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        this.mergeBtnMod(slide.id, btnKey, { width: el.style.width });
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    el.appendChild(handle);
  }

  // ─── Smart guides (alignment + equal spacing while dragging) ───────────────

  /** Boxes (in % of the slide) the dragged element can line up with, plus the slide itself. */
  collectSnapTargets(exclude, toPct) {
    const out = [{ l: 0, t: 0, w: 100, h: 100, stage: true }];
    const nodes = document.querySelectorAll('#stage .slide-element, #stage .legacy-choices, #stage .hotspot-el');
    for (const n of nodes) {
      if (exclude.some(x => x === n || x.contains(n) || n.contains(x))) continue;
      if (n.closest('.hold-ghost, .react-prev, .lp-guides')) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = n.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      out.push(toPct(r));
    }
    return out;
  }

  /** How far to nudge `box` so an edge/center lines up (or it sits midway between neighbours),
   *  and the guide lines to draw. Returns null when nothing is close. */
  snapBox(box, targets, sRect) {
    const thrX = 6 / sRect.width * 100, thrY = 6 / sRect.height * 100;
    const xsOf = b => [b.l, b.l + b.w / 2, b.l + b.w];
    const ysOf = b => [b.t, b.t + b.h / 2, b.t + b.h];
    let bx = null, by = null;   // best alignment per axis: { d }
    for (const t of targets) {
      const bxs = xsOf(box), txs = t.stage ? [50] : xsOf(t);
      for (const v of bxs) for (const tv of txs) {
        const d = tv - v;
        if (Math.abs(d) <= thrX && (!bx || Math.abs(d) < Math.abs(bx.d))) bx = { d };
      }
      const bys = ysOf(box), tys = t.stage ? [50] : ysOf(t);
      for (const v of bys) for (const tv of tys) {
        const d = tv - v;
        if (Math.abs(d) <= thrY && (!by || Math.abs(d) < Math.abs(by.d))) by = { d };
      }
    }
    let dx = bx ? bx.d : 0, dy = by ? by.d : 0;
    const guides = [];
    const fmt = v => Math.round(v / 100 * STAGE_W) + 'px';
    const fmtY = v => Math.round(v / 100 * STAGE_H) + 'px';
    // Not aligned on an axis? Try "centered between the neighbours on either side".
    const others = targets.filter(t => !t.stage);
    if (!bx) {
      const b = { ...box, t: box.t + dy };
      const band = others.filter(t => t.t < b.t + b.h && t.t + t.h > b.t);
      const L = band.filter(t => t.l + t.w <= b.l + thrX).sort((p, q) => (q.l + q.w) - (p.l + p.w))[0];
      const R = band.filter(t => t.l >= b.l + b.w - thrX).sort((p, q) => p.l - q.l)[0];
      if (L && R) {
        const gl = b.l - (L.l + L.w), gr = R.l - (b.l + b.w);
        if (gl > 0 && gr > 0 && Math.abs(gl - gr) <= thrX * 2) {
          dx = (gr - gl) / 2;
          const g = (gl + gr) / 2, y = Math.max(L.t, R.t, b.t) + 1.5;
          guides.push({ kind: 'gap-h', x1: L.l + L.w, x2: L.l + L.w + g, y, label: fmt(g) },
                      { kind: 'gap-h', x1: R.l - g,   x2: R.l,           y, label: fmt(g) });
        }
      }
    }
    if (!by) {
      const b = { ...box, l: box.l + dx };
      const band = others.filter(t => t.l < b.l + b.w && t.l + t.w > b.l);
      const T = band.filter(t => t.t + t.h <= b.t + thrY).sort((p, q) => (q.t + q.h) - (p.t + p.h))[0];
      const B = band.filter(t => t.t >= b.t + b.h - thrY).sort((p, q) => p.t - q.t)[0];
      if (T && B) {
        const gt = b.t - (T.t + T.h), gb = B.t - (b.t + b.h);
        if (gt > 0 && gb > 0 && Math.abs(gt - gb) <= thrY * 2) {
          dy = (gb - gt) / 2;
          const g = (gt + gb) / 2, x = Math.max(T.l, B.l, b.l) + 1.5;
          guides.push({ kind: 'gap-v', y1: T.t + T.h, y2: T.t + T.h + g, x, label: fmtY(g) },
                      { kind: 'gap-v', y1: B.t - g,   y2: B.t,           x, label: fmtY(g) });
        }
      }
    }
    if (!dx && !dy && !guides.length && !bx && !by) return null;
    // Lines for everything the snapped box now lines up with.
    const s = { ...box, l: box.l + dx, t: box.t + dy };
    const eps = 0.08, seenV = new Map(), seenH = new Map();
    for (const t of targets) {
      for (const v of xsOf(s)) for (const tv of (t.stage ? [50] : xsOf(t))) {
        if (Math.abs(tv - v) > eps) continue;
        const k = tv.toFixed(2), y1 = t.stage ? 0 : Math.min(t.t, s.t), y2 = t.stage ? 100 : Math.max(t.t + t.h, s.t + s.h);
        const cur = seenV.get(k);
        seenV.set(k, { kind: t.stage ? 'stage-v' : 'v', x: tv, y1: Math.min(y1, cur?.y1 ?? y1), y2: Math.max(y2, cur?.y2 ?? y2) });
      }
      for (const v of ysOf(s)) for (const tv of (t.stage ? [50] : ysOf(t))) {
        if (Math.abs(tv - v) > eps) continue;
        const k = tv.toFixed(2), x1 = t.stage ? 0 : Math.min(t.l, s.l), x2 = t.stage ? 100 : Math.max(t.l + t.w, s.l + s.w);
        const cur = seenH.get(k);
        seenH.set(k, { kind: t.stage ? 'stage-h' : 'h', y: tv, x1: Math.min(x1, cur?.x1 ?? x1), x2: Math.max(x2, cur?.x2 ?? x2) });
      }
    }
    guides.push(...seenV.values(), ...seenH.values());
    return { dx, dy, guides };
  }

  drawGuides(guides) {
    const stage = document.getElementById('stage');
    let host = stage?.querySelector(':scope > .lp-guides');
    if (!guides.length) { host?.remove(); return; }
    if (!host) { host = document.createElement('div'); host.className = 'lp-guides'; stage.appendChild(host); }
    host.innerHTML = '';
    for (const g of guides) {
      const d = document.createElement('div');
      d.className = 'lp-guide lp-guide--' + g.kind;
      if (g.kind === 'v' || g.kind === 'stage-v') Object.assign(d.style, { left: g.x + '%', top: g.y1 + '%', height: (g.y2 - g.y1) + '%' });
      else if (g.kind === 'h' || g.kind === 'stage-h') Object.assign(d.style, { top: g.y + '%', left: g.x1 + '%', width: (g.x2 - g.x1) + '%' });
      else if (g.kind === 'gap-h') Object.assign(d.style, { top: g.y + '%', left: g.x1 + '%', width: (g.x2 - g.x1) + '%' });
      else if (g.kind === 'gap-v') Object.assign(d.style, { left: g.x + '%', top: g.y1 + '%', height: (g.y2 - g.y1) + '%' });
      if (g.label) { const lb = document.createElement('span'); lb.textContent = g.label; d.appendChild(lb); }
      host.appendChild(d);
    }
  }

  // ─── Legacy elements (elements-array slides) ───────────────────────────────

  makeLegacyDraggable(el, def, slideId) {
    el._lpDef = def; el._lpSlideId = slideId;
    const DRAG_THRESHOLD = 5;
    el.addEventListener('mousedown', e => {
      // Button elements drag like anything else in the editor (their actions never run here).
      if (def.type !== 'button' && !def._choices && e.target.closest('button')) return;
      // While editing text, let clicks place the caret / select text instead of dragging.
      if (el.isContentEditable || e.target.closest('[contenteditable="true"]')) { e.stopPropagation(); return; }
      e.preventDefault();
      e.stopPropagation();

      // Shift / Ctrl-click: add or remove this element from the multi-selection.
      if (e.shiftKey || e.ctrlKey || e.metaKey) { this.toggleMultiSel(el, def, slideId); return; }
      def._prep?.();
      if (this.multiSel?.has(el)) for (const gd of this.multiSel.values()) gd._prep?.();

      // Dragging one of several selected elements moves them all together.
      const group = (this.multiSel && this.multiSel.size > 1 && this.multiSel.has(el))
        ? [...this.multiSel.entries()].filter(([g]) => g.isConnected)
            .map(([g, gd]) => ({ el: g, def: gd, l: parseFloat(g.style.left), t: parseFloat(g.style.top) }))
        : null;

      const stage  = document.getElementById('stage');
      const sRect  = stage.getBoundingClientRect();
      const startL = parseFloat(el.style.left);
      const startT = parseFloat(el.style.top);
      const startX = e.clientX;
      const startY = e.clientY;
      let moved    = false;
      // Smart guides: the dragged box (visual rect, in % of the slide) and what it can line up with.
      const toPct = r => ({ l: (r.left - sRect.left) / sRect.width * 100, t: (r.top - sRect.top) / sRect.height * 100,
                            w: r.width / sRect.width * 100, h: r.height / sRect.height * 100 });
      const movers = (group || [{ el, l: startL, t: startT }]);
      const startBox = (() => {
        const rs = movers.map(g => g.el.getBoundingClientRect());
        const l = Math.min(...rs.map(r => r.left)), t = Math.min(...rs.map(r => r.top));
        const rr = Math.max(...rs.map(r => r.right)), b = Math.max(...rs.map(r => r.bottom));
        return toPct({ left: l, top: t, width: rr - l, height: b - t });
      })();
      // style.left/top vs. where the box actually is (centered elements, groups).
      const offL = startBox.l - startL, offT = startBox.t - startT;
      const targets = this.collectSnapTargets(movers.map(g => g.el), toPct);

      const onMove = ev => {
        const dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (!moved) {
          if (Math.sqrt(dx * dx + dy * dy) <= DRAG_THRESHOLD) return;
          moved = true;
          this.pushUndo();
          for (const g of (group || [{ el }])) {
            gsap.killTweensOf(g.el);
            gsap.set(g.el, { opacity: 1, x: 0, y: 0, scale: 1 });
            g.el.classList.add('layout-dragging');
          }
        }
        if (group) {
          // Keep the whole group on the slide: limit the move by the members nearest each edge.
          let ddx = (dx / sRect.width) * 100, ddy = (dy / sRect.height) * 100;
          const minL = Math.min(...group.map(g => g.l)), maxL = Math.max(...group.map(g => g.l));
          const minT = Math.min(...group.map(g => g.t)), maxT = Math.max(...group.map(g => g.t));
          const clampX = v => Math.max(-minL, Math.min(98 - maxL, v));
          const clampY = v => Math.max(-minT, Math.min(98 - maxT, v));
          ddx = clampX(ddx); ddy = clampY(ddy);
          const snap = ev.altKey ? null : this.snapBox({ ...startBox, l: startBox.l + ddx, t: startBox.t + ddy }, targets, sRect);
          if (snap) { ddx = clampX(ddx + snap.dx); ddy = clampY(ddy + snap.dy); }
          this.drawGuides(snap?.guides || []);
          for (const g of group) {
            g.el.style.left = (g.l + ddx).toFixed(2) + '%';
            g.el.style.top  = (g.t + ddy).toFixed(2) + '%';
          }
          this.showLegacyInfo(group.length + ' selected', parseFloat(el.style.left), parseFloat(el.style.top));
          return;
        }
        let nx = Math.max(0, Math.min(98, startL + (dx / sRect.width)  * 100));
        let ny = Math.max(0, Math.min(98, startT + (dy / sRect.height) * 100));
        const snap = ev.altKey ? null : this.snapBox({ ...startBox, l: nx + offL, t: ny + offT }, targets, sRect);
        if (snap) { nx = Math.max(0, Math.min(98, nx + snap.dx)); ny = Math.max(0, Math.min(98, ny + snap.dy)); }
        this.drawGuides(snap?.guides || []);
        el.style.left = nx.toFixed(2) + '%';
        el.style.top  = ny.toFixed(2) + '%';
        this.showLegacyInfo(def.id || def.type, nx, ny);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        this.drawGuides([]);
        el.classList.remove('layout-dragging');
        if (!moved) { this.clearMultiSel(); this.selectLegacyEl(el, def, slideId); return; }
        if (group) {
          const slide = this.engine.slideMap[slideId];
          for (const g of group) {
            g.el.classList.remove('layout-dragging');
            const gx = Math.round(parseFloat(g.el.style.left) * 10) / 10;
            const gy = Math.round(parseFloat(g.el.style.top)  * 10) / 10;
            if (g.def._choices) { g.def._save(gx, gy); continue; }
            const d = (slide?.elements || []).find(x => x === g.def || (g.def.id && x.id === g.def.id));
            if (d) { d.x = gx; d.y = gy; if (d !== g.def) { g.def.x = gx; g.def.y = gy; } }
          }
          if (slide?.elements) this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
          this.updateModCount();
          return;
        }
        const nx = Math.round(parseFloat(el.style.left) * 10) / 10;
        const ny = Math.round(parseFloat(el.style.top)  * 10) / 10;
        if (def._choices) { def._save(nx, ny); this.updateModCount(); return; }
        // Write the new position into the slide's element list itself, so it is a real,
        // saveable change (an old '_el_' side-key was ignored by the player and the save).
        const slide = this.engine.slideMap[slideId];
        const elDef = (slide?.elements || []).find(d => d === def || (def.id && d.id === def.id));
        if (elDef) {
          elDef.x = nx; elDef.y = ny;
          if (elDef !== def) { def.x = nx; def.y = ny; }
          this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
        }
        this.updateModCount();
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    // Resize handle for text boxes and bubbles: drag the corner to change
    // width and height. Saved as w/h (percent of the stage) on the element.
    let sizeHandle = null;
    if (def.type === 'text' || def.type === 'typewriter') {
      sizeHandle = document.createElement('div');
      sizeHandle.className = 'layout-resize-handle layout-resize-handle--el';
      sizeHandle.title = 'Drag to resize';
      sizeHandle.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
        this.pushUndo();
        gsap.killTweensOf(el);
        gsap.set(el, { opacity: 1, x: 0, y: 0, scale: 1 });
        const stage  = document.getElementById('stage');
        const sRect  = stage.getBoundingClientRect();
        const eRect  = el.getBoundingClientRect();
        const startX = e.clientX, startY = e.clientY;
        const startW = eRect.width, startH = eRect.height;
        el.classList.add('layout-dragging');
        this.selectLegacyEl(el, def, slideId);

        const onMove = ev => {
          const w = Math.max(30, startW + (ev.clientX - startX));
          const h = Math.max(16, startH + (ev.clientY - startY));
          el.style.width  = ((w / sRect.width)  * 100).toFixed(1) + '%';
          el.style.height = ((h / sRect.height) * 100).toFixed(1) + '%';
        };
        const onUp = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup',   onUp);
          el.classList.remove('layout-dragging');
          const w = Math.round(parseFloat(el.style.width)  * 10) / 10;
          const h = Math.round(parseFloat(el.style.height) * 10) / 10;
          const slide = this.engine.slideMap[slideId];
          const elDef = (slide?.elements || []).find(d => d === def || (def.id && d.id === def.id));
          if (elDef) {
            elDef.w = w; elDef.h = h;
            if (elDef !== def) { def.w = w; def.h = h; }
            this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
          }
          this.updateModCount();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup',   onUp);
      });
      el.appendChild(sizeHandle);
    }

    if (def.type === 'text') {
      el.addEventListener('dblclick', e => {
        e.stopPropagation();
        e.preventDefault();
        if (el.contentEditable === 'true') return;
        // Keep the resize handle out of the text being edited.
        if (sizeHandle?.parentNode === el) el.removeChild(sizeHandle);
        const origHTML = el.innerHTML;
        const isRich = /<[a-z]/i.test(def.content || '');
        el.contentEditable = 'true';
        el.classList.add('layout-editing');
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);

        let cancelled = false;
        const onKey = ev => {
          if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); el.blur(); }
          if (ev.key === 'Escape') { cancelled = true; el.blur(); }
        };
        const commit = () => {
          el.removeEventListener('keydown', onKey);
          el.contentEditable = 'false';
          el.classList.remove('layout-editing');
          window.getSelection()?.removeAllRanges();
          queueMicrotask(() => { if (sizeHandle && sizeHandle.parentNode !== el) el.appendChild(sizeHandle); });
          if (cancelled || el.innerHTML === origHTML) { el.innerHTML = origHTML; return; }
          // Rich content (bold, spans, line breaks) keeps its markup; plain text stays plain.
          const newContent = isRich ? el.innerHTML.replace(/(<br\s*\/?>)+$/i, '').trim() : el.innerText.trim();
          if (!newContent) { el.innerHTML = origHTML; return; }
          if (!isRich) el.textContent = newContent;
          const slide = this.engine.slideMap[slideId];
          if (slide) {
            const elDef = (slide.elements || []).find(d => d.id === def.id);
            if (elDef) {
              this.pushUndo?.();
              elDef.content = newContent;
              def.content = newContent;
              this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
            }
          }
        };
        el.addEventListener('blur', commit, { once: true });
        el.addEventListener('keydown', onKey);
      });
    }
  }

  // ─── Line choices (the group of lines to pick from) ───────────────────────

  /** The choice lines on a slide move as one object. Their spot is saved as
   *  the slide's choicesAt {x, y, w} (percent of the slide). */
  makeChoicesDraggable(wrap, slide) {
    const slideId = slide.id;
    const stageRect = () => document.getElementById('stage').getBoundingClientRect();
    const proxy = {
      id: 'Line choices', type: 'choices', _choices: true,
      // A group without a saved spot is centered by a transform; pin it to
      // left/top percentages first so it can be dragged.
      _prep: () => {
        if (wrap.style.left && wrap.classList.contains('choices-at')) return;
        gsap.killTweensOf(wrap);
        gsap.set(wrap, { opacity: 1, y: 0 });
        const s = stageRect(), r = wrap.getBoundingClientRect();
        gsap.set(wrap, { xPercent: 0, x: 0 });
        wrap.classList.add('choices-at');
        wrap.style.left   = ((r.left - s.left) / s.width  * 100).toFixed(1) + '%';
        wrap.style.top    = ((r.top  - s.top)  / s.height * 100).toFixed(1) + '%';
        wrap.style.bottom = 'auto';
        wrap.style.width  = (r.width / s.width * 100).toFixed(1) + '%';
      },
      _save: (x, y) => {
        const live = this.engine.slideMap[slideId] || slide;
        const w = live.choicesAt?.w ?? Math.round(parseFloat(wrap.style.width) * 10) / 10;
        this.saveMod(slideId, 'choicesAt', { x, y, w });
      },
    };
    wrap.title = 'Line choices · drag to move · Shift-click to add to a selection';
    this.makeLegacyDraggable(wrap, proxy, slideId);
  }

  // ─── Multi-select (several slide elements at once) ────────────────────────

  toggleMultiSel(el, def, slideId) {
    if (!this.multiSel) this.multiSel = new Map();
    // Start from whatever single element was already selected.
    if (!this.multiSel.size && this.selectedLegacyEl && this.selectedLegacyEl !== el && this.selectedLegacyEl.isConnected) {
      this.multiSel.set(this.selectedLegacyEl, this.selectedLegacyDef);
      this.selectedLegacyEl.classList.add('lp-multi-selected');
    }
    if (this.multiSel.has(el)) { this.multiSel.delete(el); el.classList.remove('lp-multi-selected', 'lp-el-selected'); }
    else { this.multiSel.set(el, def); el.classList.add('lp-multi-selected'); }
    this.announceMultiSel();
  }

  clearMultiSel() {
    if (!this.multiSel?.size) return;
    for (const g of this.multiSel.keys()) g.classList.remove('lp-multi-selected');
    this.multiSel.clear();
  }

  announceMultiSel() {
    const n = this.multiSel?.size || 0;
    if (n > 1) this.setSaveStatus?.(n + ' selected: drag any of them to move together');
  }

  startMarquee(e) {
    if (e.button !== 0) return;
    if (!document.body.classList.contains('layout-mode')) return;
    if (e.target.closest('.slide-element, .legacy-choices, [data-editable], [data-editable-text], [data-editable-btn], [data-overlay-id], [data-hotspot-id], button, input, textarea, select, .layout-resize-handle, [contenteditable="true"]')) return;
    const stage = document.getElementById('stage');
    const sRect = stage.getBoundingClientRect();
    const x0 = e.clientX, y0 = e.clientY;
    let box = null;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;

    const onMove = ev => {
      if (!box) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        box = document.createElement('div');
        box.className = 'lp-marquee';
        stage.appendChild(box);
      }
      const l = Math.min(x0, ev.clientX), t = Math.min(y0, ev.clientY);
      const r = Math.max(x0, ev.clientX), b = Math.max(y0, ev.clientY);
      box.style.left   = ((l - sRect.left) / sRect.width  * 100) + '%';
      box.style.top    = ((t - sRect.top)  / sRect.height * 100) + '%';
      box.style.width  = ((r - l) / sRect.width  * 100) + '%';
      box.style.height = ((b - t) / sRect.height * 100) + '%';
      box._r = { l, t, r, b };
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
      if (!box) return;
      const sel = box._r; box.remove();
      this.justMarqueed = true;
      setTimeout(() => { this.justMarqueed = false; }, 0);
      if (!sel) return;
      if (!additive) this.clearMultiSel();
      if (!this.multiSel) this.multiSel = new Map();
      for (const g of document.querySelectorAll('#stage .slide-element, #stage .legacy-choices')) {
        if (!g._lpDef) continue;
        const k = g.getBoundingClientRect();
        if (k.width === 0 && k.height === 0) continue;
        const hit = k.left < sel.r && k.right > sel.l && k.top < sel.b && k.bottom > sel.t;
        if (hit && !this.multiSel.has(g)) { this.multiSel.set(g, g._lpDef); g.classList.add('lp-multi-selected'); }
      }
      if (this.multiSel.size === 1) {
        const [[g, d]] = [...this.multiSel.entries()];
        this.clearMultiSel();
        this.selectLegacyEl(g, d, g._lpSlideId);
      } else {
        this.announceMultiSel();
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);
  }

  selectLegacyEl(el, def, slideId) {
    if (this.selectedLegacyEl && this.selectedLegacyEl !== el) {
      this.selectedLegacyEl.classList.remove('lp-el-selected');
    }
    if (this.selectedDraggableEl) {
      this.selectedDraggableEl.classList.remove('lp-el-selected');
      this.selectedDraggableEl = null;
      this.selectedDraggableSlide = null;
    }
    this.selectedLegacyEl = el;
    this.selectedLegacyDef = def;
    this.selectedLegacySlideId = slideId;
    el.classList.add('lp-el-selected');
    // Text boxes get the Font controls (alignment, size, color, bold…).
    if (def.type === 'text' || def.type === 'typewriter') {
      if (this.selectedTextEl && this.selectedTextEl !== el) this.selectedTextEl.classList.remove('lp-tc-selected');
      el.dataset.legacyText = '1';
      this.selectedTextEl = el;
      this.selectedTextSlide = this.engine.slideMap[slideId];
      this.refreshTextControls();
    } else if (this.selectedTextEl?.dataset.legacyText) {
      this.hideTextControls();
    }
    document.getElementById('lp-overlay-opts')?.classList.add('hidden');

    const panel = document.getElementById('lp-element-opts');
    if (panel) {
      panel.classList.remove('hidden');
      document.getElementById('eo-el-name').textContent = def.id || def.type;
      const enterSel = document.getElementById('eo-enter');
      if (enterSel) enterSel.value = def.enter ?? 'fade';
      const delayIn = document.getElementById('eo-delay');
      if (delayIn) delayIn.value = def.delay ?? 0;
    }
  }

  // ─── Text editing ──────────────────────────────────────────────────────────

  // Called from the global keydown handler. If the learner-designer has
  // highlighted text on the stage (drag-select) without entering edit mode,
  // Delete/Backspace/typing should edit that text. Returns true if handled.
  editHighlightedText(e) {
    const isDel = e.key === 'Delete' || e.key === 'Backspace';
    const isChar = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isDel && !isChar) return false;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    const stage = document.getElementById('stage');
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    if (!stage || !startEl || !stage.contains(startEl) || !stage.contains(range.endContainer)) return false;
    const host = startEl.closest('[data-editable-text], .overlay-block, [data-overlay-id], .slide-element');
    if (!host) return false;
    e.preventDefault();
    const saved = range.cloneRange();
    // Every editable text on the stage enters edit mode on double-click.
    startEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
    const ed = document.activeElement;
    if (!ed || !ed.isContentEditable || !ed.contains(saved.startContainer) || !ed.contains(saved.endContainer)) {
      // Couldn't edit this text (or the highlight spans two boxes): leave everything as it was.
      return true;
    }
    sel.removeAllRanges(); sel.addRange(saved);
    if (isDel) document.execCommand(e.key === 'Delete' ? 'forwardDelete' : 'delete');
    else document.execCommand('insertText', false, e.key);
    return true;
  }

  makeTextEditable(el, slide) {
    el.title = 'Click to select · Double-click to edit';

    el.addEventListener('click', e => {
      e.stopPropagation();
      if (el.contentEditable !== 'true') this.selectTextEl(el, slide);
    });

    el.addEventListener('dblclick', e => {
      e.stopPropagation();
      e.preventDefault();
      if (el.contentEditable === 'true') return;

      const origText = el.textContent;
      el.contentEditable = 'true';
      el.classList.add('layout-editing');
      el.focus();

      const range = document.createRange();
      range.selectNodeContents(el);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);

      let done = false;

      const commit = () => {
        if (done) return;
        done = true;
        el.removeEventListener('blur', commit);
        el.contentEditable = 'false';
        el.classList.remove('layout-editing');
        const newText = el.innerText.trim();
        el.textContent = newText || origText;
        if (newText && newText !== origText) {
          this.saveMod(slide.id, el.dataset.editableText, newText);
        }
        // Re-apply text styles (textContent wipes inline style on some browsers)
        this.reapplyTextStyle(el, slide);
      };

      const revert = () => {
        if (done) return;
        done = true;
        el.removeEventListener('blur', commit);
        el.contentEditable = 'false';
        el.classList.remove('layout-editing');
        el.textContent = origText;
        this.reapplyTextStyle(el, slide);
      };

      el.addEventListener('blur', commit);

      el.addEventListener('keydown', function onKey(ke) {
        if (ke.key === 'Enter' && !ke.shiftKey) {
          ke.preventDefault();
          el.removeEventListener('keydown', onKey);
          el.blur();
        }
        if (ke.key === 'Escape') {
          ke.preventDefault();
          el.removeEventListener('keydown', onKey);
          revert();
        }
      });
    });
  }

  reapplyTextStyle(el, slide) {
    const textProp = el.dataset.blockId
      ? `_ov_${el.dataset.overlayId}|${el.dataset.blockId}`
      : (el.dataset.editableText || ('_ov_' + el.dataset.overlayId));
    const styles = this.mods[slide.id]?.['_textStyles']?.[textProp];
    if (styles) Object.assign(el.style, styles);
  }

  // ─── Text controls ─────────────────────────────────────────────────────────

  selectTextEl(el, slide) {
    if (this.selectedTextEl) this.selectedTextEl.classList.remove('lp-tc-selected');
    this.selectedTextEl = el;
    this.selectedTextSlide = slide;
    el.classList.add('lp-tc-selected');
    this.refreshTextControls();
    // Also show the Appears panel for the parent container (card, bubble, etc.)
    const parentDraggable = el.closest('[data-editable]');
    if (parentDraggable) this.selectDraggable(parentDraggable, slide);
  }

  hideTextControls() {
    if (this.selectedTextEl) this.selectedTextEl.classList.remove('lp-tc-selected');
    this.selectedTextEl = null;
    this.selectedTextSlide = null;
    document.getElementById('lp-text-controls')?.classList.add('hidden');
  }

  refreshTextControls() {
    const el = this.selectedTextEl;
    const slide = this.selectedTextSlide;
    const panel = document.getElementById('lp-text-controls');
    if (!panel || !el || !slide) return;

    panel.classList.remove('hidden');

    const textProp = el.dataset.blockId
      ? `_ov_${el.dataset.overlayId}|${el.dataset.blockId}`
      : (el.dataset.editableText || ('_ov_' + el.dataset.overlayId));
    const name = document.getElementById('tc-el-name');
    if (name) name.textContent = el.dataset.editableText || (el.dataset.blockId ? el.dataset.blockId : el.dataset.overlayId) || '';

    const labelInput = document.getElementById('tc-label-input');
    if (labelInput) labelInput.value = el.textContent || '';

    const saved = el.dataset.legacyText
      ? ((slide.elements || []).find(d => d.id === this.selectedLegacyDef?.id)?.textStyle || {})
      : (this.mods[slide.id]?.['_textStyles']?.[textProp] || {});
    const cs = getComputedStyle(el);

    const isBold      = saved.fontWeight === 'bold'   || (saved.fontWeight      == null && parseInt(cs.fontWeight) >= 700);
    const isItalic    = saved.fontStyle  === 'italic'  || (saved.fontStyle       == null && cs.fontStyle === 'italic');
    const isUnderline = (saved.textDecoration || '').includes('underline') ||
                        (saved.textDecoration == null && (cs.textDecorationLine || '').includes('underline'));
    const align  = saved.textAlign || cs.textAlign || 'left';
    const fsPx   = Math.round(parseFloat(saved.fontSize || cs.fontSize) || 16);
    const color  = saved.color || '';

    this.tcSetActive('tc-bold',      isBold);
    this.tcSetActive('tc-italic',    isItalic);
    this.tcSetActive('tc-underline', isUnderline);
    this.tcSetActive('tc-left',      align === 'left'  || align === 'start');
    this.tcSetActive('tc-center',    align === 'center');
    this.tcSetActive('tc-right',     align === 'right' || align === 'end');

    const sizeInput = document.getElementById('tc-size');
    if (sizeInput) sizeInput.value = fsPx;

    // Color swatches
    document.querySelectorAll('.tc-swatch[data-color]').forEach(btn => {
      btn.classList.toggle('tc-active', color.toLowerCase() === btn.dataset.color.toLowerCase());
    });
    const customPicker = document.getElementById('tc-color-custom');
    if (customPicker && color && !document.querySelector(`.tc-swatch[data-color="${color}"]`)) {
      customPicker.value = color;
    }
  }

  tcSetActive(id, active) {
    document.getElementById(id)?.classList.toggle('tc-active', active);
  }

  toggleTextProp(cssProp, onVal, offVal, isActiveFromComputed) {
    const el    = this.selectedTextEl;
    const slide = this.selectedTextSlide;
    if (!el || !slide) return;
    const saved   = this.mods[slide.id]?.['_textStyles']?.[el.dataset.editableText] || {};
    const cs      = getComputedStyle(el);
    const isActive = saved[cssProp] === onVal || (saved[cssProp] == null && isActiveFromComputed(cs));
    this.saveTextStyle(cssProp, isActive ? offVal : onVal);
  }

  saveTextStyle(cssProp, val) {
    const el    = this.selectedTextEl;
    const slide = this.selectedTextSlide;
    if (!el || !slide) return;

    // Text boxes placed directly on a slide (elements list): the style lives
    // on the element itself as textStyle, so it saves with the module.
    if (el.dataset.legacyText && this.selectedLegacyEl === el) {
      const def   = this.selectedLegacyDef;
      const elDef = (slide.elements || []).find(d => d === def || (def?.id && d.id === def.id));
      if (!elDef) return;
      this.pushUndo();
      elDef.textStyle = { ...(elDef.textStyle || {}), [cssProp]: val };
      if (def !== elDef) def.textStyle = { ...elDef.textStyle };
      el.style[cssProp] = val;
      this.saveMod(slide.id, 'elements', JSON.parse(JSON.stringify(slide.elements)));
      this.updateModCount();
      this.refreshTextControls();
      return;
    }

    this.pushUndo();

    const textProp = el.dataset.blockId
      ? `_ov_${el.dataset.overlayId}|${el.dataset.blockId}`
      : (el.dataset.editableText || ('_ov_' + el.dataset.overlayId));

    el.style[cssProp] = val;

    if (!this.mods[slide.id]) this.mods[slide.id] = {};
    if (!this.mods[slide.id]['_textStyles']) this.mods[slide.id]['_textStyles'] = {};
    if (!this.mods[slide.id]['_textStyles'][textProp]) this.mods[slide.id]['_textStyles'][textProp] = {};
    this.mods[slide.id]['_textStyles'][textProp][cssProp] = val;

    const sSlide = this.engine.slideMap[slide.id];
    if (sSlide) {
      if (!sSlide['_textStyles']) sSlide['_textStyles'] = {};
      if (!sSlide['_textStyles'][textProp]) sSlide['_textStyles'][textProp] = {};
      sSlide['_textStyles'][textProp][cssProp] = val;
    }

    this.persist();
    this.updateModCount();
    this.refreshTextControls();
  }

  // ─── Undo / Redo ───────────────────────────────────────────────────────────

  // Undo records the WHOLE editor state (the module, the override layer and
  // the baseline), so every kind of change is undoable: object edits, text,
  // triggers, layers, and slide-level actions (add, duplicate, delete, move,
  // rename). A change is noticed by comparing state after each user action
  // (pointer up, change, blur, keys) and on a short poll, so tools that forget
  // to call pushUndo() are still covered.
  undoState() {
    return JSON.stringify({ m: this.engine.module, mods: this.mods, o: this.originalSlideData });
  }

  initUndoWatch() {
    this.lastState = this.undoState();
    const soon = () => { clearTimeout(this._cpT); this._cpT = setTimeout(() => this.checkpoint(), 0); };
    const later = () => { clearTimeout(this._cpT); this._cpT = setTimeout(() => this.checkpoint(), 700); };
    for (const t of ['pointerup', 'change', 'focusout', 'drop']) document.addEventListener(t, soon, true);
    for (const t of ['keyup', 'input']) document.addEventListener(t, later, true);
    setInterval(() => { if (!this._restoring) this.checkpoint(); }, 1500);
  }

  /** Commit any change since the last recorded state as one undo step. */
  checkpoint() {
    if (this._restoring || this.lastState === undefined) return;
    const cur = this.undoState();
    if (cur === this.lastState) return;
    this.undoStack.push(this.lastState);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.lastState = cur;
    this.updateUndoButtons();
  }

  // Tools call this just before they change something; it closes off any
  // pending change so the next one becomes its own undo step.
  pushUndo() {
    if (this.lastState === undefined) this.lastState = this.undoState();
    this.checkpoint();
  }

  undo() {
    this.checkpoint();
    if (!this.undoStack.length) return;
    this.redoStack.push(this.lastState);
    this.lastState = this.undoStack.pop();
    this.restoreState(this.lastState);
  }

  redo() {
    this.checkpoint();
    if (!this.redoStack.length) return;
    this.undoStack.push(this.lastState);
    this.lastState = this.redoStack.pop();
    this.restoreState(this.lastState);
  }

  restoreState(json) {
    this._restoring = true;
    try {
      const { m, mods, o } = JSON.parse(json);
      const eng = this.engine, mod = eng.module;
      const curId = this.currentSlide?.id;
      const curIdx = mod.slides.findIndex(s => s.id === curId);
      const before = new Set(mod.slides.map(s => s.id));
      for (const k of Object.keys(mod)) delete mod[k];
      Object.assign(mod, m);
      for (const k of Object.keys(eng.slideMap)) delete eng.slideMap[k];
      for (const sl of mod.slides) eng.slideMap[sl.id] = sl;
      this.mods = mods || {};
      this.originalSlideData = o || {};
      this.persist();
      this.updateModCount();
      this.updateUndoButtons();
      // Land on a slide that came back (undoing a delete), else stay put.
      const revived = mod.slides.find(s => !before.has(s.id))?.id;
      const target = revived || (eng.slideMap[curId] ? curId : mod.slides[Math.max(0, Math.min(curIdx, mod.slides.length - 1))]?.id);
      if (target) eng.goTo(target, { skipHistory: true });
      window._studio?.refreshAll?.();
    } finally {
      this._restoring = false;
    }
  }

  afterUndoRedo() {
    for (const slideId of Object.keys(this.engine.slideMap)) {
      this.rebuildSlideInEngine(slideId);
    }
    this.persist();
    this.updateModCount();
    this.updateUndoButtons();
    if (this.currentSlide) this.engine.renderSlide(this.currentSlide);
  }

  rebuildSlideInEngine(slideId) {
    const slide = this.engine.slideMap[slideId];
    const orig  = this.originalSlideData[slideId];
    if (!slide || !orig) return;

    const fresh = JSON.parse(JSON.stringify(orig));
    for (const key of Object.keys(slide)) {
      if (Object.prototype.hasOwnProperty.call(fresh, key)) slide[key] = fresh[key];
      else delete slide[key];
    }
    for (const key of Object.keys(fresh)) {
      if (!Object.prototype.hasOwnProperty.call(slide, key)) slide[key] = fresh[key];
    }

    const mods = this.mods[slideId];
    if (!mods) return;
    for (const [prop, val] of Object.entries(mods)) {
      const v = JSON.parse(JSON.stringify(val));
      if (prop.startsWith('_')) {
        slide[prop] = v;
      } else if (
        v !== null && typeof v === 'object' && !Array.isArray(v) &&
        slide[prop] !== null && typeof slide[prop] === 'object' && !Array.isArray(slide[prop])
      ) {
        this._deepMerge(slide[prop], v);
      } else {
        this.setDeep(slide, prop, v);
      }
    }
  }

  _deepMerge(target, source) {
    for (const [k, v] of Object.entries(source)) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v) &&
          target[k] !== null && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        this._deepMerge(target[k], v);
      } else {
        target[k] = v;
      }
    }
  }

  updateUndoButtons() {
    const u = document.getElementById('layout-undo');
    const r = document.getElementById('layout-redo');
    if (u) u.disabled = this.undoStack.length === 0;
    if (r) r.disabled = this.redoStack.length === 0;
  }

  // ─── Persistence ───────────────────────────────────────────────────────────

  // \u2500\u2500\u2500 Trigger authoring \u2500\u2500\u2500

  initTriggerPanel() {
    const host = document.getElementById('layout-panel');
    if (!host || document.getElementById('trigger-panel')) return;
    const panel = document.createElement('div');
    panel.id = 'trigger-panel';
    panel.innerHTML = '<h3>Triggers</h3><div id="trigger-list"></div>' +
      '<button id="trigger-add" style="width:100%;margin-top:4px">+ Add trigger</button>' +
      '<div id="trigger-editor" class="hidden"></div>';
    host.appendChild(panel);
    document.getElementById('trigger-add').addEventListener('click', () => {
      if (this.currentSlide) this.openTriggerEditor(this.currentSlide, -1);
    });
  }

  refreshTriggerPanel(slide) {
    const list = document.getElementById('trigger-list');
    if (!list) return;
    list.innerHTML = '';
    (slide.triggers || []).forEach((t, i) => {
      const row = document.createElement('div');
      row.className = 'trg-row';
      const summary = t.on + (t.on === 'afterDelay' ? ' (' + (t.delay ?? 1) + 's)' : '') +
        ' \u2192 ' + (t.do || []).map(a => a.action).join(', ');
      row.innerHTML = '<code title="' + summary.replace(/"/g, '&quot;') + '">' + summary + '</code>';
      const edit = document.createElement('button');
      edit.textContent = '\u270e';
      edit.addEventListener('click', () => this.openTriggerEditor(slide, i));
      const del = document.createElement('button');
      del.textContent = '\u00d7';
      del.addEventListener('click', () => {
        this.pushUndo();
        const triggers = (slide.triggers || []).filter((_, j) => j !== i);
        this.saveMod(slide.id, 'triggers', triggers);
        this.refreshTriggerPanel(slide);
      });
      row.appendChild(edit);
      row.appendChild(del);
      list.appendChild(row);
    });
    if (!(slide.triggers || []).length) {
      list.innerHTML = '<div class="trg-row"><code style="opacity:0.5">none</code></div>';
    }
  }

  /** Element ids on this slide that can receive click triggers. */
  triggerTargets(slide) {
    const ids = [];
    for (const h of slide.hotspots || []) if (h.id) ids.push(h.id);
    for (const o of slide.overlays || []) if (o.id) ids.push(o.id);
    for (const e of slide.elements || []) if (e.id) ids.push(e.id);
    return ids;
  }

  openTriggerEditor(slide, index) {
    const ed = document.getElementById('trigger-editor');
    if (!ed) return;
    ed.classList.remove('hidden');
    const existing = index >= 0 ? (slide.triggers || [])[index] : null;

    const events = ['timelineStart', 'afterDelay', 'correct', 'incorrect'];
    for (const id of this.triggerTargets(slide)) events.push('click:' + id);
    for (const l of slide.layers || []) events.push('layerShow:' + l.id);

    ed.innerHTML = '';
    const evSel = document.createElement('select');
    for (const ev of events) {
      const o = document.createElement('option');
      o.value = o.textContent = ev;
      evSel.appendChild(o);
    }
    if (existing) evSel.value = existing.on;
    ed.appendChild(evSel);

    const delayIn = document.createElement('input');
    delayIn.type = 'number';
    delayIn.step = '0.5';
    delayIn.placeholder = 'delay (seconds)';
    delayIn.value = existing?.delay ?? 1;
    delayIn.style.display = evSel.value === 'afterDelay' ? '' : 'none';
    evSel.addEventListener('change', () => {
      delayIn.style.display = evSel.value === 'afterDelay' ? '' : 'none';
    });
    ed.appendChild(delayIn);

    const actionsHost = document.createElement('div');
    ed.appendChild(actionsHost);

    const ACTIONS = ['set', 'adjust', 'toggle', 'score', 'goto', 'back', 'showLayer',
      'hideLayer', 'setState', 'playAudio', 'stopAudio', 'resetQuiz', 'complete'];
    const FIELDS = {
      set: ['var', 'value'], adjust: ['var', 'value'], toggle: ['var'],
      score: ['value'], goto: ['slide'], showLayer: ['layer'], hideLayer: ['layer'],
      setState: ['target', 'state'], playAudio: ['src'], complete: ['value'],
      back: [], stopAudio: [], resetQuiz: [],
    };

    const addActionRow = (action) => {
      const row = document.createElement('div');
      row.className = 'trg-action-row';
      const sel = document.createElement('select');
      for (const a of ACTIONS) {
        const o = document.createElement('option');
        o.value = o.textContent = a;
        sel.appendChild(o);
      }
      if (action) sel.value = action.action;
      row.appendChild(sel);

      const fieldsHost = document.createElement('div');
      row.appendChild(fieldsHost);

      const buildFields = () => {
        fieldsHost.innerHTML = '';
        for (const f of FIELDS[sel.value] || []) {
          let input;
          if (f === 'slide') {
            input = document.createElement('select');
            this.fillSlideOptions(input);
          } else if (f === 'layer') {
            input = document.createElement('select');
            for (const l of slide.layers || []) {
              const o = document.createElement('option');
              o.value = o.textContent = l.id;
              input.appendChild(o);
            }
          } else if (f === 'target') {
            input = document.createElement('select');
            for (const id of this.triggerTargets(slide)) {
              const o = document.createElement('option');
              o.value = o.textContent = id;
              input.appendChild(o);
            }
          } else {
            input = document.createElement('input');
            input.placeholder = f;
          }
          input.dataset.field = f;
          if (action && action[f] !== undefined) input.value = action[f];
          fieldsHost.appendChild(input);
        }
        // Optional single condition
        const condIn = document.createElement('input');
        condIn.placeholder = 'if: var op value (e.g. empathy >= 2)';
        condIn.dataset.field = '_cond';
        const c = action && action.if && action.if[0];
        if (c) condIn.value = c.var + ' ' + (c.op || '==') + ' ' + c.value;
        fieldsHost.appendChild(condIn);
      };
      sel.addEventListener('change', buildFields);
      buildFields();

      const rm = document.createElement('button');
      rm.textContent = 'remove action';
      rm.style.fontSize = '11px';
      rm.addEventListener('click', () => row.remove());
      row.appendChild(rm);
      actionsHost.appendChild(row);
    };

    for (const a of existing?.do || []) addActionRow(a);
    if (!existing) addActionRow(null);

    const addBtn = document.createElement('button');
    addBtn.textContent = '+ action';
    addBtn.style.width = '100%';
    addBtn.addEventListener('click', () => addActionRow(null));
    ed.appendChild(addBtn);

    const btns = document.createElement('div');
    btns.className = 'trg-btns';
    const save = document.createElement('button');
    save.className = 'trg-save';
    save.textContent = 'Save trigger';
    save.addEventListener('click', () => {
      const doList = [];
      for (const row of actionsHost.querySelectorAll('.trg-action-row')) {
        const a = { action: row.querySelector('select').value };
        for (const input of row.querySelectorAll('[data-field]')) {
          const f = input.dataset.field;
          if (!input.value) continue;
          if (f === '_cond') {
            const m = /^\s*(\S+)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(input.value);
            if (m) {
              const raw = m[3].trim();
              const num = Number(raw);
              a.if = [{ var: m[1], op: m[2], value: Number.isNaN(num) ? raw : num }];
            }
          } else {
            const num = Number(input.value);
            a[f] = (f === 'value' && !Number.isNaN(num) && input.value.trim() !== '') ? num : input.value;
          }
        }
        doList.push(a);
      }
      const trg = { on: evSel.value, do: doList };
      if (evSel.value === 'afterDelay') trg.delay = parseFloat(delayIn.value) || 1;

      this.pushUndo();
      const triggers = [...(slide.triggers || [])];
      if (index >= 0) triggers[index] = trg; else triggers.push(trg);
      this.saveMod(slide.id, 'triggers', triggers);
      ed.classList.add('hidden');
      this.refreshTriggerPanel(slide);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => ed.classList.add('hidden'));
    btns.appendChild(save);
    btns.appendChild(cancel);
    ed.appendChild(btns);
  }

  saveMod(slideId, prop, value) {
    if (!this.mods[slideId]) this.mods[slideId] = {};
    this.setDeep(this.mods[slideId], prop, value);
    const slide = this.engine.slideMap[slideId];
    if (slide) this.setDeep(slide, prop, value);
    this.persist();
    this.updateModCount();
  }

  mergePosMod(slideId, posKey, partial) {
    if (!this.mods[slideId]) this.mods[slideId] = {};
    if (!this.mods[slideId][posKey]) this.mods[slideId][posKey] = {};
    Object.assign(this.mods[slideId][posKey], partial);

    const slide = this.engine.slideMap[slideId];
    if (slide) {
      if (!slide[posKey]) slide[posKey] = {};
      Object.assign(slide[posKey], partial);
    }

    this.persist();
    this.updateModCount();
  }

  mergeBtnMod(slideId, btnKey, partial) {
    if (!this.mods[slideId]) this.mods[slideId] = {};
    if (!this.mods[slideId]['_btns']) this.mods[slideId]['_btns'] = {};
    if (!this.mods[slideId]['_btns'][btnKey]) this.mods[slideId]['_btns'][btnKey] = {};
    Object.assign(this.mods[slideId]['_btns'][btnKey], partial);

    const slide = this.engine.slideMap[slideId];
    if (slide) {
      if (!slide['_btns']) slide['_btns'] = {};
      if (!slide['_btns'][btnKey]) slide['_btns'][btnKey] = {};
      Object.assign(slide['_btns'][btnKey], partial);
    }

    this.persist();
    this.updateModCount();
  }

  persist() {
    try { localStorage.setItem('hlm_layout', JSON.stringify(this.mods)); } catch(e) {}
  }

  loadFromStorage() {
    try {
      const s = localStorage.getItem('hlm_layout');
      return s ? JSON.parse(s) : {};
    } catch(e) { return {}; }
  }

  // ─── Play from here (preview) ──────────────────────────────────────────────

  /** Open the player at the current slide in a reusable preview tab. The
   *  module as currently edited (including unexported changes) is handed
   *  over through localStorage, so the preview matches what you see here. */
  playFromHere() {
    const id = this.currentSlide?.id;
    if (!id) return;
    try {
      localStorage.setItem('hlm_preview_module', JSON.stringify(this.engine.module));
    } catch (e) {
      console.warn('Preview: could not stash edited module, playing saved module.json', e);
    }
    const url = `${location.pathname}?preview=1&slide=${encodeURIComponent(id)}`;
    const win = window.open(url, 'hlm-preview');
    win?.focus();
  }

  // ─── Save to disk ──────────────────────────────────────────────────────────

  hasUnsaved() {
    try { return JSON.stringify(this.engine.module) !== this.savedJSON; }
    catch { return true; }
  }

  async fetchDiskVersion() {
    try {
      const r = await fetch(`/api/version?file=${encodeURIComponent(this.moduleFile)}`, { cache: 'no-store' });
      const j = await r.json();
      return j.ok ? j.version : null;
    } catch { return null; }
  }

  /** Reload onto the newer file if it changed on disk and nothing here is unsaved. */
  async checkDiskVersion() {
    if (this.saving || !this.diskVersion) return;
    const v = await this.fetchDiskVersion();
    if (!v || v === this.diskVersion || this.saving) return;
    if (!this.hasUnsaved()) {
      const p = new URLSearchParams(location.search);
      p.set('layout', '');
      if (this.currentSlide?.id) p.set('slide', this.currentSlide.id);
      location.href = `${location.pathname}?${p.toString().replace('layout=&', 'layout&').replace(/layout=$/, 'layout')}`;
      return;
    }
    if (!this.staleWarned) {
      this.staleWarned = true;
      this.setSaveStatus(
        `${this.moduleFile} was changed outside this tab. Your edits are kept in this browser: reload this page to apply them to the new version, then save.`, true);
    }
  }

  /** Write the module as edited straight to module.json via serve.py's
   *  /api/save. On success the saved file becomes the new baseline: the
   *  localStorage edit layer is emptied (it's all in the file now) and the
   *  undo history restarts from here. If the server can't save (e.g. a plain
   *  http.server), fall back to downloading a copy. */
  async saveToDisk() {
    if (this.saving) return;
    const btn = document.getElementById('layout-save');
    const setBtn = (text, cls) => {
      if (!btn) return;
      btn.textContent = text;
      btn.classList.remove('lp-save-ok', 'lp-save-err');
      if (cls) btn.classList.add(cls);
    };
    this.saving = true;
    setBtn('Saving…');
    // A null slide property means "removed in the editor": keep it out of the file.
    for (const s of this.engine.module.slides) {
      for (const k of Object.keys(s)) if (s[k] === null) delete s[k];
    }
    const snapshot = JSON.stringify(this.engine.module, null, 2);
    let res, info;
    try {
      res  = await fetch(`/api/save?file=${encodeURIComponent(this.moduleFile)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Base-Version': this.diskVersion || '' },
        body: snapshot,
      });
      info = await res.json().catch(() => ({}));
    } catch (e) {
      info = { error: e.message };
    }
    this.saving = false;

    if (res?.status === 409) {
      setBtn('Not saved: file changed', 'lp-save-err');
      this.setSaveStatus(
        `Not saved: ${this.moduleFile} was changed outside this tab (by Claude or another tab), and saving would erase that. ` +
        'Your edits are still kept in this browser. Reload this page to apply them to the new version, then save.', true);
      setTimeout(() => setBtn(`Save to ${this.moduleFile}`), 2500);
      return;
    }

    if (!res?.ok || !info.ok) {
      console.warn('Save to disk failed:', res?.status, info);
      setBtn('Not saved: downloading a copy', 'lp-save-err');
      this.setSaveStatus(
        res?.status === 501 || res?.status === 404
          ? 'Save needs serve.py running. Your edits are still kept in this browser. A copy was downloaded.'
          : `Save failed (${info.error || res?.status || 'no server'}). Your edits are still kept in this browser. A copy was downloaded.`,
        true);
      this.exportJSON();
      setTimeout(() => setBtn(`Save to ${this.moduleFile}`), 2500);
      return;
    }

    // New baseline = what was just written. Only rebaseline if nothing
    // changed while the request was in flight.
    if (JSON.stringify(this.engine.module, null, 2) === snapshot) {
      this.originalSlideData = {};
      for (const slide of this.engine.module.slides) {
        this.originalSlideData[slide.id] = JSON.parse(JSON.stringify(slide));
      }
      this.mods = {};
      this.persist();
      // Undo history survives a save; the saved state becomes the current step.
      this.lastState = this.undoState();
      this.updateUndoButtons();
    }
    this.savedJSON = JSON.stringify(JSON.parse(snapshot));
    if (info.version) { this.diskVersion = info.version; this.staleWarned = false; }
    setBtn('Saved ✓', 'lp-save-ok');
    setTimeout(() => setBtn(`Save to ${this.moduleFile}`), 1800);
    this.updateModCount();
    this.setSaveStatus(`Saved ${info.savedAt}${info.backup ? ' · previous version in .backups/' : ''}`);
  }

  setSaveStatus(text, isError = false) {
    const el = document.getElementById('layout-save-status');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('lp-save-status-err', isError);
  }

  // ─── Export ────────────────────────────────────────────────────────────────

  exportJSON() {
    const data = JSON.parse(JSON.stringify(this.engine.module));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a    = document.createElement('a');
    a.href     = URL.createObjectURL(blob);
    a.download = 'module.json';
    a.click();
    URL.revokeObjectURL(a.href);

    const btn = document.getElementById('layout-export');
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = 'Saved!';
      setTimeout(() => { btn.textContent = orig; }, 1800);
    }
  }

  // ─── Panel UI ──────────────────────────────────────────────────────────────

  showInfo(el, pxX, pxY, slideId, pxW) {
    const xPct = ((pxX / STAGE_W) * 100).toFixed(1);
    const yPct = ((pxY / STAGE_H) * 100).toFixed(1);
    const wPct = pxW != null
      ? ((pxW / STAGE_W) * 100).toFixed(1) + '%'
      : ((el.offsetWidth / STAGE_W) * 100).toFixed(1) + '%';
    const name = el.dataset.editable || el.dataset.editableText || '—';

    document.getElementById('layout-props').innerHTML = `
      <div class="lp-row"><span>Slide</span><code>${slideId}</code></div>
      <div class="lp-row"><span>Element</span><code>${name}</code></div>
      <div class="lp-row"><span>Left</span><code>${xPct}%</code></div>
      <div class="lp-row"><span>Top</span><code>${yPct}%</code></div>
      <div class="lp-row"><span>Width</span><code>${wPct}</code></div>
    `;
  }

  showLegacyInfo(id, x, y) {
    document.getElementById('layout-props').innerHTML = `
      <div class="lp-row"><span>Element</span><code>${id}</code></div>
      <div class="lp-row"><span>Left</span><code>${x.toFixed(1)}%</code></div>
      <div class="lp-row"><span>Top</span><code>${y.toFixed(1)}%</code></div>
    `;
  }

  updateModCount() {
    const el = document.getElementById('layout-mod-count');
    if (!el) return;
    const n = Object.values(this.mods).reduce((sum, m) => sum + Object.keys(m).length, 0);
    const unsaved = this.hasUnsaved();
    el.textContent = !unsaved ? 'All changes saved'
      : n > 0 ? `${n} unsaved change${n !== 1 ? 's' : ''}`
      : 'Unsaved changes';
    el.classList.toggle('lp-unsaved', unsaved);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  getScale() {
    const t = document.getElementById('stage')?.style.transform || '';
    return parseFloat(t.replace('scale(', '')) || 1;
  }

  setDeep(obj, path, value) {
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  // ─── Element options (click-to-select, enter animation, delay, reset) ───────

  selectDraggable(el, slide) {
    if (this.selectedDraggableEl && this.selectedDraggableEl !== el) {
      this.selectedDraggableEl.classList.remove('lp-el-selected');
    }
    // Clear stale overlay selection so saveElementEnter targets the right element
    if (this.selectedOverlayEl) {
      this.selectedOverlayEl.classList.remove('lp-overlay-selected');
      this.selectedOverlayEl = null;
      this.selectedOverlayData = null;
      this.selectedOverlaySlide = null;
    }
    this.selectedDraggableEl = el;
    this.selectedDraggableSlide = slide;
    el.classList.add('lp-el-selected');
    document.getElementById('lp-overlay-opts')?.classList.add('hidden');

    const ENTER_PROP = { char: 'characterEnter', bubble: 'bubbleEnter', card: 'cardEnter' };
    const DELAY_PROP = { char: 'charDelay',       bubble: 'bubbleDelay', card: 'cardDelay'  };
    const editable   = el.dataset.editable;
    const enterProp  = ENTER_PROP[editable];
    const panel = document.getElementById('lp-element-opts');
    if (!panel || !enterProp) return;
    panel.classList.remove('hidden');

    document.getElementById('eo-el-name').textContent = editable;
    const enterSel = document.getElementById('eo-enter');
    if (enterSel) {
      const DEFAULT_ENTER = {
        char:   'slide-right',
        bubble: 'slide-up',
        card:   slide.type === 'title' ? 'zoom-in' : slide.type === 'info' ? 'fade' : 'slide-up',
      };
      enterSel.value = slide[enterProp] ?? DEFAULT_ENTER[editable] ?? 'none';
    }
    const delayIn = document.getElementById('eo-delay');
    if (delayIn) delayIn.value = slide[DELAY_PROP[editable]] ?? 0;
  }

  saveElementEnter(val) {
    // Legacy elements (elements-array slides)
    if (this.selectedLegacyEl) {
      const def     = this.selectedLegacyDef;
      const slideId = this.selectedLegacySlideId;
      const slide   = this.engine.slideMap[slideId];
      if (!def || !slide) return;
      this.pushUndo();
      def.enter = val;
      const elDef = (slide.elements || []).find(d => d.id === def.id);
      if (elDef) elDef.enter = val;
      this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
      this.engine.renderSlide(slide);
      return;
    }
    // Overlay text elements
    if (this.selectedOverlayEl && this.selectedOverlaySlide) {
      const slide = this.selectedOverlaySlide;
      const ovId  = this.selectedOverlayEl.dataset.overlayId;
      const ov    = (slide.overlays || []).find(o => o.id === ovId);
      if (!ov) return;
      this.pushUndo();
      ov.enter = val;
      this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
      this.engine.renderSlide(slide);
      return;
    }
    const el    = this.selectedDraggableEl;
    const slide = this.selectedDraggableSlide;
    if (!el || !slide) return;
    const ENTER_PROP = { char: 'characterEnter', bubble: 'bubbleEnter', card: 'cardEnter' };
    const prop = ENTER_PROP[el.dataset.editable];
    if (!prop) return;
    this.pushUndo();
    slide[prop] = val;
    this.saveMod(slide.id, prop, val);
    this.engine.renderSlide(slide);
  }

  saveElementDelay(val) {
    // Legacy elements (elements-array slides)
    if (this.selectedLegacyEl) {
      const def     = this.selectedLegacyDef;
      const slideId = this.selectedLegacySlideId;
      const slide   = this.engine.slideMap[slideId];
      if (!def || !slide) return;
      this.pushUndo();
      def.delay = val;
      const elDef = (slide.elements || []).find(d => d.id === def.id);
      if (elDef) elDef.delay = val;
      this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
      this.engine.renderSlide(slide);
      return;
    }
    // Overlay text elements
    if (this.selectedOverlayEl && this.selectedOverlaySlide) {
      const slide = this.selectedOverlaySlide;
      const ovId  = this.selectedOverlayEl.dataset.overlayId;
      const ov    = (slide.overlays || []).find(o => o.id === ovId);
      if (!ov) return;
      this.pushUndo();
      ov.delay = val;
      this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
      this.engine.renderSlide(slide);
      return;
    }
    const el    = this.selectedDraggableEl;
    const slide = this.selectedDraggableSlide;
    if (!el || !slide) return;
    const DELAY_PROP = { char: 'charDelay', bubble: 'bubbleDelay', card: 'cardDelay' };
    const prop = DELAY_PROP[el.dataset.editable];
    if (!prop) return;
    this.pushUndo();
    slide[prop] = val;
    this.saveMod(slide.id, prop, val);
    this.engine.renderSlide(slide);
  }

  resetElementPos() {
    // Legacy elements
    if (this.selectedLegacyEl) {
      const def     = this.selectedLegacyDef;
      const slideId = this.selectedLegacySlideId;
      const slide   = this.engine.slideMap[slideId];
      if (!def || !slide) return;
      this.pushUndo();
      // Back to the position the file had when the editor opened.
      const orig = JSON.parse(this.savedJSON || '{}').slides?.find(x => x.id === slideId)?.elements?.find(d => d.id === def.id);
      const elDef = (slide.elements || []).find(d => d === def || (def.id && d.id === def.id));
      if (orig && elDef) {
        elDef.x = orig.x; elDef.y = orig.y; def.x = orig.x; def.y = orig.y;
        this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
      }
      this.selectedLegacyEl.style.left = (def.x ?? 10) + '%';
      this.selectedLegacyEl.style.top  = (def.y ?? 10) + '%';
      this.updateModCount();
      return;
    }
    const el    = this.selectedDraggableEl;
    const slide = this.selectedDraggableSlide;
    if (!el || !slide) return;
    const posKey = '_' + el.dataset.editable + 'Pos';
    this.pushUndo();
    if (this.mods[slide.id]) delete this.mods[slide.id][posKey];
    if (slide[posKey]) delete slide[posKey];
    el.style.left = '';
    el.style.top  = '';
    el.style.width = '';
    el.style.bottom = '';
    el.style.transform = '';
    this.persist();
    this.updateModCount();
  }

  // ─── Rename slide ──────────────────────────────────────────────────────────

  renameSlide(oldId, rawNewId) {
    const newId = (rawNewId || '').trim().replace(/\s+/g, '-');
    if (!newId || newId === oldId) {
      // Restore the input to the current id if nothing changed
      const inp = document.getElementById('lp-slide-id');
      if (inp) inp.value = oldId || '';
      return;
    }
    if (this.engine.slideMap[newId]) {
      alert(`A slide with ID "${newId}" already exists.`);
      const inp = document.getElementById('lp-slide-id');
      if (inp) inp.value = oldId || '';
      return;
    }

    this.pushUndo();
    const slide = this.engine.slideMap[oldId];
    slide.id = newId;

    this.engine.slideMap[newId] = slide;
    delete this.engine.slideMap[oldId];

    if (this.originalSlideData[oldId]) {
      this.originalSlideData[newId] = this.originalSlideData[oldId];
      this.originalSlideData[newId].id = newId;
      delete this.originalSlideData[oldId];
    }

    if (this.mods[oldId]) {
      this.mods[newId] = this.mods[oldId];
      delete this.mods[oldId];
    }

    if (this.flowPositions[oldId]) {
      this.flowPositions[newId] = this.flowPositions[oldId];
      delete this.flowPositions[oldId];
      this.saveFlowPositions();
    }

    if (this.engine.module.startSlide === oldId) {
      this.engine.module.startSlide = newId;
    }

    // Update all next/goto references
    for (const s of this.engine.module.slides) {
      if (s.next === oldId) {
        s.next = newId;
        if (this.mods[s.id]) this.mods[s.id]['next'] = newId;
      }
      (s.choices || []).forEach((c, i) => {
        if (c.goto === oldId) {
          c.goto = newId;
          if (this.mods[s.id]?.choices?.[i]) this.mods[s.id].choices[i].goto = newId;
        }
      });
    }

    this.persist();
    this.updateModCount();
    const inp = document.getElementById('lp-slide-id');
    if (inp) inp.value = newId;
    // Re-render to re-stamp data-slide attributes on DOM elements
    this.engine.renderSlide(slide);
  }

  // ─── Delete slide ──────────────────────────────────────────────────────────

  deleteSlide() {
    const slides = this.engine.module.slides;
    const slide  = this.currentSlide;
    if (!slide || slides.length <= 1) return;
    if (!confirm(`Delete "${slide.id}"? (Ctrl+Z undoes this.)`)) return;
    this.pushUndo();

    const idx = slides.findIndex(s => s.id === slide.id);
    slides.splice(idx, 1);
    delete this.engine.slideMap[slide.id];
    delete this.originalSlideData[slide.id];
    if (this.mods[slide.id]) { delete this.mods[slide.id]; this.persist(); }

    const newIdx = Math.min(idx, slides.length - 1);
    this.engine.goTo(slides[newIdx].id, { skipHistory: true });
  }

  // ─── Slide options (keepLayer, characterEnter) ─────────────────────────────

  refreshSlideOpts(slide) {
    const cb = document.getElementById('lp-keep-layer');
    const row = document.getElementById('lp-char-enter-row');
    const sel = document.getElementById('lp-char-enter');
    if (!cb) return;
    cb.checked = !!slide.keepLayer;
    row?.classList.toggle('hidden', !slide.keepLayer);
    if (sel) sel.value = slide.characterEnter || 'none';
    const v = slide.overlay ?? 0;
    const slider = document.getElementById('lp-overlay-slider');
    const valEl  = document.getElementById('lp-overlay-val');
    if (slider) slider.value = v;
    if (valEl)  valEl.textContent = Math.round(v * 100) + '%';
  }

  saveSlideOpt(key, value) {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    if (value === undefined || value === false) {
      delete slide[key];
      if (this.mods[slide.id]) delete this.mods[slide.id][key];
    } else {
      slide[key] = value;
      this.saveMod(slide.id, key, value);
    }
    this.persist();
    this.updateModCount();
  }

  // ─── Button selection / wiring ─────────────────────────────────────────────

  selectBtn(el, slide, btnKey) {
    this.selectedBtnEl = el;
    this.selectedBtnKey = btnKey;
    this.selectedBtnSlide = slide;

    const panel = document.getElementById('lp-btn-wiring');
    if (!panel) return;
    panel.classList.remove('hidden');

    document.getElementById('lp-btn-label').textContent = btnKey;

    // Populate text input
    const textInput = document.getElementById('lp-btn-text-input');
    if (textInput) textInput.value = el.textContent.trim();

    // Determine current goto / score
    let currentGoto = '';
    let currentScore = null;
    if (btnKey === 'cta') {
      currentGoto = slide.next || '';
    } else if (btnKey.startsWith('choice-')) {
      const idx = parseInt(btnKey.split('-')[1]);
      currentGoto = slide.choices?.[idx]?.goto || '';
      currentScore = slide.choices?.[idx]?.score ?? null;
    }

    // Score row visibility
    const scoreRow = document.getElementById('lp-choice-score-row');
    const scoreInput = document.getElementById('lp-choice-score');
    if (scoreRow) scoreRow.style.display = btnKey.startsWith('choice-') ? '' : 'none';
    if (scoreInput && currentScore != null) scoreInput.value = currentScore;

    // Populate goto select
    this.populateGotoSelect(document.getElementById('lp-btn-goto'), currentGoto);
    this.refreshBtnAlign();
  }

  refreshBtnAlign() {
    const cur = this.selectedBtnSlide?._btns?.[this.selectedBtnKey]?.align || '';
    document.querySelectorAll('.lp-btn-align').forEach(b => b.classList.toggle('tc-active', b.dataset.align === cur));
  }

  /** Align the selected button in its box. Clears any sideways drag offset
   *  (keeps the vertical one) so the alignment is exact. */
  setBtnAlign(align) {
    const el = this.selectedBtnEl, slide = this.selectedBtnSlide, key = this.selectedBtnKey;
    if (!el || !slide || !key) return;
    this.pushUndo();
    const dy = slide._btns?.[key]?.dy || 0;
    this.mergeBtnMod(slide.id, key, { align, dx: 0, dy });
    el.style.transform = dy ? `translate(0px, ${dy}px)` : '';
    this.engine.applyBtnAlign(el, align);
    this.refreshBtnAlign();
  }

  hideBtnWiring() {
    document.getElementById('lp-btn-wiring')?.classList.add('hidden');
    this.selectedBtnEl = null;
    this.selectedBtnKey = null;
    this.selectedBtnSlide = null;
  }

  /** Slides numbered like the Scenes panel ("2.1", "2.2", …), grouped by scene.
   *  A new scene starts at the first slide and at every slide with a menuTitle. */
  numberedScenes() {
    const scenes = [];
    this.engine.module.slides.forEach((s, i) => {
      if (i === 0 || s.menuTitle) scenes.push({ title: s.menuTitle || 'Untitled scene', slides: [] });
      scenes[scenes.length - 1].slides.push(s);
    });
    const label = s => window._studio?.slideLabel ? window._studio.slideLabel(s) : s.id;
    return scenes.map((sc, si) => ({
      title: `${si + 1}  ${sc.title}`,
      slides: sc.slides.map((s, i) => {
        const name = label(s);
        return { id: s.id, num: `${si + 1}.${i + 1}`, text: `${si + 1}.${i + 1}  ${name.length > 48 ? name.slice(0, 47) + '…' : name}` };
      }),
    }));
  }

  /** Fill a <select> with every slide, numbered and grouped by scene. */
  fillSlideOptions(select, currentVal, blank) {
    select.innerHTML = '';
    if (blank) { const o = document.createElement('option'); o.value = ''; o.textContent = blank; select.appendChild(o); }
    for (const sc of this.numberedScenes()) {
      const g = document.createElement('optgroup');
      g.label = sc.title;
      for (const s of sc.slides) {
        const o = document.createElement('option');
        o.value = s.id; o.textContent = s.text; o.title = s.id;
        if (s.id === currentVal) o.selected = true;
        g.appendChild(o);
      }
      select.appendChild(g);
    }
  }

  populateGotoSelect(select, currentVal) {
    if (!select) return;
    this.fillSlideOptions(select, currentVal, '(nowhere)');
  }

  setButtonGoto(slideId, btnKey, gotoId) {
    this.pushUndo();
    const slide = this.engine.slideMap[slideId];
    if (!slide) return;
    if (btnKey === 'cta') {
      slide.next = gotoId;
      this.saveMod(slideId, 'next', gotoId);
    } else if (btnKey.startsWith('choice-')) {
      const idx = parseInt(btnKey.split('-')[1]);
      if (slide.choices?.[idx] != null) {
        slide.choices[idx].goto = gotoId;
        this.saveMod(slideId, `choices.${idx}.goto`, gotoId);
      }
    }
  }

  // ─── Add choice button ─────────────────────────────────────────────────────

  addChoice() {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    if (!slide.choices) slide.choices = [];
    if (!slide.type || slide.type === 'dialogue' || slide.type === 'info') {
      // Promote to a choice slide if not already one
      slide.type = 'choice';
      if (!slide.question) slide.question = 'What do you do?';
    }
    slide.choices.push({ label: 'New option', goto: '' });
    // Update originalSlideData so undo restores cleanly
    this.originalSlideData[slide.id] = JSON.parse(JSON.stringify(slide));
    this.saveMod(slide.id, 'choices', JSON.parse(JSON.stringify(slide.choices)));
    if (slide.question) this.saveMod(slide.id, 'question', slide.question);
    this.engine.renderSlide(slide);
  }

  // ─── Duplicate slide ───────────────────────────────────────────────────────

  duplicateSlide() {
    const slides = this.engine.module.slides;
    const cur = this.currentSlide;
    if (!cur) return;
    const idx = slides.findIndex(s => s.id === cur.id);

    const newId = cur.id + '-copy-' + Date.now().toString(36).slice(-4);
    const newSlide = JSON.parse(JSON.stringify(cur));
    newSlide.id = newId;

    slides.splice(idx + 1, 0, newSlide);
    this.engine.slideMap[newId] = newSlide;
    this.originalSlideData[newId] = JSON.parse(JSON.stringify(newSlide));

    // Copy mods from source slide
    if (this.mods[cur.id]) {
      this.mods[newId] = JSON.parse(JSON.stringify(this.mods[cur.id]));
      this.persist();
    }

    this.engine.goTo(newId, { skipHistory: true });
  }

  // ─── Flow map ──────────────────────────────────────────────────────────────

  openFlowMap() {
    const fm = document.getElementById('flow-map');
    if (!fm) return;
    fm.classList.remove('hidden');
    this.renderFlowMap();
  }

  closeFlowMap() {
    document.getElementById('flow-map')?.classList.add('hidden');
  }

  renderFlowMap() {
    const slides = this.engine.module.slides;
    const NODE_W = 256, NODE_H = 144, GAP_X = 40, GAP_Y = 28;
    const PAD = 32;

    const nodesEl = document.getElementById('fm-nodes');
    const svgEl   = document.getElementById('fm-svg');
    if (!nodesEl || !svgEl) return;
    nodesEl.innerHTML = '';
    Array.from(svgEl.children).forEach(c => { if (c.tagName !== 'defs') c.remove(); });

    // BFS from startSlide to compute level (column) for each slide
    const startId = this.engine.module.startSlide || slides[0]?.id;
    const slideMap = {};
    for (const s of slides) slideMap[s.id] = s;

    const levelMap = {};
    const visitOrder = [];
    const bfsQ = [startId];
    levelMap[startId] = 0;
    while (bfsQ.length) {
      const id = bfsQ.shift();
      if (!slideMap[id]) continue;
      visitOrder.push(id);
      const s = slideMap[id];
      const nextLv = levelMap[id] + 1;
      const targets = [s.next, ...(s.choices || []).map(c => c.goto)].filter(Boolean);
      for (const t of targets) {
        if (levelMap[t] === undefined) { levelMap[t] = nextLv; bfsQ.push(t); }
      }
    }
    // Orphans at the end
    const maxLv = Math.max(0, ...Object.values(levelMap));
    for (const s of slides) {
      if (levelMap[s.id] === undefined) { levelMap[s.id] = maxLv + 1; visitOrder.push(s.id); }
    }

    // Group by level, assign row within each level
    const byLevel = {};
    for (const id of visitOrder) {
      const lv = levelMap[id];
      if (!byLevel[lv]) byLevel[lv] = [];
      byLevel[lv].push(id);
    }

    // Compute default positions (BFS layout)
    const defaultPos = {};
    for (const [lv, ids] of Object.entries(byLevel)) {
      const col = parseInt(lv);
      ids.forEach((id, row) => {
        defaultPos[id] = {
          x: PAD + col * (NODE_W + GAP_X),
          y: PAD + row * (NODE_H + GAP_Y),
        };
      });
    }

    // Apply saved position overrides
    const pos = {};
    for (const slide of slides) {
      const saved = this.flowPositions[slide.id];
      const d = defaultPos[slide.id] || { x: PAD, y: PAD };
      const x = saved ? saved.x : d.x;
      const y = saved ? saved.y : d.y;
      pos[slide.id] = { x, y, cx: x + NODE_W / 2, cy: y + NODE_H / 2 };
    }

    // Canvas size = bounding box of all nodes + padding
    let maxX = 0, maxY = 0;
    for (const p of Object.values(pos)) {
      maxX = Math.max(maxX, p.x + NODE_W);
      maxY = Math.max(maxY, p.y + NODE_H);
    }
    const canvasW = maxX + PAD;
    const canvasH = maxY + PAD;
    nodesEl.style.width  = canvasW + 'px';
    nodesEl.style.height = canvasH + 'px';
    svgEl.setAttribute('width',  canvasW);
    svgEl.setAttribute('height', canvasH);

    // Draw arrows: right→left for horizontal connections, bottom→top for vertical
    const drawArrow = (fromId, toId, isChoice) => {
      if (!pos[fromId] || !pos[toId]) return;
      const f = pos[fromId], t = pos[toId];
      let d;
      const dx = t.x - (f.x + NODE_W), dy = t.cy - f.cy;
      if (dx > -NODE_W * 0.5) {
        // Mostly horizontal: right edge → left edge
        const x1 = f.x + NODE_W, y1 = f.cy;
        const x2 = t.x,           y2 = t.cy;
        const cp = Math.max(40, Math.abs(dx) * 0.45);
        d = `M${x1},${y1} C${x1+cp},${y1} ${x2-cp},${y2} ${x2},${y2}`;
      } else {
        // Mostly vertical: bottom center → top center
        const x1 = f.cx, y1 = f.y + NODE_H;
        const x2 = t.cx, y2 = t.y;
        const cp = Math.max(36, Math.abs(dy) * 0.5);
        d = `M${x1},${y1} C${x1},${y1+cp} ${x2},${y2-cp} ${x2},${y2}`;
      }
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', isChoice ? '#E86B3A' : '#4a7ab5');
      path.setAttribute('stroke-width', '1.5');
      path.setAttribute('stroke-opacity', '0.6');
      path.setAttribute('marker-end', isChoice ? 'url(#fm-arrow-choice)' : 'url(#fm-arrow)');
      svgEl.appendChild(path);
    };

    for (const slide of slides) {
      if (slide.next) drawArrow(slide.id, slide.next, false);
      for (const c of slide.choices || []) {
        if (c.goto) drawArrow(slide.id, c.goto, true);
      }
    }

    // Draw nodes
    for (const slide of slides) {
      const p = pos[slide.id];
      const node = document.createElement('div');
      const typeClass = 'fm-type-' + (slide.type || 'scene');
      const isCurrent = slide.id === this.currentSlide?.id;
      node.className = `fm-node ${typeClass}${isCurrent ? ' fm-current' : ''}`;
      node.style.left = p.x + 'px';
      node.style.top  = p.y + 'px';
      node.style.width = NODE_W + 'px';

      // Background thumbnail
      if (slide.bg) {
        node.style.backgroundImage =
          `linear-gradient(rgba(8,14,26,0.25) 0%, rgba(8,14,26,0.72) 65%), url("${slide.bg}")`;
        node.style.backgroundSize = 'cover';
        node.style.backgroundPosition = 'center';
      }

      // Best text preview for this slide type
      const preview = slide.card?.title || slide.heading || slide.question || slide.text ||
        (slide.elements || []).find(e => e.type === 'text')?.content || '';
      node.innerHTML = `
        <div class="fm-node-type ${typeClass}">${slide.type || 'scene'}</div>
        <div class="fm-node-id">${slide.id}</div>
        ${preview ? `<div class="fm-node-text">${preview.slice(0, 90)}</div>` : ''}
      `;

      // Click to navigate
      node.addEventListener('click', ev => {
        if (ev.target.closest('.fm-node') === node && !node._wasDragged) {
          this.closeFlowMap();
          this.engine.goTo(slide.id, { skipHistory: true });
        }
      });

      // Drag nodes to rearrange
      this.makeFlowNodeDraggable(node, slide.id, pos, svgEl, nodesEl);

      nodesEl.appendChild(node);
    }
  }

  makeFlowNodeDraggable(node, slideId, pos, svgEl, nodesEl) {
    const THRESHOLD = 4;
    node.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const startMX = e.clientX, startMY = e.clientY;
      const startX  = pos[slideId].x,  startY  = pos[slideId].y;
      let moved = false;

      const onMove = ev => {
        const dx = ev.clientX - startMX;
        const dy = ev.clientY - startMY;
        if (!moved && Math.sqrt(dx*dx + dy*dy) <= THRESHOLD) return;
        moved = true;
        node._wasDragged = true;
        const nx = Math.max(0, startX + dx);
        const ny = Math.max(0, startY + dy);
        pos[slideId].x = nx; pos[slideId].y = ny;
        pos[slideId].cx = nx + parseInt(node.style.width) / 2;
        pos[slideId].cy = ny + node.offsetHeight / 2;
        node.style.left = nx + 'px';
        node.style.top  = ny + 'px';
        // Redraw arrows
        Array.from(svgEl.children).forEach(c => { if (c.tagName !== 'defs') c.remove(); });
        const slides = this.engine.module.slides;
        for (const s of slides) {
          if (s.next && pos[s.id] && pos[s.next]) this._drawFMArrow(svgEl, pos[s.id], pos[s.next], false, parseInt(node.style.width), node.offsetHeight);
          for (const c of s.choices || []) {
            if (c.goto && pos[s.id] && pos[c.goto]) this._drawFMArrow(svgEl, pos[s.id], pos[c.goto], true, parseInt(node.style.width), node.offsetHeight);
          }
        }
        // Expand canvas if needed
        let maxX = 0, maxY = 0;
        for (const p of Object.values(pos)) { maxX = Math.max(maxX, p.x + parseInt(node.style.width)); maxY = Math.max(maxY, p.y + node.offsetHeight); }
        nodesEl.style.width  = (maxX + 28) + 'px';
        nodesEl.style.height = (maxY + 28) + 'px';
        svgEl.setAttribute('width',  maxX + 28);
        svgEl.setAttribute('height', maxY + 28);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        if (moved) {
          this.flowPositions[slideId] = { x: pos[slideId].x, y: pos[slideId].y };
          this.saveFlowPositions();
          setTimeout(() => { node._wasDragged = false; }, 100);
        }
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });
  }

  _drawFMArrow(svgEl, f, t, isChoice, nodeW, nodeH) {
    const x1 = f.cx, y1 = f.y + nodeH;
    const x2 = t.cx, y2 = t.y;
    const cp = Math.max(36, Math.abs(y2 - y1) * 0.5);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M${x1},${y1} C${x1},${y1+cp} ${x2},${y2-cp} ${x2},${y2}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', isChoice ? '#E86B3A' : '#4a7ab5');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-opacity', '0.6');
    path.setAttribute('marker-end', isChoice ? 'url(#fm-arrow-choice)' : 'url(#fm-arrow)');
    svgEl.appendChild(path);
  }

  loadFlowPositions() {
    try { return JSON.parse(localStorage.getItem('hlm_flow') || '{}'); } catch { return {}; }
  }

  saveFlowPositions() {
    try { localStorage.setItem('hlm_flow', JSON.stringify(this.flowPositions)); } catch {}
  }

  // ─── Text presets ──────────────────────────────────────────────────────────

  applyPreset(styles) {
    const el    = this.selectedTextEl;
    const slide = this.selectedTextSlide;
    if (!el || !slide) return;
    this.pushUndo();
    const textProp = el.dataset.editableText || ('_ov_' + el.dataset.overlayId);
    for (const [prop, val] of Object.entries(styles)) {
      el.style[prop] = val;
      if (!this.mods[slide.id]) this.mods[slide.id] = {};
      if (!this.mods[slide.id]['_textStyles']) this.mods[slide.id]['_textStyles'] = {};
      if (!this.mods[slide.id]['_textStyles'][textProp]) this.mods[slide.id]['_textStyles'][textProp] = {};
      this.mods[slide.id]['_textStyles'][textProp][prop] = val;
      const sSlide = this.engine.slideMap[slide.id];
      if (sSlide) {
        if (!sSlide['_textStyles']) sSlide['_textStyles'] = {};
        if (!sSlide['_textStyles'][textProp]) sSlide['_textStyles'][textProp] = {};
        sSlide['_textStyles'][textProp][prop] = val;
      }
    }
    this.persist();
    this.updateModCount();
    this.refreshTextControls();
  }

  // ─── Image browser ─────────────────────────────────────────────────────────

  async loadImages() {
    try {
      const r = await fetch('images/');
      if (!r.ok) throw new Error('no listing');
      const html = await r.text();
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      const exts = /\.(png|jpg|jpeg|gif|webp|svg)$/i;
      this.imageList = Array.from(doc.querySelectorAll('a[href]'))
        .map(a => a.getAttribute('href'))
        .filter(h => exts.test(h) && !h.startsWith('?') && !h.startsWith('/'))
        .map(h => 'images/' + h.replace(/^images\//, ''));
      this.renderImageGrid();
    } catch {
      const grid = document.getElementById('lp-img-grid');
      if (grid) grid.innerHTML = '<p class="lp-img-empty">Run a local server to browse images</p>';
    }
  }

  renderImageGrid() {
    const grid = document.getElementById('lp-img-grid');
    if (!grid) return;
    if (!this.imageList.length) {
      grid.innerHTML = '<p class="lp-img-empty">No images found</p>';
      return;
    }
    grid.innerHTML = '';
    for (const src of this.imageList) {
      const img = document.createElement('img');
      img.src = src;
      img.className = 'lp-img-thumb';
      img.title = src;
      img.addEventListener('click', () => this.handleImageClick(src));
      grid.appendChild(img);
    }
  }

  handleImageClick(src) {
    if (!this.currentSlide) return;
    if (this.imgMode === 'bg') {
      this.setBackground(src);
    } else if (this.imgMode === 'char') {
      this.addImageOverlay(src, true);
    } else {
      this.addImageOverlay(src, false);
    }
  }

  setBackground(src) {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    slide.bg = src;
    if (slide.bgEffect) {
      slide.bgEffect = null;
      this.saveMod(slide.id, 'bgEffect', null);
      const bgEl = document.getElementById('bg-layer');
      gsap.killTweensOf(bgEl);
      gsap.set(bgEl, { scale: 1, x: 0, y: 0 });
    }
    document.getElementById('bg-layer').style.backgroundImage = `url("${src}")`;
    this.saveMod(slide.id, 'bg', src);
  }

  addImageOverlay(src, asChar) {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    if (!slide.overlays) slide.overlays = [];
    const id = 'ov-' + Date.now();
    const ov = { id, type: 'image', src, x: '20%', y: '20%', w: asChar ? '22%' : '30%' };
    slide.overlays.push(ov);
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.engine.renderSlide(slide);
  }

  addTextOverlay() {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    if (!slide.overlays) slide.overlays = [];

    // Place new text below the lowest existing element, with a comfortable gap
    let maxYPct = 8;
    for (const el of slide.elements || []) {
      const yPct = typeof el.y === 'number' ? el.y : parseFloat(el.y) || 0;
      maxYPct = Math.max(maxYPct, yPct + 14);
    }
    for (const ov of slide.overlays) {
      const yPct = parseFloat(ov.y) || 0;
      maxYPct = Math.max(maxYPct, yPct + 14);
    }
    const newY = Math.min(maxYPct + 4, 80);

    const id = 'ov-' + Date.now();
    const ov = { id, type: 'text', text: 'New text', style: 'body', x: '7%', y: newY.toFixed(0) + '%', w: '50%' };
    slide.overlays.push(ov);
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.engine.renderSlide(slide);
  }

  addNewSlide() {
    const slides = this.engine.module.slides;
    const cur = this.currentSlide;
    const idx = cur ? slides.findIndex(s => s.id === cur.id) : slides.length - 1;
    const newId = 'slide-' + Date.now();
    const newSlide = {
      id: newId,
      bg: cur?.bg || '',
      overlay: 0,
      overlays: [],
      elements: [],
    };
    slides.splice(idx + 1, 0, newSlide);
    this.engine.slideMap[newId] = newSlide;
    this.originalSlideData[newId] = JSON.parse(JSON.stringify(newSlide));
    this.engine.goTo(newId, { skipHistory: true });
  }

  // ─── Overlay drag / edit ───────────────────────────────────────────────────

  makeOverlayEditable(el, slide, ov) {
    const ovId    = ov.id;
    const freshOv = () => (slide.overlays || []).find(o => o.id === ovId);

    // Drag
    el.addEventListener('mousedown', e => {
      if (e.target.classList.contains('layout-resize-handle')) return;
      if (e.target.closest('.overlay-block')) return;
      if (el.contentEditable === 'true') return; // allow native caret positioning while editing
      e.preventDefault();
      e.stopPropagation();
      const cur = freshOv();
      if (cur) this.selectOverlay(el, slide, cur);
      this.pushUndo();

      const scale  = this.getScale();
      const stage  = document.getElementById('stage');
      const sRect  = stage.getBoundingClientRect();
      const eRect  = el.getBoundingClientRect();
      const startElX = (eRect.left - sRect.left) / scale;
      const startElY = (eRect.top  - sRect.top)  / scale;
      const startMX  = e.clientX;
      const startMY  = e.clientY;
      el.classList.add('layout-dragging');
      stage.classList.add('is-dragging');

      const onMove = ev => {
        const dx = (ev.clientX - startMX) / scale;
        const dy = (ev.clientY - startMY) / scale;
        el.style.left = (((startElX + dx) / STAGE_W) * 100).toFixed(2) + '%';
        el.style.top  = (((startElY + dy) / STAGE_H) * 100).toFixed(2) + '%';
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        stage.classList.remove('is-dragging');
        const sRect2 = document.getElementById('stage').getBoundingClientRect();
        const eRect2 = el.getBoundingClientRect();
        const live = freshOv();
        if (live) {
          live.x = (((eRect2.left - sRect2.left) / this.getScale() / STAGE_W) * 100).toFixed(2) + '%';
          live.y = (((eRect2.top  - sRect2.top)  / this.getScale() / STAGE_H) * 100).toFixed(2) + '%';
        }
        this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    // Resize handle
    const handle = document.createElement('div');
    handle.className = 'layout-resize-handle';
    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      this.pushUndo();
      const scale  = this.getScale();
      const startX = e.clientX;
      const startW = el.offsetWidth;
      el.classList.add('layout-dragging');

      const onMove = ev => {
        const newW = Math.max(40, startW + (ev.clientX - startX) / scale);
        el.style.width = ((newW / STAGE_W) * 100).toFixed(2) + '%';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        const live = freshOv();
        if (live) live.w = el.style.width;
        this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });
    el.appendChild(handle);

    // Click / dblclick for text overlays
    if (ov.type === 'text') {
      if (ov.blocks?.length) {
        // Multi-block: click on container (not a block) just selects for box styling
        el.addEventListener('click', e => {
          e.stopPropagation();
          if (e.target.closest('.overlay-block')) return;
          const cur = freshOv();
          if (cur) { this.selectOverlay(el, slide, cur); this.refreshOverlayOpts(cur); }
          this.hideTextControls();
        });
        // Wire each block for click (text style) and dblclick (inline edit)
        el.querySelectorAll('.overlay-block').forEach(blockEl => {
          this.makeBlockEditable(blockEl, slide, ovId);
        });
      } else {
        // Single-text overlay
        el.addEventListener('click', e => {
          e.stopPropagation();
          const cur = freshOv();
          if (cur) this.selectOverlayTextEl(el, slide, cur);
        });
        el.addEventListener('dblclick', e => {
          e.stopPropagation();
          e.preventDefault();
          if (el.contentEditable === 'true') return;
          // Remove resize handle before editing so it isn't part of editable content
          const resizeHandle = el.querySelector('.layout-resize-handle');
          if (resizeHandle) el.removeChild(resizeHandle);
          const origText = el.textContent;
          el.contentEditable = 'true';
          el.classList.add('layout-editing');
          el.focus();
          let done = false;
          const commit = () => {
            if (done) return;
            done = true;
            el.removeEventListener('blur', commit);
            el.contentEditable = 'false';
            el.classList.remove('layout-editing');
            const newText = el.innerText.trim() || origText;
            el.textContent = newText;
            if (resizeHandle) el.appendChild(resizeHandle); // restore handle
            const live = freshOv();
            if (live) live.text = newText;
            this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
            const labelInput = document.getElementById('tc-label-input');
            if (labelInput && this.selectedTextEl === el) labelInput.value = newText;
          };
          const revert = () => {
            if (done) return;
            done = true;
            el.removeEventListener('blur', commit);
            el.contentEditable = 'false';
            el.classList.remove('layout-editing');
            el.textContent = origText;
            if (resizeHandle) el.appendChild(resizeHandle); // restore handle
          };
          el.addEventListener('blur', commit);
          el.addEventListener('keydown', function onKey(ke) {
            if (ke.key === 'Enter' && !ke.shiftKey) { ke.preventDefault(); el.removeEventListener('keydown', onKey); el.blur(); }
            if (ke.key === 'Escape') { ke.preventDefault(); el.removeEventListener('keydown', onKey); revert(); }
          });
        });
      }
    }
  }

  selectOverlayTextEl(el, slide, ov) {
    if (this.selectedTextEl) this.selectedTextEl.classList.remove('lp-tc-selected');
    this.selectedTextEl = el;
    this.selectedTextSlide = slide;
    el.classList.add('lp-tc-selected');
    // Clear stale draggable selection
    if (this.selectedDraggableEl) {
      this.selectedDraggableEl.classList.remove('lp-el-selected');
      this.selectedDraggableEl = null;
      this.selectedDraggableSlide = null;
    }
    this.selectOverlay(el, slide, ov);
    this.refreshTextControls();
    // Show Appears panel
    const animPanel = document.getElementById('lp-element-opts');
    if (animPanel) {
      animPanel.classList.remove('hidden');
      const nameEl = document.getElementById('eo-el-name');
      if (nameEl) nameEl.textContent = ov.id;
      const enterSel = document.getElementById('eo-enter');
      if (enterSel) enterSel.value = ov.enter ?? 'fade';
      const delayIn = document.getElementById('eo-delay');
      if (delayIn) delayIn.value = ov.delay ?? 0;
    }
    // Show box styling panel
    this.refreshOverlayOpts(ov);
  }

  refreshOverlayOpts(ov) {
    const panel = document.getElementById('lp-overlay-opts');
    if (!panel) return;
    panel.classList.remove('hidden');
    const nameEl = document.getElementById('oo-el-name');
    if (nameEl) nameEl.textContent = ov.id;
    const pointerSel = document.getElementById('oo-pointer');
    if (pointerSel) pointerSel.value = ov.pointer ?? 'none';
    const radiusSel = document.getElementById('oo-radius');
    if (radiusSel) radiusSel.value = ov.borderRadius != null ? String(ov.borderRadius) : '12';
    document.querySelectorAll('.oo-swatch[data-oo-prop="bgColor"]').forEach(b => {
      b.classList.toggle('tc-active', b.dataset.ooVal === (ov.bgColor ?? null));
    });
    document.querySelectorAll('.oo-swatch[data-oo-prop="borderColor"]').forEach(b => {
      b.classList.toggle('tc-active', b.dataset.ooVal === (ov.borderColor ?? null));
    });

    // Block list — only for text overlays
    const blockSection = document.getElementById('oo-blocks-section');
    const blocksList   = document.getElementById('oo-blocks-list');
    if (!blockSection || !blocksList) return;
    if (ov.type !== 'text') { blockSection.style.display = 'none'; return; }
    blockSection.style.display = '';
    blocksList.innerHTML = '';
    (ov.blocks || []).forEach((block, idx) => {
      const row = document.createElement('div');
      row.className = 'oo-block-row';
      const preview = document.createElement('span');
      preview.className = 'oo-block-preview';
      preview.textContent = block.text || '(empty)';
      const styleSel = document.createElement('select');
      styleSel.className = 'lp-select oo-block-style';
      styleSel.dataset.blockIdx = idx;
      ['label','speech','body','caption','heading'].forEach(s => {
        const opt = document.createElement('option');
        opt.value = s; opt.textContent = s.charAt(0).toUpperCase() + s.slice(1);
        styleSel.appendChild(opt);
      });
      styleSel.value = block.style || 'body';
      styleSel.addEventListener('change', () => this.changeBlockStyle(ov, idx, styleSel.value));
      const delBtn = document.createElement('button');
      delBtn.className = 'oo-block-del tc-btn';
      delBtn.title = 'Remove section';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => this.deleteOverlayBlock(ov, block.id));
      row.appendChild(preview);
      row.appendChild(styleSel);
      row.appendChild(delBtn);
      blocksList.appendChild(row);
    });
  }

  selectOverlay(el, slide, ov) {
    if (this.selectedOverlayEl && this.selectedOverlayEl !== el) {
      this.selectedOverlayEl.classList.remove('lp-overlay-selected');
    }
    this.selectedOverlayEl = el;
    this.selectedOverlayData = ov;
    this.selectedOverlaySlide = slide;
    el.classList.add('lp-overlay-selected');
  }

  deleteSelected() {
    // Hotspot element
    if (this.selectedHotspotEl) {
      const slide = this.selectedHotspotSlide;
      const hsId  = this.selectedHotspotEl.dataset.hotspotId;
      if (slide && hsId) {
        this.pushUndo();
        slide.hotspots = (slide.hotspots || []).filter(h => h.id !== hsId);
        this.saveMod(slide.id, 'hotspots', JSON.parse(JSON.stringify(slide.hotspots)));
        this.selectedHotspotEl.remove();
        this.selectedHotspotEl = null;
        this.selectedHotspotSlide = null;
        document.getElementById('lp-hotspot-opts')?.classList.add('hidden');
      }
      return;
    }
    // Legacy element (elements-array slides)
    if (this.selectedLegacyEl) {
      const def     = this.selectedLegacyDef;
      const slideId = this.selectedLegacySlideId;
      const slide   = this.engine.slideMap[slideId];
      if (slide) {
        this.pushUndo();
        slide.elements = (slide.elements || []).filter(d => d.id !== def.id);
        this.saveMod(slideId, 'elements', JSON.parse(JSON.stringify(slide.elements)));
        this.selectedLegacyEl.remove();
        this.selectedLegacyEl = null;
        this.selectedLegacyDef = null;
        this.selectedLegacySlideId = null;
        document.getElementById('lp-element-opts')?.classList.add('hidden');
      }
      return;
    }
    // Overlay element
    const el = this.selectedOverlayEl;
    const slide = this.selectedOverlaySlide;
    if (!el || !slide) return;
    const ovId = el.dataset.overlayId;
    if (!ovId) return;
    this.pushUndo();
    slide.overlays = (slide.overlays || []).filter(o => o.id !== ovId);
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.selectedOverlayEl = null;
    this.selectedOverlayData = null;
    this.selectedOverlaySlide = null;
    this.hideTextControls();
    document.getElementById('lp-overlay-opts')?.classList.add('hidden');
    this.engine.renderSlide(slide);
  }

  // ─── Hotspot methods ───────────────────────────────────────────────────────

  addHotspot() {
    const slide = this.currentSlide;
    if (!slide) return;
    this.pushUndo();
    if (!slide.hotspots) slide.hotspots = [];
    const hs = {
      id:      'hs-' + Date.now(),
      x: '20%', y: '20%',
      w: '20%', h: '15%',
      label:   'Hotspot',
      tooltip: 'Click for more info',
      popup:   { heading: 'Info', body: '' }
    };
    slide.hotspots.push(hs);
    this.saveMod(slide.id, 'hotspots', JSON.parse(JSON.stringify(slide.hotspots)));
    this.engine.renderSlide(slide);
  }

  makeHotspotEditable(el, slide, hs) {
    const hsId    = hs.id;
    const freshHs = () => (slide.hotspots || []).find(h => h.id === hsId);

    el.addEventListener('mousedown', e => {
      if (e.target.classList.contains('layout-resize-handle')) return;
      e.preventDefault();
      e.stopPropagation();
      this.selectHotspot(el, slide, freshHs() || hs);
      this.pushUndo();

      const scale    = this.getScale();
      const stage    = document.getElementById('stage');
      const sRect    = stage.getBoundingClientRect();
      const eRect    = el.getBoundingClientRect();
      const startElX = (eRect.left - sRect.left) / scale;
      const startElY = (eRect.top  - sRect.top)  / scale;
      const startMX  = e.clientX;
      const startMY  = e.clientY;
      el.classList.add('layout-dragging');
      stage.classList.add('is-dragging');

      const onMove = ev => {
        const dx = (ev.clientX - startMX) / scale;
        const dy = (ev.clientY - startMY) / scale;
        el.style.left = (((startElX + dx) / STAGE_W) * 100).toFixed(2) + '%';
        el.style.top  = (((startElY + dy) / STAGE_H) * 100).toFixed(2) + '%';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        stage.classList.remove('is-dragging');
        const sRect2 = document.getElementById('stage').getBoundingClientRect();
        const eRect2 = el.getBoundingClientRect();
        const live = freshHs();
        if (live) {
          live.x = (((eRect2.left - sRect2.left) / this.getScale() / STAGE_W) * 100).toFixed(2) + '%';
          live.y = (((eRect2.top  - sRect2.top)  / this.getScale() / STAGE_H) * 100).toFixed(2) + '%';
        }
        this.saveMod(slide.id, 'hotspots', JSON.parse(JSON.stringify(slide.hotspots)));
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });

    // Resize handle — both width and height
    const handle = document.createElement('div');
    handle.className = 'layout-resize-handle';
    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      this.pushUndo();
      const scale  = this.getScale();
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = el.offsetWidth;
      const startH = el.offsetHeight;
      el.classList.add('layout-dragging');

      const onMove = ev => {
        const newW = Math.max(40, startW + (ev.clientX - startX) / scale);
        const newH = Math.max(20, startH + (ev.clientY - startY) / scale);
        el.style.width  = ((newW / STAGE_W) * 100).toFixed(2) + '%';
        el.style.height = ((newH / STAGE_H) * 100).toFixed(2) + '%';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        el.classList.remove('layout-dragging');
        const live = freshHs();
        if (live) { live.w = el.style.width; live.h = el.style.height; }
        this.saveMod(slide.id, 'hotspots', JSON.parse(JSON.stringify(slide.hotspots)));
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup',   onUp);
    });
    el.appendChild(handle);
  }

  selectHotspot(el, slide, hs) {
    if (this.selectedHotspotEl && this.selectedHotspotEl !== el) {
      this.selectedHotspotEl.classList.remove('lp-hs-selected');
    }
    this.selectedHotspotEl    = el;
    this.selectedHotspotSlide = slide;
    el.classList.add('lp-hs-selected');

    if (this.selectedDraggableEl) {
      this.selectedDraggableEl.classList.remove('lp-el-selected');
      this.selectedDraggableEl    = null;
      this.selectedDraggableSlide = null;
    }
    if (this.selectedOverlayEl) {
      this.selectedOverlayEl.classList.remove('lp-overlay-selected');
      this.selectedOverlayEl    = null;
      this.selectedOverlayData  = null;
      this.selectedOverlaySlide = null;
    }
    this.hideTextControls();
    this.hideBtnWiring();
    document.getElementById('lp-element-opts')?.classList.add('hidden');
    document.getElementById('lp-overlay-opts')?.classList.add('hidden');

    this.refreshHotspotOpts(hs);
  }

  refreshHotspotOpts(hs) {
    const panel = document.getElementById('lp-hotspot-opts');
    if (!panel) return;
    panel.classList.remove('hidden');
    const nameEl = document.getElementById('ho-el-name');
    if (nameEl) nameEl.textContent = hs.id;
    const labelIn   = document.getElementById('ho-label');
    const tipIn     = document.getElementById('ho-tooltip');
    const headIn    = document.getElementById('ho-popup-heading');
    const bodyIn    = document.getElementById('ho-popup-body');
    if (labelIn) labelIn.value = hs.label   || '';
    if (tipIn)   tipIn.value   = hs.tooltip  || '';
    if (headIn)  headIn.value  = hs.popup?.heading || '';
    if (bodyIn)  bodyIn.value  = hs.popup?.body    || '';
  }

  saveHotspotProp(prop, val) {
    const el    = this.selectedHotspotEl;
    const slide = this.selectedHotspotSlide;
    if (!el || !slide) return;
    const hsId = el.dataset.hotspotId;
    const hs   = (slide.hotspots || []).find(h => h.id === hsId);
    if (!hs) return;
    if (prop === 'popup.heading' || prop === 'popup.body') {
      if (!hs.popup) hs.popup = {};
      hs.popup[prop.slice(6)] = val;
    } else {
      hs[prop] = val;
      if (prop === 'label') {
        const lbl = el.querySelector('.hotspot-label');
        if (lbl) lbl.textContent = val;
      } else if (prop === 'tooltip') {
        const tip = el.querySelector('.hotspot-tooltip');
        if (tip) tip.textContent = val;
      }
    }
    this.saveMod(slide.id, 'hotspots', JSON.parse(JSON.stringify(slide.hotspots)));
  }

  // ─── Multi-block overlay methods ───────────────────────────────────────────

  addOverlayBlock() {
    const slide = this.selectedOverlaySlide;
    const el    = this.selectedOverlayEl;
    if (!slide || !el) return;
    const ovId = el.dataset.overlayId;
    const ov   = (slide.overlays || []).find(o => o.id === ovId);
    if (!ov || ov.type !== 'text') return;
    this.pushUndo();
    if (!ov.blocks) {
      // Convert single-text → multi-block
      ov.blocks = [{ id: 'block-' + Date.now(), text: ov.text || 'Section 1', style: ov.style || 'body' }];
      delete ov.text;
    }
    ov.blocks.push({ id: 'block-' + (Date.now() + 1), text: 'New section', style: 'body' });
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.engine.renderSlide(slide);
    this.refreshOverlayOpts(ov);
  }

  deleteOverlayBlock(ov, blockId) {
    const slide = this.selectedOverlaySlide;
    const el    = this.selectedOverlayEl;
    if (!slide || !el) return;
    const live = (slide.overlays || []).find(o => o.id === ov.id);
    if (!live?.blocks) return;
    if (live.blocks.length <= 1) {
      // Revert to single-text when last block removed
      live.text = live.blocks[0]?.text || '';
      delete live.blocks;
    } else {
      live.blocks = live.blocks.filter(b => b.id !== blockId);
    }
    this.pushUndo();
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.engine.renderSlide(slide);
    this.refreshOverlayOpts(live);
  }

  changeBlockStyle(ov, blockIdx, style) {
    const slide = this.selectedOverlaySlide;
    if (!slide) return;
    const live = (slide.overlays || []).find(o => o.id === ov.id);
    if (!live?.blocks?.[blockIdx]) return;
    this.pushUndo();
    live.blocks[blockIdx].style = style;
    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.engine.renderSlide(slide);
  }

  makeBlockEditable(blockEl, slide, ovId) {
    blockEl.addEventListener('click', e => {
      e.stopPropagation();
      const ov = (slide.overlays || []).find(o => o.id === ovId);
      if (ov) {
        this.selectedOverlayData = ov;
        this.refreshOverlayOpts(ov);
      }
      // Select block for text formatting
      if (this.selectedTextEl) this.selectedTextEl.classList.remove('lp-tc-selected');
      this.selectedTextEl   = blockEl;
      this.selectedTextSlide = slide;
      blockEl.classList.add('lp-tc-selected');
      this.refreshTextControls();
    });

    blockEl.addEventListener('dblclick', e => {
      e.stopPropagation();
      e.preventDefault();
      if (blockEl.contentEditable === 'true') return;
      const origText = blockEl.textContent;
      blockEl.contentEditable = 'true';
      blockEl.classList.add('layout-editing');
      blockEl.focus();
      let done = false;
      const commit = () => {
        if (done) return;
        done = true;
        blockEl.removeEventListener('blur', commit);
        blockEl.contentEditable = 'false';
        blockEl.classList.remove('layout-editing');
        const newText = blockEl.innerText.trim() || origText;
        blockEl.textContent = newText;
        const ov = (slide.overlays || []).find(o => o.id === ovId);
        const block = ov?.blocks?.find(b => b.id === blockEl.dataset.blockId);
        if (block) {
          block.text = newText;
          this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
          const preview = document.querySelector(
            `#oo-blocks-list .oo-block-row:nth-child(${ov.blocks.indexOf(block) + 1}) .oo-block-preview`
          );
          if (preview) preview.textContent = newText;
        }
        const labelInput = document.getElementById('tc-label-input');
        if (labelInput && this.selectedTextEl === blockEl) labelInput.value = newText;
      };
      const revert = () => {
        if (done) return;
        done = true;
        blockEl.removeEventListener('blur', commit);
        blockEl.contentEditable = 'false';
        blockEl.classList.remove('layout-editing');
        blockEl.textContent = origText;
      };
      blockEl.addEventListener('blur', commit);
      blockEl.addEventListener('keydown', function onKey(ke) {
        if (ke.key === 'Enter' && !ke.shiftKey) { ke.preventDefault(); blockEl.removeEventListener('keydown', onKey); blockEl.blur(); }
        if (ke.key === 'Escape') { ke.preventDefault(); blockEl.removeEventListener('keydown', onKey); revert(); }
      });
    });
  }

  // ─── Overlay box styling ───────────────────────────────────────────────────

  saveOverlayStyle(prop, val) {
    const slide = this.selectedOverlaySlide;
    const el    = this.selectedOverlayEl;
    if (!slide || !el) return;
    const ovId = el.dataset.overlayId;
    const ov   = (slide.overlays || []).find(o => o.id === ovId);
    if (!ov) return;
    this.selectedOverlayData = ov;
    this.pushUndo();
    ov[prop] = val;

    // Apply change live to the DOM element without a full re-render
    if (el) {
      if (prop === 'bgColor') {
        el.style.background = val === 'none' ? 'transparent' : val;
        if (val !== 'none') el.style.setProperty('--ov-bg', val);
        else el.style.removeProperty('--ov-bg');
      } else if (prop === 'borderColor') {
        el.style.border = val === 'none' ? '' : `${ov.borderWidth || 2}px solid ${val}`;
      } else if (prop === 'borderRadius') {
        el.style.borderRadius = val + 'px';
      } else if (prop === 'pointer') {
        el.classList.remove('overlay-pointer-left', 'overlay-pointer-right');
        if (val !== 'none') el.classList.add(`overlay-pointer-${val}`);
      }
    }

    this.saveMod(slide.id, 'overlays', JSON.parse(JSON.stringify(slide.overlays)));
    this.refreshOverlayOpts(ov);
  }
}
