'use strict';

const STAGE_W = 1280;
const STAGE_H = 720;

class LearningEngine {
  constructor() {
    this.module     = null;
    this.slideMap   = {};
    this.current    = null;
    this.history    = [];
    this.score      = 50;   // 0 = angry end, 100 = happy end
    this.layoutMode = location.search.includes('layout');
    this.prevSlide  = null; // used for same-bg detection

    // ── Storyline-style interactivity state ──────────────────────────────────
    this.vars       = {};        // module variables (set/adjust/conditions/%interpolation%)
    this.visited    = new Set(); // slide ids seen (menu ticks, progress, resume)
    this.states     = {};        // per-slide element states { "slideId:elId": "visited" }
    this.quiz       = { answers: {}, attempts: {} }; // question results by slide id
    this.audioEl    = null;      // single narration/effect channel
    this.timers     = [];        // pending timeline triggers, cleared on nav

    // ── Accessibility state ──────────────────────────────────────────────────
    this.reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.captionsOn   = true;      // learner can toggle with the CC button
    this.dialogStack  = [];        // open dialogs: { el, returnTo, close }
    this.ddPicked     = null;      // drag item picked up with the keyboard
  }

  // ─── Init ──────────────────────────────────────────────────────────────────

  async init() {
    try {
      // Preview tab opened by the editor's ▶ Play button: use the edited module.
      const params = new URLSearchParams(location.search);
      const stashed = params.has('preview') ? localStorage.getItem('hlm_preview_module') : null;
      if (stashed) {
        this.module = JSON.parse(stashed);
        this.isPreview = true;
      } else {
        // ?module=demo loads demo-module.json (the feature showcase); default module.json.
        const alt = (params.get('module') || '').replace(/[^a-z0-9-]/gi, '');
        const r = await fetch(alt ? `${alt}-module.json` : 'module.json', { cache: 'no-cache' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        this.module = await r.json();
      }
    } catch (e) {
      document.body.innerHTML = `<div class="load-error">Cannot load module.json — open via a local server, not file://<code>${e.message}</code></div>`;
      return;
    }

    for (const s of this.module.slides) this.slideMap[s.id] = s;
    document.title = this.module.title || document.title;

    // Variables: initial values from the module definition.
    for (const [k, v] of Object.entries(this.module.variables || {})) this.vars[k] = v;

    // LMS (SCORM 1.2) — no-op when not launched from an LMS.
    this.scorm = window.ScormAdapter ? new ScormAdapter() : null;
    this.scorm?.init();

    this.scaleStage();
    window.addEventListener('resize', () => this.scaleStage());
    // Belt and braces: if anything scrolls the stage, snap it back.
    const stageEl = document.getElementById('stage');
    stageEl?.addEventListener('scroll', () => { stageEl.scrollTop = 0; stageEl.scrollLeft = 0; });
    document.getElementById('stage-wrap')?.addEventListener('scroll', e => { e.currentTarget.scrollTop = 0; e.currentTarget.scrollLeft = 0; });
    window.addEventListener('beforeunload', () => { this.persistProgress(); this.scorm?.finish(); });

    // Accessibility: reduced motion makes every animation near-instant.
    if (this.module.reduceMotion === true) this.reduceMotion = true;
    if (this.reduceMotion) {
      document.body.classList.add('reduce-motion');
      gsap.globalTimeline?.timeScale(40);
    }
    try {
      const cc = localStorage.getItem('hlm-captions');
      if (cc !== null) this.captionsOn = cc === 'on';
    } catch { /* private mode */ }

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (this.ddPicked) { this.ddCancel?.(); return; }
        if (this.closeTopDialog()) return;
        if (document.getElementById('chrome-sidebar')?.classList.contains('open')) { this.setMenuOpen(false); return; }
        if (this.isPreview) { this.exitPreview(); return; }
      }
      if (this.layoutMode) return;
      // Space/ArrowRight advance the slide, but never steal keys from a control
      // the learner is using (a focused button, input, hotspot or drag item).
      const t = e.target;
      const onControl = t && t.closest && t.closest('button, input, textarea, select, a, [role="button"], [tabindex="0"]');
      const typing = t && t.matches && t.matches('input, textarea, select');
      if ((e.key === 'ArrowRight' && !typing) || (e.key === ' ' && !onControl)) {
        const cont = document.querySelector('#slide-layer .btn-primary.btn-continue:not([disabled])');
        if (cont && !this.dialogStack.length) { e.preventDefault(); cont.click(); }
      }
    });

    const popup = document.getElementById('hotspot-popup');
    if (popup) {
      popup.addEventListener('click', e => e.stopPropagation());
      document.getElementById('hotspot-popup-close')?.addEventListener('click', () => this.closeTopDialog());
    }

    if (this.layoutMode) {
      document.body.classList.add('layout-mode');
      window._layout = new LayoutEditor(this);
      window._layout.init();
    } else {
      this.initChrome();
      if (this.isPreview) this.initPreviewBar();
      this.preloadImages();
    }

    // Deep link (?slide=id) → resume prompt → start slide.
    const deepLink = new URLSearchParams(location.search).get('slide');
    const start = this.module.startSlide || this.module.slides[0].id;
    if (deepLink && this.slideMap[deepLink]) {
      this.goTo(deepLink);
    } else if (!this.layoutMode && this.maybeResume(start)) {
      // maybeResume navigated (or will after the prompt)
    } else {
      this.goTo(start);
    }
  }

  // ─── Stage scaling ─────────────────────────────────────────────────────────

  scaleStage() {
    // In the editor the Storyline-style shell owns the stage's size and zoom.
    if (this.layoutMode && window._studio) return window._studio.scaleStage();
    const hudEl   = document.getElementById('hud');
    const hudH    = (hudEl && !hudEl.classList.contains('hidden')) ? hudEl.offsetHeight : 0;
    const panelW  = this.layoutMode ? 280 : 0;
    const availW  = window.innerWidth  - panelW;
    // The player bar sits above the stage (the wrap is pushed down by its height).
    const chromeEl = document.getElementById('player-chrome');
    const chromeH = (!this.layoutMode && chromeEl && !chromeEl.classList.contains('hidden')) ? chromeEl.offsetHeight : 0;
    const availH  = window.innerHeight - hudH - chromeH;
    const scale   = Math.min(availW / STAGE_W, availH / STAGE_H);

    const stage   = document.getElementById('stage');
    const wrap    = document.getElementById('stage-wrap');
    const scaledW = Math.round(STAGE_W * scale);
    const scaledH = Math.round(STAGE_H * scale);

    stage.style.transform       = `scale(${scale})`;
    stage.style.transformOrigin = 'top left';
    // #stage is absolutely positioned, so center it with left/top (padding has no effect on it).
    const padX = Math.max(0, Math.round((availW - scaledW) / 2));
    const padY = Math.max(0, Math.round((availH - scaledH) / 2));
    stage.style.left            = padX + 'px';
    stage.style.top             = (hudH + padY) + 'px';
    wrap.style.paddingLeft      = '0px';
    wrap.style.paddingTop       = '0px';
    wrap.style.height           = (hudH + padY * 2 + scaledH) + 'px';
  }

  // ─── Navigation ────────────────────────────────────────────────────────────

  goTo(id, opts = {}) {
    const slide = this.slideMap[id];
    if (!slide) { console.error(`Slide "${id}" not found`); return; }

    if (!opts.skipHistory && this.current) this.history.push(this.current.id);
    this.current = slide;
    // instant: show the slide in its finished state (text already typed, no
    // speech animation, choices up at once), e.g. returning to a choice point
    // without replaying what the patient said.
    this._instant = !!opts.instant && !this.layoutMode;

    // Leaving a slide cancels its pending timeline triggers + narration,
    // and closes any open dialog (popup or modal layer).
    this.timers.forEach(t => clearTimeout(t));
    this.timers = [];
    this.stopAudio();
    this.resetDialogs();
    this.ddPicked = null;

    this.visited.add(id);
    if (!this.layoutMode) {
      this.persistProgress();
      this.updateChrome();
    }

    const render = () => {
      this.renderSlide(slide);
    };

    const color = opts.fadeColor || slide.fadeColor;
    const prev  = this.prevSlide;
    // slide.fadeDuration = total seconds (out + in); split 45% out / 55% in.
    const fd = Number(slide.fadeDuration) > 0 ? Number(slide.fadeDuration) : null;
    const outD = fd ? fd * 0.45 : undefined, inD = fd ? fd * 0.55 : undefined;
    if (color) {
      this.fadeToColor(color, render, outD, inD);
    } else if (!this.layoutMode && prev && !slide.keepLayer && slide.transition !== 'none' && this.backgroundChanges(prev, slide)
               && this.module.player?.fade !== false) {
      // Default transition when the background changes: a quick, soft fade
      // through dark. (Same-background moves already cross-fade their content.)
      this.fadeToColor(this.module.player?.fadeColor || '#1a1a2e', render, outD ?? 0.28, inD ?? 0.38);
    } else {
      render();
    }
  }

  // ─── Transitions ───────────────────────────────────────────────────────────

  backgroundChanges(a, b) {
    return (a.bg || '') !== (b.bg || '') || (a.bgColor || '') !== (b.bgColor || '');
  }

  fadeToColor(color, callback, outDur = 0.35, inDur = 0.45) {
    const ov = document.getElementById('transition-overlay');
    // A new navigation mid-fade replaces the old one (its render is skipped).
    this.fadeTl?.kill();
    ov.style.background = color;
    this.fadeTl = gsap.timeline()
      .to(ov, { opacity: 1, duration: outDur, ease: 'power2.inOut' })
      .call(callback)
      .to(ov, { opacity: 0, duration: inDur, ease: 'power2.inOut', delay: 0.06 });
  }

  // ─── HUD / Score ───────────────────────────────────────────────────────────

  showHUD() {
    document.getElementById('hud').classList.remove('hidden');
    this.scaleStage();
    this.animateMeter(false);

    const cfg = this.module.meter || {};
    const hi  = document.getElementById('face-happy');
    const ai  = document.getElementById('face-angry');
    if (cfg.happyFace) hi.src = cfg.happyFace;
    if (cfg.angryFace) ai.src = cfg.angryFace;
  }

  hideHUD() {
    document.getElementById('hud').classList.add('hidden');
    this.scaleStage();
  }

  updateScore(delta) {
    this.score = Math.max(0, Math.min(100, this.score + delta));
    this.animateMeter(true);
  }

  animateMeter(animate) {
    const thumb = document.getElementById('meter-thumb');
    const track = document.getElementById('meter-track');
    if (!thumb || !track) return;
    const meterName = this.module.meter?.label || 'Relationship';
    track.setAttribute('aria-label', `${meterName} meter: ${this.score} out of 100`);
    // score 100 = happy = left end (0%),  score 0 = angry = right end (100%)
    const pct     = (100 - this.score) / 100;
    const maxLeft = track.offsetWidth - thumb.offsetWidth;
    const left    = Math.round(pct * maxLeft);
    if (animate) {
      gsap.to(thumb, { left, duration: 0.7, ease: 'back.out(1.4)' });
    } else {
      thumb.style.left = left + 'px';
    }
  }

  // ─── Render dispatcher ─────────────────────────────────────────────────────

  renderSlide(slide) {
    const meterTypes = ['dialogue', 'choice'];
    // module.meter.show === false turns the happy/angry meter off module-wide.
    const meterOn = this.module.meter?.show !== false;
    if (meterOn && (meterTypes.includes(slide.type) || slide.showMeter)) {
      this.showHUD();
    } else {
      this.hideHUD();
    }

    const bg    = document.getElementById('bg-layer');
    const ov    = document.getElementById('slide-overlay');
    const layer = document.getElementById('slide-layer');
    const sameBg = this.prevSlide?.bg && this.prevSlide.bg === slide.bg;

    if (!sameBg) {
      // Full background swap
      bg.style.backgroundImage = slide.bg ? `url("${slide.bg}")` : 'none';
      bg.style.backgroundColor = slide.bgColor || '';
      ov.style.opacity = slide.overlay ?? 0;
      gsap.killTweensOf(bg);
      gsap.set(bg, { scale: 1, x: 0, y: 0, transformOrigin: '50% 50%' });
      if (slide.bgEffect === 'ken-burns' && !this.reduceMotion) {
        gsap.to(bg, { scale: 1.1, x: '-2%', duration: 14, ease: 'none' });
      } else if (slide.bgEffect === 'push-in' && !this.reduceMotion && !this.layoutMode) {
        // Timed walk-in: zoom toward a point (slide.bgZoom = {x, y, scale, duration} in %, s).
        const z = slide.bgZoom || {};
        gsap.set(bg, { transformOrigin: `${z.x ?? 50}% ${z.y ?? 50}%` });
        gsap.to(bg, { scale: z.scale ?? 2.4, duration: z.duration ?? 4, ease: z.ease ?? 'power1.in' });
      }
      // Background: described image (bgAlt) or decorative (hidden from screen readers).
      if (slide.bgAlt) {
        bg.setAttribute('role', 'img');
        bg.setAttribute('aria-label', this.t(slide.bgAlt));
        bg.removeAttribute('aria-hidden');
      } else {
        bg.removeAttribute('role');
        bg.removeAttribute('aria-label');
        bg.setAttribute('aria-hidden', 'true');
      }
      layer.innerHTML = '';
      this.renderContent(slide, layer);
      if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
      this.afterRender(slide);
    } else if (slide.keepLayer) {
      // Additive transition: keep persistent elements (character, static overlays),
      // surgically swap only what's new (bubble, card, overlays)
      const newOv = slide.overlay ?? 0;
      const curOv = parseFloat(ov.style.opacity) || 0;
      if (Math.abs(newOv - curOv) > 0.01) {
        gsap.to(ov, { opacity: newOv, duration: 0.65, ease: 'power2.inOut' });
      }
      // Remove elements that will be re-rendered; leave character if it shouldn't move
      if (slide.characterEnter !== 'none') {
        layer.querySelector('[data-editable="char"]')?.remove();
      }
      layer.querySelector('[data-editable="bubble"]')?.remove();
      layer.querySelector('[data-editable="card"]')?.remove();
      layer.querySelectorAll('.overlay-el').forEach(el => el.remove());
      layer.querySelector('#slide-layers-host')?.remove();
      layer.querySelectorAll('.hotspot-el').forEach(el => el.remove());
      this.renderContent(slide, layer);
      if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
      this.afterRender(slide);
    } else {
      // Same background — cross-fade content only, animate overlay if it changed
      const newOv = slide.overlay ?? 0;
      const curOv = parseFloat(ov.style.opacity) || 0;
      if (Math.abs(newOv - curOv) > 0.01) {
        gsap.to(ov, { opacity: newOv, duration: 0.65, ease: 'power2.inOut', delay: 0.3 });
      }
      // Elements marked `hold: true` that were already on screen (same id) stay put:
      // a copy covers the cross-fade, and the new one appears without an entrance.
      let ghost = null;
      const held = new Set();
      const heldPrev = new Map();   // id -> the outgoing element, for delayed reactions
      // transition: 'snap' — nothing fades: the old slide stays exactly as it is
      // until the switch, then the new one replaces it in a single frame.
      const snap = slide.transition === 'snap' && !this.layoutMode;
      if (snap) {
        for (const d of slide.elements || []) {
          if (!d.id) continue;
          const old = [...layer.querySelectorAll(`.slide-element[data-id="${CSS.escape(d.id)}"]`)]
            .sort((a, b) => parseFloat(getComputedStyle(b).opacity) - parseFloat(getComputedStyle(a).opacity))[0];
          if (!old || parseFloat(getComputedStyle(old).opacity) < 0.05) continue;
          // Same id on both slides: it's the same object, so no entrance.
          if (d.hold || d.enter === 'none' || d.reactAfter) { held.add(d.id); heldPrev.set(d.id, old); }
        }
        gsap.killTweensOf(layer);
        layer.innerHTML = '';
        layer.style.opacity = '';
        this._held = held;
        this._heldPrev = heldPrev;
        this.renderContent(slide, layer);
        this._held = null;
        this._heldPrev = null;
        // A held element whose picture changed (e.g. a new expression): keep the old
        // one showing until the new picture is decoded, then swap in a single frame.
        for (const [id, old] of heldPrev) {
          if (old.isConnected) continue;                       // already kept for a delayed reaction
          const el = layer.querySelector(`.slide-element[data-id="${CSS.escape(id)}"]`);
          if (!el || !el.querySelector('img') || !this.looksDifferent(old, el)) continue;
          gsap.killTweensOf(old);
          gsap.set(old, { opacity: 1 });
          old.setAttribute('aria-hidden', 'true');
          old.classList.add('react-prev');
          el.after(old);
          gsap.set(el, { opacity: 0 });
          this.whenImgReady(el).then(() => { if (el.isConnected) gsap.set(el, { opacity: 1 }); old.remove(); });
        }
        if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
        this.afterRender(slide);
        this.prevSlide = slide;
        this.updateIndicator(slide);
        return;
      }
      if (!this.layoutMode) {
        for (const d of slide.elements || []) {
          if (!d.hold || !d.id) continue;
          // If a reaction is still pending, two versions exist: carry over the visible one.
          const old = [...layer.querySelectorAll(`.slide-element[data-id="${CSS.escape(d.id)}"]`)]
            .sort((a, b) => parseFloat(getComputedStyle(b).opacity) - parseFloat(getComputedStyle(a).opacity))[0];
          if (!old) continue;
          if (!ghost) {
            ghost = document.createElement('div');
            ghost.className = layer.className + ' hold-ghost';
            ghost.setAttribute('aria-hidden', 'true');
            ghost.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
            layer.parentNode.insertBefore(ghost, layer.nextSibling);
          }
          const r = old.getBoundingClientRect();
          const c = old.cloneNode(true);
          c.style.opacity = getComputedStyle(old).opacity;
          ghost.appendChild(c);
          held.add(d.id);
          heldPrev.set(d.id, old);
        }
      }
      gsap.to(layer, {
        opacity: 0, duration: 0.26,
        onComplete: () => {
          layer.innerHTML = '';
          layer.style.opacity = '';
          this._held = held;
          this._heldPrev = heldPrev;
          this.renderContent(slide, layer);
          this._held = null;
          this._heldPrev = null;
          if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
          this.afterRender(slide);
          if (held.size) {
            // Held elements are fully visible at once; everything else fades in.
            gsap.set(layer, { opacity: 1 });
            for (const n of layer.children) {
              if (n.classList?.contains('slide-element') && held.has(n.dataset.id)) continue;
              gsap.from(n, { opacity: 0, duration: 0.32 });
            }
          } else {
            gsap.from(layer, { opacity: 0, duration: 0.32 });
          }
          ghost?.remove();
        }
      });
    }

    this.prevSlide = slide;
    this.updateIndicator(slide);
  }

  updateIndicator(slide) {
    this.updatePreviewBar(slide);
    const el = document.getElementById('slide-indicator');
    if (!el) return;
    const idx   = this.module.slides.findIndex(s => s.id === slide.id) + 1;
    const total = this.module.slides.length;
    el.textContent = `${idx} / ${total}  —  ${slide.id}`;
  }

  renderContent(slide, layer) {
    this.renderHotspots(slide, layer);
    switch (slide.type) {
      case 'title':    this.renderTitle(slide, layer);    break;
      case 'dialogue': this.renderDialogue(slide, layer); break;
      case 'choice':   this.renderChoice(slide, layer);   break;
      case 'info':     this.renderInfo(slide, layer);     break;
      case 'question': this.renderQuestion(slide, layer); break;
      case 'dragdrop': this.renderDragDrop(slide, layer); break;
      case 'results':  this.renderResults(slide, layer);  break;
      default:         this.renderElements(slide, layer); break;
    }
    this.renderOverlays(slide, layer);

    // Slide-layer container (Storyline-style layers stack above the base).
    const layersHost = this.el('div', 'slide-layers');
    layersHost.id = 'slide-layers-host';
    layer.appendChild(layersHost);
    for (const ly of slide.layers || []) {
      if (ly.visible) this.showLayer(slide, ly.id);
    }

    if (!this.layoutMode) {
      // Narration + timeline triggers fire when the slide's timeline starts.
      if (slide.audio?.src && slide.audio.autoplay !== false) this.playAudio(slide.audio.src, slide.audio.captions);
      this.fireTriggers(slide, 'timelineStart');
      for (const trg of slide.triggers || []) {
        if (trg.on === 'afterDelay') {
          const t = setTimeout(() => this.runActions(trg.do, slide), (trg.delay ?? 1) * 1000);
          this.timers.push(t);
        }
      }
    }
  }

  renderHotspots(slide, layer) {
    if (!slide.hotspots?.length) return;
    for (const hs of slide.hotspots) {
      const el = document.createElement('div');
      el.className = 'hotspot-el';
      if (hs.className) el.classList.add(...String(hs.className).split(/\s+/).filter(Boolean));
      el.dataset.hotspotId = hs.id;
      el.dataset.slide     = slide.id;
      el.style.left   = hs.x || '10%';
      el.style.top    = hs.y || '10%';
      el.style.width  = hs.w || '20%';
      el.style.height = hs.h || '15%';

      let tip = null;
      if (hs.tooltip) {
        if (this.layoutMode) {
          tip = document.createElement('div');
          tip.className = 'hotspot-tooltip';
          tip.textContent = hs.tooltip;
          el.appendChild(tip);
        } else {
          // Near the bottom of the slide the tip opens upward so it stays on screen.
          tip = this.attachTooltip(el, hs.tooltip, parseFloat(hs.y || 0) + parseFloat(hs.h || 0) > 62, null);
        }
      }

      const lbl = document.createElement('div');
      lbl.className = 'hotspot-label';
      lbl.textContent = hs.label || hs.id;
      el.appendChild(lbl);

      if (hs.showIf) { el.dataset.showIf = JSON.stringify(hs.showIf); this.paintConditional(el); }
      const hasClickTrigger = (slide.triggers || []).some(t => t.on === `click:${hs.id}`);
      if (!this.layoutMode && (hs.popup || hs.onClick || hasClickTrigger)) {
        el.dataset.elId = hs.id;
        this.makeActivatable(el, this.t(hs.label || hs.tooltip || hs.popup?.heading || 'More information'), () => {
          if (hs.popup) this.showHotspotPopup(hs, el);
          if (hs.onClick) this.runActions(hs.onClick, slide);
          this.fireTriggers(slide, `click:${hs.id}`);
          this.applyState(slide.id, hs.id, 'visited');
        });
        if (hs.popup) el.setAttribute('aria-haspopup', 'dialog');
        if (tip) el.setAttribute('aria-describedby', tip.id);
      } else if (tip && !this.layoutMode) {
        // Tooltip-only hotspot: keyboard users can still tab to it and hear the text.
        el.setAttribute('tabindex', '0');
        el.setAttribute('role', 'note');
        el.setAttribute('aria-label', this.t(hs.tooltip));
        el.style.cursor = 'help';
      } else {
        el.setAttribute('aria-hidden', 'true');
      }

      layer.appendChild(el);
    }
  }

  showHotspotPopup(hs, opener) {
    const popup = document.getElementById('hotspot-popup');
    if (!popup) return;
    const heading = document.getElementById('hotspot-popup-heading');
    const body    = document.getElementById('hotspot-popup-body');
    if (heading) heading.textContent = this.t(hs.popup?.heading || '');
    if (body)    body.textContent    = this.t(hs.popup?.body    || '');
    popup.classList.remove('hidden');
    this.openDialog(popup, () => popup.classList.add('hidden'), opener);
  }

  renderOverlays(slide, layer) {
    if (!slide.overlays?.length) return;
    for (const ov of slide.overlays) {
      const el = document.createElement('div');
      el.className = 'overlay-el';
      el.dataset.overlayId = ov.id;
      el.dataset.slide = slide.id;
      el.style.left  = ov.x  || '10%';
      el.style.top   = ov.y  || '10%';
      if (ov.w) el.style.width = ov.w;

      // Box styling
      if (ov.bgColor != null) {
        el.style.background = ov.bgColor === 'none' ? 'transparent' : ov.bgColor;
        if (ov.bgColor !== 'none') el.style.setProperty('--ov-bg', ov.bgColor);
      }
      if (ov.borderColor && ov.borderColor !== 'none') {
        el.style.border = `${ov.borderWidth || 2}px solid ${ov.borderColor}`;
      }
      if (ov.borderRadius != null) el.style.borderRadius = ov.borderRadius + 'px';
      if (ov.pointer && ov.pointer !== 'none') el.classList.add(`overlay-pointer-${ov.pointer}`);

      if (ov.type === 'text') {
        // Auto-contrast: default overlay text is white; on a light box that
        // would be unreadable, so switch to dark text (explicit colors still win).
        const darkText = this.needsDarkText(ov.bgColor);
        const autoColor = target => {
          if (!darkText) return;
          target.style.color = '#1a1a2e';
          target.style.textShadow = 'none';
        };
        if (ov.blocks?.length) {
          el.classList.add('overlay-multiblock');
          for (const block of ov.blocks) {
            const blockEl = document.createElement('div');
            blockEl.className = `overlay-block text-style-${block.style || 'body'}`;
            blockEl.dataset.overlayId = ov.id;
            blockEl.dataset.blockId   = block.id;
            blockEl.dataset.slide     = slide.id;
            this.setText(blockEl, block.text || '');
            autoColor(blockEl);
            this.applyTextStyles(blockEl, slide, `_ov_${ov.id}|${block.id}`);
            el.appendChild(blockEl);
          }
        } else {
          el.classList.add(`text-style-${ov.style || 'body'}`);
          this.setText(el, ov.text || 'Text');
          autoColor(el);
          this.applyTextStyles(el, slide, '_ov_' + ov.id);
        }
      } else if (ov.type === 'image') {
        const img = document.createElement('img');
        img.src = ov.src || '';
        img.alt = this.t(ov.alt || '');   // empty alt = decorative
        img.style.width = '100%';
        img.style.height = 'auto';
        img.style.display = 'block';
        el.appendChild(img);
      }
      this.bindElementTriggers(el, ov, slide);
      layer.appendChild(el);
      this.animateEnter(el, ov.enter || 'fade', ov.delay || 0);
    }
  }

  // ─── Typed slide renderers ─────────────────────────────────────────────────

  renderTitle(slide, layer) {
    const card = this.el('div', 'title-card', { 'data-editable': 'card', 'data-slide': slide.id });

    if (slide._cardPos) this.applyPos(card, slide._cardPos, true);

    if (slide.card?.title) {
      const h1 = this.el('h1', '', { 'data-editable-text': 'card.title', 'data-slide': slide.id });
      this.setText(h1, slide.card.title);
      this.applyTextStyles(h1, slide, 'card.title');
      card.appendChild(h1);
    }
    if (slide.card?.subtitle) {
      const p = this.el('p', 'title-subtitle', { 'data-editable-text': 'card.subtitle', 'data-slide': slide.id });
      this.setText(p, slide.card.subtitle);
      this.applyTextStyles(p, slide, 'card.subtitle');
      card.appendChild(p);
    }
    if (slide.next || slide.card?.cta) {
      const btn = this.el('button', 'btn-primary btn-continue', {
        'data-editable-btn': 'cta', 'data-editable-text': 'card.cta', 'data-slide': slide.id,
      });
      btn.textContent = slide.card?.cta || 'Continue';
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        this.goTo(slide.next, { fadeColor: slide.fadeColor });
      });
      this.applyBtnMod(btn, slide, 'cta');
      card.appendChild(btn);
    }

    layer.appendChild(card);
    this.animateEnter(card, slide.cardEnter || 'zoom-in', slide.cardDelay);
  }

  renderDialogue(slide, layer) {
    this.appendCharacter(slide, layer);

    const pointer = slide.bubblePointer || 'right';
    const bubble  = this.el('div', `speech-bubble pointer-${pointer}`, {
      'data-editable': 'bubble',
      'data-slide':    slide.id,
    });

    const pos = slide._bubblePos || {};
    bubble.style.left = pos.x || '3%';
    bubble.style.top  = pos.y || '18%';

    const p = this.el('p', 'bubble-text', { 'data-editable-text': 'text', 'data-slide': slide.id });
    this.setText(p, slide.text || '');
    this.applyTextStyles(p, slide, 'text');
    bubble.appendChild(p);

    if (slide.next) {
      const btn = this.el('button', 'btn-primary btn-continue', {
        'data-editable-btn': 'cta', 'data-editable-text': 'ctaLabel', 'data-slide': slide.id,
      });
      btn.textContent = slide.ctaLabel || 'Continue';
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        this.goTo(slide.next, { fadeColor: slide.fadeColor });
      });
      this.applyBtnMod(btn, slide, 'cta');
      bubble.appendChild(btn);
    }

    layer.appendChild(bubble);
    this.animateEnter(bubble, slide.bubbleEnter || 'slide-up', slide.bubbleDelay);
  }

  renderChoice(slide, layer) {
    this.appendCharacter(slide, layer);

    const card = this.el('div', 'choice-card', { 'data-editable': 'card', 'data-slide': slide.id });
    const pos  = slide._cardPos || {};
    card.style.left = pos.x || '3%';
    card.style.top  = pos.y || '12%';

    const avatar = this.module.protagonist?.avatar;
    if (avatar) {
      const img = this.el('img', 'protagonist-avatar', { alt: '' });
      img.src = avatar;
      card.appendChild(img);
    }

    const q = this.el('p', 'choice-question', { 'data-editable-text': 'question', 'data-slide': slide.id });
    this.setText(q, slide.question || '');
    this.applyTextStyles(q, slide, 'question');
    card.appendChild(q);

    const list = this.el('div', 'choices-list');
    (slide.choices || []).forEach((c, i) => {
      const bKey = `choice-${i}`;
      const btn = this.el('button', 'choice-btn', {
        'data-editable-text': `choices.${i}.label`,
        'data-editable-btn':  bKey,
        'data-slide':         slide.id,
      });
      this.setText(btn, c.label);
      this.applyTextStyles(btn, slide, `choices.${i}.label`);
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        if (c.score != null) this.updateScore(c.score);
        if (c.do) this.runActions(c.do, slide);
        if (c.goto) this.goTo(c.goto, { fadeColor: c.fadeColor });
      });
      this.applyBtnMod(btn, slide, bKey);
      list.appendChild(btn);
    });
    card.appendChild(list);

    layer.appendChild(card);
    this.animateEnter(card, slide.cardEnter || 'slide-up', slide.cardDelay);
  }

  renderInfo(slide, layer) {
    const card = this.el('div', 'info-card', { 'data-editable': 'card', 'data-slide': slide.id });
    if (slide._cardPos) this.applyPos(card, slide._cardPos, true);

    if (slide.heading) {
      const h2 = this.el('h2', '', { 'data-editable-text': 'heading', 'data-slide': slide.id });
      this.setText(h2, slide.heading);
      this.applyTextStyles(h2, slide, 'heading');
      card.appendChild(h2);
    }
    if (slide.text) {
      const p = this.el('p', '', { 'data-editable-text': 'text', 'data-slide': slide.id });
      this.setText(p, slide.text);
      this.applyTextStyles(p, slide, 'text');
      card.appendChild(p);
    }
    if (slide.next) {
      const btn = this.el('button', 'btn-primary btn-continue', {
        'data-editable-btn': 'cta', 'data-editable-text': 'ctaLabel', 'data-slide': slide.id,
      });
      btn.textContent = slide.ctaLabel || 'Continue';
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        this.goTo(slide.next, { fadeColor: slide.fadeColor });
      });
      this.applyBtnMod(btn, slide, 'cta');
      card.appendChild(btn);
    }

    layer.appendChild(card);
    this.animateEnter(card, slide.cardEnter || 'fade', slide.cardDelay);
  }

  appendCharacter(slide, layer) {
    if (!slide.character) return;
    // keepLayer + characterEnter:none means the character is already rendered from the previous slide
    if (slide.keepLayer && slide.characterEnter === 'none') return;
    const src = this.resolveCharacter(slide.character, slide.emotion);
    if (!src) return;

    const wrap = this.el('div', 'character-wrap', { 'data-editable': 'char', 'data-slide': slide.id });
    const pos  = slide._charPos || {};
    wrap.style.left   = pos.x      || '58%';
    // The layout editor saves a dragged character's position as y (top); honor
    // it so the player matches the editor. Otherwise stand on the floor.
    if (pos.y) { wrap.style.top = pos.y; wrap.style.bottom = ''; }
    else wrap.style.bottom = pos.bottom || '0';
    if (pos.width) wrap.style.width = pos.width;

    const img = this.el('img', 'character-img');
    img.src = src;
    img.alt = this.characterAlt(slide);
    wrap.appendChild(img);
    layer.appendChild(wrap);
    this.animateEnter(wrap, slide.characterEnter || 'slide-right', slide.charDelay);
  }

  /** Alt text for a character image: slide.characterAlt, else the character's
   *  alt / name plus the emotion shown ("Ms. Rivera, frustrated"). */
  characterAlt(slide) {
    if (slide.characterAlt != null) return this.t(slide.characterAlt);
    const c = (this.module.characters || {})[slide.character] || {};
    const base = c.alt || c.name || slide.character || '';
    const emo = slide.emotion && slide.emotion !== 'neutral' ? `, ${slide.emotion}` : '';
    return base + emo;
  }

  resolveCharacter(name, emotion) {
    const c = (this.module.characters || {})[name];
    if (!c) return null;
    return c.emotions?.[emotion || 'neutral'] || c.emotions?.neutral || c.default || null;
  }

  // ─── Legacy / custom slides (elements array) ───────────────────────────────

  renderElements(slide, layer) {
    const reactions = [];
    for (const def of slide.elements || []) {
      const el = this.makeEl(def);
      this.bindElementTriggers(el, def, slide);
      layer.appendChild(el);
      this.animateEl(el, def);
      if (this.layoutMode && window._layout) window._layout.makeLegacyDraggable(el, def, slide.id);
      const prev = def.reactAfter && this._heldPrev?.get(def.id);
      if (prev && !this.layoutMode && this.looksDifferent(prev, el)) reactions.push({ el, prev, def });
    }
    for (const r of reactions) this.deferReaction(r.el, r.prev, r.def, layer);

    if (slide.choices?.length) {
      const wrap = this.el('div', 'legacy-choices');
      const at = slide.choicesAt; // optional {x, y, w} in % — otherwise centered at the bottom
      if (at) {
        wrap.classList.add('choices-at');
        wrap.style.left = `${at.x}%`; wrap.style.top = `${at.y}%`; wrap.style.bottom = 'auto';
        if (at.w) wrap.style.width = `${at.w}%`;
      }
      for (const c of slide.choices) {
        const btn = this.el('button', 'choice-btn');
        this.setText(btn, c.label);
        if (c.showIf) { btn.dataset.showIf = JSON.stringify(c.showIf); this.paintConditional(btn); }
        btn.addEventListener('click', () => {
          if (this.layoutMode) return;
          if (c.score != null) this.updateScore(c.score);
          if (c.do) this.runActions(c.do, slide);
          if (c.goto) this.goTo(c.goto, { fadeColor: c.fadeColor });
        });
        wrap.appendChild(btn);
      }
      layer.appendChild(wrap);
      gsap.set(wrap, { xPercent: at ? 0 : -50, opacity: 0, y: 20 });
      gsap.to(wrap, { opacity: 1, y: 0, duration: 0.5, delay: this._instant ? 0 : (slide.choiceDelay ?? 1.4), ease: 'power2.out' });
      if (this.layoutMode && window._layout?.makeChoicesDraggable) window._layout.makeChoicesDraggable(wrap, slide);
    }

    if (slide.next) {
      const btn = this.el('button', 'btn-primary btn-continue legacy-continue');
      btn.textContent = slide.nextLabel || 'Continue';
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        this.goTo(slide.next, { fadeColor: slide.fadeColor });
      });
      layer.appendChild(btn);
      gsap.set(btn, { xPercent: -50, opacity: 0 });
      gsap.to(btn, { opacity: 1, duration: 0.5, delay: 0.8, ease: 'power2.out' });
    }
  }

  makeEl(def) {
    const el = document.createElement('div');
    el.className = `slide-element type-${def.type}`;
    if (def.id) el.dataset.id = def.id;

    el.style.left = `${def.x ?? 10}%`;
    el.style.top  = `${def.y ?? 10}%`;
    if (def.w) el.style.width  = `${def.w}%`;
    if (def.h) el.style.height = `${def.h}%`;
    if (def.animDelay != null) el.style.animationDelay = `${def.animDelay}s`;
    // Per-element text styling set in the editor (alignment, size, color, bold…).
    if (def.textStyle && typeof def.textStyle === 'object') Object.assign(el.style, def.textStyle);

    switch (def.type) {
      case 'text':
        el.classList.add(`text-style-${def.style || 'body'}`);
        // %var% in element text fills in live (values are HTML-escaped); the editor shows the raw text.
        if (!this.layoutMode && /%[a-zA-Z0-9_.]+%/.test(def.content || '')) {
          el.dataset.tplHtml = def.content;
          el.innerHTML = this.tHtml(def.content);
        } else {
          el.innerHTML = def.content || '';
        }
        break;
      case 'input': {
        // A text box the learner types into; what they type is stored in def.saveTo as they type.
        el.classList.add(`text-style-${def.style || 'input'}`);
        const box = document.createElement(def.multiline === false ? 'input' : 'textarea');
        box.className = 'el-input';
        box.setAttribute('aria-label', def.label || 'Your answer');
        if (def.placeholder) box.placeholder = def.placeholder;
        if (def.maxLength) box.maxLength = def.maxLength;
        box.value = def.saveTo ? String(this.vars[def.saveTo] ?? '') : '';
        if (def.saveTo) box.dataset.saveTo = def.saveTo;
        if (this.layoutMode) box.readOnly = true;
        else if (def.saveTo) box.addEventListener('input', () => this.setVar(def.saveTo, box.value));
        el.appendChild(box);
        break;
      }
      case 'typewriter':
        el.classList.add(`text-style-${def.style || 'chat'}`);
        // Screen readers get the whole line at once, not letter by letter.
        // The whole line is laid out up front (the unrevealed part is invisible),
        // so words never jump to the next line while typing.
        el.innerHTML = `<span class="sr-only"></span><span class="tw-text" aria-hidden="true"><span class="tw-shown"></span><span class="cursor tw-cursor">|</span><span class="tw-rest"></span></span>`;
        el.querySelector('.sr-only').textContent = def.content || '';
        el.querySelector('.tw-rest').textContent = def.content || '';
        break;
      case 'image': {
        const img = document.createElement('img');
        img.src = def.src || '';
        img.alt = def.alt || '';
        // imgScaleX: squeeze/stretch the picture sideways (to match a sibling image's frame).
        if (def.imgScaleX) img.style.transform = `scaleX(${def.imgScaleX})`;
        el.appendChild(img);
        break;
      }
      case 'button': {
        const btn = document.createElement('button');
        btn.className = def.style === 'choice' ? 'choice-btn' : 'btn-primary';
        btn.textContent = def.label || '';
        btn.addEventListener('click', () => { if (def.goto && !this.layoutMode) this.goTo(def.goto); });
        el.appendChild(btn);
        break;
      }
    }
    if (def.className) el.classList.add(...String(def.className).split(/\s+/).filter(Boolean));
    if (def.live) { el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); }
    if (def.showIf) { el.dataset.showIf = JSON.stringify(def.showIf); this.paintConditional(el); }
    // Hover/focus/tap tip. Skipped in the editor so it never ends up inside edited text.
    if (def.tooltip && !this.layoutMode) {
      el.classList.add('has-tip');
      this.attachTooltip(el, def.tooltip, (def.y ?? 0) + (def.h ?? 0) > 62,
                         el.querySelector('button') || el);
    }
    return el;
  }

  /** Adds a tooltip that shows on hover, keyboard focus, and tap (touch screens can't hover). */
  attachTooltip(host, text, above, focusTarget) {
    const tip = document.createElement('div');
    tip.className = 'hotspot-tooltip' + (above ? ' tip-above' : '');
    tip.id = 'tip-' + Math.random().toString(36).slice(2, 9);
    tip.setAttribute('role', 'tooltip');
    tip.textContent = this.t(text);
    host.appendChild(tip);
    if (focusTarget) {
      if (focusTarget === host && !host.hasAttribute('tabindex')) host.setAttribute('tabindex', '0');
      focusTarget.setAttribute('aria-describedby', tip.id);
    }
    host.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'touch') return;
      host.classList.add('tip-open');
      clearTimeout(host._tipTimer);
      host._tipTimer = setTimeout(() => host.classList.remove('tip-open'), 2800);
    });
    return tip;
  }

  /** showIf: [{var, op, value}] (ANDed). Hidden in play mode when false; outlined in layout mode. */
  paintConditional(el) {
    let conds;
    try { conds = JSON.parse(el.dataset.showIf || '[]'); } catch { conds = []; }
    if (this.layoutMode) { el.classList.add('cond-el'); el.title = 'Shown only when: ' + conds.map(c => `${c.var} ${c.op || '=='} ${c.value}`).join(' AND '); return; }
    const wasHidden = el.classList.contains('cond-hidden');
    el.classList.toggle('cond-hidden', !conds.every(c => this.evalCondition(c)));
    // A text box that appears later (e.g. a second box for revising a note) picks up the current text.
    if (wasHidden && !el.classList.contains('cond-hidden')) {
      const box = el.querySelector?.('.el-input[data-save-to]');
      if (box) box.value = String(this.vars[box.dataset.saveTo] ?? '');
    }
  }

  refreshConditional() {
    document.querySelectorAll('[data-show-if]').forEach(el => this.paintConditional(el));
  }

  animateEl(el, def) {
    let enter = def.enter ?? 'fade';
    if (this._held?.has(def.id)) enter = 'none';
    if (this._instant && !el.closest?.('.slide-layer-el')) {
      enter = 'none';
      def = { ...def, delay: 0 };
      if (def.style === 'speech-pop') { el.style.display = 'none'; return; }
    }
    const delay = def.delay  ?? 0;
    const dur   = def.duration ?? 0.65;
    const cx    = def.center ?? false;

    if (enter === 'none') {
      gsap.set(el, { opacity: 1, ...(cx ? { xPercent: -50 } : {}) });
      if (def.type === 'typewriter') {
        // Honor the delay: the text starts typing after `delay` seconds.
        if (delay > 0 && !this.layoutMode) {
          const t = setTimeout(() => { if (el.isConnected) this.typewrite(el, def); }, delay * 1000);
          this.timers?.push(t);
        } else this.typewrite(el, def);
      }
      return;
    }

    const init = { opacity: 0, ...(cx ? { xPercent: -50 } : {}) };
    if (enter === 'slide-left')  init.x     = -80;
    if (enter === 'slide-right') init.x     =  80;
    if (enter === 'slide-up')    init.y     =  55;
    if (enter === 'slide-down')  init.y     = -55;
    if (enter === 'zoom-in')     init.scale =  0.82;
    if (enter === 'zoom-out')    init.scale =  1.18;
    if (enter === 'fly-left')  { init.x = -760; init.opacity = 1; }   // flies in from off-stage left
    gsap.set(el, init);

    const to = {
      opacity: 1, x: 0, y: 0, scale: 1,
      ...(cx ? { xPercent: -50 } : {}),
      duration: enter === 'fly-left' ? (def.duration ?? 1.1) : dur, delay,
      ease: enter === 'fly-left' ? 'power3.out' : 'power2.out',
    };
    if (def.type === 'typewriter') to.onComplete = () => this.typewrite(el, def);
    gsap.to(el, to);
  }

  typewrite(el, def) {
    const shown  = el.querySelector('.tw-shown');
    const rest   = el.querySelector('.tw-rest');
    const cursor = el.querySelector('.cursor');
    const text   = def.content || '';
    const done = () => { el.dataset.twDone = '1'; el.dispatchEvent(new Event('tw-done')); };
    if (!shown || !rest) return;
    if (this.reduceMotion || (this._instant && !el.closest('.slide-layer-el'))) {
      shown.textContent = text; rest.textContent = '';
      if (cursor) cursor.style.opacity = 0;
      done();
      return;
    }
    let i = 0;
    const tick = setInterval(() => {
      if (!el.isConnected) { clearInterval(tick); return; }
      if (i < text.length) {
        i++;
        shown.textContent = text.slice(0, i);
        rest.textContent  = text.slice(i);
      } else {
        clearInterval(tick);
        done();
        setTimeout(() => cursor && gsap.to(cursor, { opacity: 0, duration: 0.3 }), 1100);
      }
    }, def.speed ?? 25);
  }

  // ─── Delayed reactions (e.g. a patient reacting once a line has appeared) ──

  /** Resolves once the element's picture (if any) is loaded and decoded (max 1.5 s). */
  whenImgReady(el) {
    const img = el?.querySelector?.('img');
    if (!img || !img.getAttribute('src')) return Promise.resolve();
    const loaded = (img.complete && img.naturalWidth)
      ? Promise.resolve()
      : new Promise(res => { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); });
    const ready = loaded.then(() => img.decode?.().catch(() => {}));
    return Promise.race([ready, new Promise(res => setTimeout(res, 1500))]);
  }

  /** Load and decode every picture the module uses, so sprite swaps are instant. */
  preloadImages() {
    const srcs = new Set();
    const walk = o => {
      if (typeof o === 'string') { if (/\.(png|webp|jpe?g|gif|svg)$/i.test(o)) srcs.add(o); }
      else if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') Object.values(o).forEach(walk);
    };
    walk(this.module);
    this._preloaded = [...srcs].map(src => { const i = new Image(); i.src = src; i.decode?.().catch(() => {}); return i; });
  }

  looksDifferent(a, b) {
    const src = n => n.querySelector('img')?.getAttribute('src') || '';
    return src(a) !== src(b) || a.style.left !== b.style.left || a.style.top !== b.style.top || a.style.width !== b.style.width;
  }

  /** Keep the previous slide's version of an element on screen until the
   *  typewriter named by def.reactAfter finishes, then crossfade to the new one. */
  deferReaction(el, prev, def, layer) {
    prev.setAttribute('aria-hidden', 'true');
    prev.classList.add('react-prev');
    gsap.killTweensOf(prev);
    gsap.set(prev, { opacity: 1 });
    el.after(prev);
    gsap.set(el, { opacity: 0 });
    let fired = false;
    const go = () => {
      if (fired || !el.isConnected) return;
      fired = true;
      // Swap only once the new picture is decoded, so there's never an empty frame.
      this.whenImgReady(el).then(() => {
        if (!el.isConnected) return;
        const dur = def.reactDuration ?? 0.45;
        if (dur <= 0) { gsap.set(el, { opacity: 1 }); prev.remove(); return; }
        gsap.to(el,   { opacity: 1, duration: dur, ease: 'power1.inOut' });
        gsap.to(prev, { opacity: 0, duration: dur, ease: 'power1.inOut', onComplete: () => prev.remove() });
      });
    };
    // If Lingo's "speaking" dots are on this slide, the patient reacts a beat after
    // the dots have played (translation heard, THEN the expression shifts).
    // reactBeat = seconds after the dots pop in (they show ~0.3s–1.4s of their 1.7s run).
    const pop = layer.querySelector('.text-style-speech-pop');
    const popDelay = pop ? parseFloat(pop.style.animationDelay) : NaN;
    if (pop && !Number.isNaN(popDelay) && !this.reduceMotion) {
      this.timers.push(setTimeout(go, (popDelay + (def.reactBeat ?? 1.35)) * 1000));
    } else {
      const wait = (def.reactDelay ?? 0.3) * 1000;
      const tw = layer.querySelector(`.slide-element[data-id="${CSS.escape(def.reactAfter)}"]`);
      if (tw && !tw.dataset.twDone) tw.addEventListener('tw-done', () => this.timers.push(setTimeout(go, wait)), { once: true });
      else this.timers.push(setTimeout(go, wait));
    }
    this.timers.push(setTimeout(go, 15000));   // safety net
  }

  // ─── Animations ────────────────────────────────────────────────────────────

  animateEnter(el, type, delay = 0) {
    const dur = 0.48, ease = 'power2.out';
    const d   = delay || 0;
    switch (type) {
      case 'none':        break; // instant — element already visible
      case 'fade':        gsap.from(el, { opacity: 0, duration: dur, delay: d, ease }); break;
      case 'slide-up':    gsap.from(el, { y: 52,  opacity: 0, duration: dur, delay: d, ease }); break;
      case 'slide-down':  gsap.from(el, { y: -52, opacity: 0, duration: dur, delay: d, ease }); break;
      case 'slide-left':  gsap.from(el, { x: -72, opacity: 0, duration: dur, delay: d, ease }); break;
      case 'fly-left':    gsap.from(el, { x: -720, duration: def.duration ?? 1.0, delay: d, ease: 'power3.out' }); break;
      case 'slide-right': gsap.from(el, { x: 72,  opacity: 0, duration: dur, delay: d, ease }); break;
      case 'zoom-in':     gsap.from(el, { scale: 0.86, opacity: 0, duration: dur, delay: d, ease: 'back.out(1.4)' }); break;
      case 'zoom-out':    gsap.from(el, { scale: 1.14, opacity: 0, duration: dur, delay: d, ease }); break;
    }
  }

  // ─── Variables & interpolation ─────────────────────────────────────────────

  /** Replace %varName% references with live values (plus %score%). */
  t(str) {
    if (typeof str !== 'string' || !str.includes('%')) return str ?? '';
    return str.replace(/%([a-zA-Z0-9_.]+)%/g, (m, name) => {
      if (name === 'score')      return String(this.score);
      if (name === 'quizScore')  return String(this.quizScore().pct);
      if (name === 'quizPoints') return String(this.quizScore().points);
      return this.vars[name] !== undefined ? String(this.vars[name]) : m;
    });
  }

  setVar(name, value) {
    this.vars[name] = value;
    this.refreshInterpolated();
    this.refreshConditional();
  }

  /** Like t(), but for HTML element text: values are escaped and line breaks kept. */
  tHtml(str) {
    const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>');
    return String(str || '').replace(/%([a-zA-Z0-9_.]+)%/g, m => { const v = this.t(m); return v === m ? m : esc(v); });
  }

  /** Re-render live %var% text without rebuilding the slide. */
  refreshInterpolated() {
    document.querySelectorAll('[data-tpl]').forEach(el => {
      el.textContent = this.t(el.dataset.tpl);
    });
    document.querySelectorAll('[data-tpl-html]').forEach(el => {
      // Rebuild only when the text actually changed, so CSS animations inside
      // (e.g. Maya's typing dots) don't restart on every keystroke elsewhere.
      const html = this.tHtml(el.dataset.tplHtml);
      if (el._lastHtml !== html) { el.innerHTML = html; el._lastHtml = html; }
    });
  }

  /** Set text + remember the template so variable changes update it live. */
  setText(el, raw) {
    el.textContent = this.t(raw);
    if (typeof raw === 'string' && raw.includes('%')) el.dataset.tpl = raw;
  }

  // ─── Triggers, actions, conditions (the Storyline heart) ──────────────────

  /** Run a slide's triggers for one event ("timelineStart", "click:<id>"…). */
  fireTriggers(slide, event) {
    for (const trg of slide.triggers || []) {
      if (trg.on === event) this.runActions(trg.do, slide);
    }
  }

  evalCondition(c) {
    const left = c.var === 'score' ? this.score
      : c.var === 'quizScore' ? this.quizScore().pct
      : this.vars[c.var];
    const right = c.value;
    switch (c.op || '==') {
      case '==': return left == right;   // eslint-disable-line eqeqeq
      case '!=': return left != right;   // eslint-disable-line eqeqeq
      case '>':  return Number(left) >  Number(right);
      case '>=': return Number(left) >= Number(right);
      case '<':  return Number(left) <  Number(right);
      case '<=': return Number(left) <= Number(right);
      default:   return false;
    }
  }

  /** Execute an action list. Each action may carry `if: [conditions]` (AND). */
  runActions(actions, slide) {
    for (const a of actions || []) {
      if (a.if && !a.if.every(c => this.evalCondition(c))) continue;
      switch (a.action) {
        case 'set':        this.setVar(a.var, a.from != null ? this.vars[a.from] : a.value); break; // "from": copy another variable
        case 'adjust':     this.setVar(a.var, (Number(this.vars[a.var]) || 0) + Number(a.value ?? 1)); break;
        case 'toggle':     this.setVar(a.var, !this.vars[a.var]); break;
        case 'score':      this.updateScore(Number(a.value) || 0); break;
        case 'goto':       this.goTo(a.slide, { fadeColor: a.fadeColor, instant: a.instant }); return; // nav ends the list
        case 'back':       this.goBack(); return;
        case 'showLayer':  this.showLayer(slide, a.layer); break;
        case 'hideLayer':  this.hideLayer(a.layer); break;
        case 'setState':   this.applyState(slide.id, a.target, a.state); break;
        case 'playAudio':  this.playAudio(a.src, a.captions); break;
        case 'stopAudio':  this.stopAudio(); break;
        case 'resetQuiz':  this.quiz = { answers: {}, attempts: {} }; break;
        case 'complete':   this.scorm?.setStatus(a.status || 'completed'); this.persistProgress(); break;
        case 'checkText': { // run a text-checks.js check on a variable; it returns variables to set
          const check = (typeof window !== 'undefined' && window.TEXT_CHECKS || {})[a.check];
          if (!check) { console.warn('Unknown text check', a.check); break; }
          const result = check(String(this.vars[a.var] ?? '')) || {};
          for (const [k, v] of Object.entries(result)) if (!k.startsWith('_')) this.setVar(k, v);
          break;
        }
        case 'grade':      // scored answer on a "graded" slide; only the first answer counts
          if (!this.quiz.answers[slide.id]?.submitted) {
            const pts = Number(slide.points ?? 10);
            this.quiz.answers[slide.id] = { chosen: a.choice ?? null, correct: !!a.correct, points: a.correct ? pts : 0, submitted: true };
            this.persistProgress();
          }
          break;
        default: console.warn('Unknown action', a);
      }
    }
  }

  goBack() {
    // Skip slides that move on by themselves (e.g. Lingo typing a line), or Back
    // would land on one and get carried forward again.
    const autoAdvances = id => (this.module.slides.find(s => s.id === id)?.triggers || [])
      .some(t => t.on === 'afterDelay' && (t.do || []).some(a => a.action === 'goto'));
    let prev = this.history.pop();
    while (prev && autoAdvances(prev) && this.history.length) prev = this.history.pop();
    if (prev) this.goTo(prev, { skipHistory: true });
  }

  // ─── Slide layers ──────────────────────────────────────────────────────────

  layerDef(slide, layerId) {
    return (slide.layers || []).find(l => l.id === layerId) || null;
  }

  showLayer(slide, layerId) {
    const def = this.layerDef(slide, layerId);
    const host = document.getElementById('slide-layers-host');
    if (!def || !host) return;
    this.hideLayer(layerId); // never double-stack the same layer
    // A layer that replaces one just closed (e.g. switching Lingo's mode tabs)
    // appears instantly: no pop-in, so it reads as the same screen changing.
    const instant = performance.now() - (this._layerHiddenAt || 0) < 80;

    const wrap = this.el('div', 'slide-layer-el', { 'data-layer-id': layerId });
    if (def.className) wrap.classList.add(...String(def.className).split(/\s+/).filter(Boolean));
    if (instant) wrap.classList.add('layer-instant');
    if (def.modal) {
      wrap.classList.add('layer-modal');
      const scrim = this.el('div', 'layer-scrim');
      if (def.dismissable !== false) scrim.addEventListener('click', () => this.hideLayer(layerId));
      wrap.appendChild(scrim);
    }
    if (def.hideBase) document.getElementById('slide-layer').classList.add('base-hidden');

    const content = this.el('div', 'layer-content');
    wrap.appendChild(content);
    // A layer renders like a miniature slide: overlays + elements + hotspots.
    this.renderOverlays({ ...def, id: `${slide.id}~${layerId}` }, content);
    for (const elDef of def.elements || []) {
      const el = this.makeEl(elDef);
      this.bindElementTriggers(el, elDef, slide);
      content.appendChild(el);
      this.animateEl(el, instant ? { ...elDef, enter: 'none', delay: 0 } : elDef);
    }
    if (def.closeButton !== false && def.modal) {
      const x = this.el('button', 'layer-close', { 'aria-label': 'Close' });
      x.textContent = '✕';
      x.addEventListener('click', () => this.hideLayer(layerId));
      content.appendChild(x);
    }
    host.appendChild(wrap);
    if (!instant) this.animateEnter(wrap, def.enter || 'fade');
    if (!this.layoutMode) {
      const label = this.t(def.label || ({ correct: 'Correct', incorrect: 'Incorrect', tryAgain: 'Try again' })[layerId] || layerId);
      if (def.modal) {
        // Modal layer = dialog: focus moves in, background goes inert, Escape closes.
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-label', label);
        this.openDialog(wrap, () => this.hideLayer(layerId, true));
      } else {
        // Non-modal layer (e.g. feedback): announce its text.
        this.announce(`${label}. ${content.textContent.replace('✕', '').trim()}`);
      }
      this.fireTriggers(slide, `layerShow:${layerId}`);
    }
  }

  hideLayer(layerId, fromDialog) {
    document.querySelectorAll(`[data-layer-id="${CSS.escape(layerId)}"]`).forEach(el => {
      if (!fromDialog) {
        const d = this.dialogStack.find(x => x.el === el);
        if (d) { this.closeDialog(d); return; }
      }
      el.remove();
      this._layerHiddenAt = performance.now();
    });
    if (!document.querySelector('.slide-layer-el')) {
      document.getElementById('slide-layer')?.classList.remove('base-hidden');
    }
  }

  // ─── Object states ─────────────────────────────────────────────────────────

  applyState(slideId, targetId, stateName) {
    this.states[`${slideId}:${targetId}`] = stateName;
    const el = document.querySelector(`[data-el-id="${CSS.escape(targetId)}"]`);
    if (el) this.paintState(el, stateName);
  }

  paintState(el, stateName) {
    [...el.classList].filter(c => c.startsWith('state-')).forEach(c => el.classList.remove(c));
    if (stateName && stateName !== 'normal') el.classList.add(`state-${stateName}`);
  }

  /** Wire an element definition's id, saved state, and click triggers. */
  bindElementTriggers(el, def, slide) {
    if (!def.id) return;
    el.dataset.elId = def.id;
    const saved = this.states[`${slide.id}:${def.id}`];
    if (saved) this.paintState(el, saved);
    const hasClick = (slide.triggers || []).some(t => t.on === `click:${def.id}`) || def.onClick;
    const innerBtn = def.type === 'button' ? el.querySelector('button') : null;
    if (hasClick && !this.layoutMode && innerBtn) {
      // Buttons run their actions on the real <button> (no nested role=button wrapper).
      innerBtn.addEventListener('click', () => {
        if (def.onClick) this.runActions(def.onClick, slide);
        this.fireTriggers(slide, `click:${def.id}`);
      });
    } else if (hasClick && !this.layoutMode) {
      el.classList.add('has-trigger');
      const label = def.label || def.alt || (el.textContent || '').trim() || def.id;
      this.makeActivatable(el, this.t(label), () => {
        if (def.autoVisited !== false) this.applyState(slide.id, def.id, 'visited');
        if (def.onClick) this.runActions(def.onClick, slide);
        this.fireTriggers(slide, `click:${def.id}`);
      });
    }
  }

  // ─── Question & results slides (assessment) ────────────────────────────────

  renderQuestion(slide, layer) {
    this.appendCharacter(slide, layer);
    const card = this.el('div', 'question-card', { 'data-editable': 'card', 'data-slide': slide.id });
    if (slide._cardPos) this.applyPos(card, slide._cardPos, true);

    const qId = `q-${slide.id}`;
    const q = this.el('p', 'question-text', { 'data-editable-text': 'question', 'data-slide': slide.id, id: qId });
    this.setText(q, slide.question || '');
    this.applyTextStyles(q, slide, 'question');
    card.appendChild(q);

    const multi = slide.mode === 'multiple';
    if (slide.mode !== 'text') {
      const hint = this.el('p', 'sr-only', { id: `${qId}-hint` });
      hint.textContent = multi ? 'Select all that apply, then choose Submit.' : 'Select one answer, then choose Submit.';
      card.appendChild(hint);
    }
    const chosen = new Set(this.quiz.answers[slide.id]?.chosen || []);
    const already = this.quiz.answers[slide.id]?.submitted;

    // Text-entry mode: a typed answer instead of options.
    if (slide.mode === 'text') {
      const input = this.el('input', 'q-input', { 'aria-labelledby': qId });
      input.type = 'text';
      input.placeholder = slide.placeholder || 'Type your answer\u2026';
      if (already) { input.value = this.quiz.answers[slide.id]?.chosen || ''; input.disabled = true; }
      card.appendChild(input);

      const submitT = this.el('button', 'btn-primary btn-submit');
      submitT.textContent = slide.submitLabel || 'Submit';
      if (already) submitT.disabled = true;
      const doSubmit = () => {
        if (this.layoutMode || !input.value.trim()) return;
        if (slide.saveTo) this.setVar(slide.saveTo, input.value.trim());
        const correct = this.textMatches(slide, input.value);
        this.applyGrade(slide, correct, { chosen: input.value.trim() }, card);
      };
      submitT.addEventListener('click', doSubmit);
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.stopPropagation(); doSubmit(); } });
      card.appendChild(submitT);

      layer.appendChild(card);
      this.animateEnter(card, slide.cardEnter || 'slide-up', slide.cardDelay);
      return;
    }

    const list = this.el('div', 'question-options', {
      role: 'group', 'aria-labelledby': qId, 'aria-describedby': `${qId}-hint`,
    });
    (slide.options || []).forEach((opt, i) => {
      const btn = this.el('button', 'option-btn', { 'data-editable-text': `options.${i}.label`, 'data-slide': slide.id });
      this.setText(btn, opt.label);
      btn.setAttribute('aria-pressed', chosen.has(i) ? 'true' : 'false');
      if (chosen.has(i)) btn.classList.add('selected');
      if (already) btn.disabled = true;
      btn.addEventListener('click', () => {
        if (this.layoutMode || already) return;
        if (multi) {
          btn.classList.toggle('selected');
          chosen.has(i) ? chosen.delete(i) : chosen.add(i);
        } else {
          list.querySelectorAll('.option-btn').forEach(b => {
            b.classList.remove('selected');
            b.setAttribute('aria-pressed', 'false');
          });
          btn.classList.add('selected');
          chosen.clear(); chosen.add(i);
        }
        btn.setAttribute('aria-pressed', btn.classList.contains('selected') ? 'true' : 'false');
      });
      list.appendChild(btn);
    });
    card.appendChild(list);

    const submit = this.el('button', 'btn-primary btn-submit');
    submit.textContent = slide.submitLabel || 'Submit';
    if (already) submit.disabled = true;
    submit.addEventListener('click', () => {
      if (this.layoutMode) return;
      if (!chosen.size) { this.announce('Choose an answer first.'); return; }
      this.gradeQuestion(slide, [...chosen], card);
    });
    card.appendChild(submit);

    layer.appendChild(card);
    this.animateEnter(card, slide.cardEnter || 'slide-up', slide.cardDelay);
  }

  gradeQuestion(slide, chosen, card) {
    const correctSet = new Set(slide.correct || []);
    const correct = chosen.length === correctSet.size && chosen.every(i => correctSet.has(i));
    this.applyGrade(slide, correct, { chosen }, card, () => {
      // Not by color alone: a visible ✓/✗ (CSS) plus words for screen readers.
      card.querySelectorAll('.option-btn').forEach((b, i) => {
        let note = '';
        if (correctSet.has(i)) { b.classList.add('reveal-correct'); note = chosen.includes(i) ? ' (correct, your answer)' : ' (correct answer)'; }
        else if (chosen.includes(i)) { b.classList.add('reveal-incorrect'); note = ' (incorrect, your answer)'; }
        if (note && b.appendChild) {
          const s = this.el('span', 'sr-only');
          s.textContent = note;
          b.appendChild(s);
        }
      });
    });
  }

  /** Shared grading flow: attempts, feedback layers, lockout, LMS persist. */
  applyGrade(slide, correct, record, card, revealFn) {
    const attempts = (this.quiz.attempts[slide.id] || 0) + 1;
    this.quiz.attempts[slide.id] = attempts;
    const maxAttempts = slide.attempts ?? 1;
    const outOfTries = attempts >= maxAttempts;

    if (correct || outOfTries) {
      this.quiz.answers[slide.id] = {
        ...record, correct,
        points: correct ? (slide.points ?? 10) : 0,
        submitted: true,
      };
      card.querySelectorAll('.option-btn, .btn-submit, .q-input').forEach(b => (b.disabled = true));
      if (revealFn) revealFn();
      this.persistProgress();
    }

    const layerId = correct ? 'correct' : outOfTries ? 'incorrect' : 'tryAgain';
    if (this.layerDef(this.current, layerId)) {
      this.showLayer(this.current, layerId);   // the layer announces itself
    } else if (!correct && !outOfTries) {
      // No authored try-again layer: quick shake as default feedback,
      // plus a spoken/visible-to-AT message (motion alone isn't enough).
      gsap.fromTo(card, { x: -8 }, { x: 0, duration: 0.4, ease: 'elastic.out(1, 0.35)' });
      const left = maxAttempts - attempts;
      this.announce(`Not quite. Try again. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
    } else {
      const open = slide.mode === 'text' && !(slide.answers || []).length;
      this.announce(open ? 'Response saved.' : correct ? 'Correct.' : 'Incorrect.');
      if (slide.next) this.goTo(slide.next);
    }
    if (!this.layoutMode) this.fireTriggers(slide, correct ? 'correct' : 'incorrect');
    return { correct, outOfTries };
  }

  /** Text-entry match: trimmed, case-insensitive, whitespace-collapsed. */
  textMatches(slide, input) {
    const norm = v => String(v).trim().toLowerCase().replace(/\s+/g, ' ');
    if (!(slide.answers || []).length) return norm(input) !== '';   // open response: anything typed counts
    return (slide.answers || []).some(a => norm(a) === norm(input));
  }

  /** Every item sits on its correct home target. */
  dragIsCorrect(slide, placements) {
    return (slide.items || []).length > 0
      && (slide.items || []).every(it => placements[it.id] === it.target);
  }

  // \u2500\u2500\u2500 Drag-and-drop slides \u2500\u2500\u2500

  renderDragDrop(slide, layer) {
    const saved = this.quiz.answers[slide.id];
    const placements = { ...(saved?.placements || {}) };
    const already = saved?.submitted;

    if (slide.question) {
      const q = this.el('p', 'dd-question', { 'data-editable-text': 'question', 'data-slide': slide.id });
      this.setText(q, slide.question);
      this.applyTextStyles(q, slide, 'question');
      layer.appendChild(q);
    }

    // Targets first (items render above them).
    const targetEls = {};
    for (const t of slide.targets || []) {
      const el = this.el('div', 'drop-target', { 'data-target-id': t.id });
      el.style.left = t.x; el.style.top = t.y;
      el.style.width = t.w || '20%'; el.style.height = t.h || '18%';
      if (t.label) {
        const lbl = this.el('div', 'drop-target-label');
        this.setText(lbl, t.label);
        el.appendChild(lbl);
      }
      layer.appendChild(el);
      targetEls[t.id] = el;
    }
    const targetLabel = id => {
      const t = (slide.targets || []).find(x => x.id === id);
      return this.t(t?.label || t?.alt || id);
    };
    const itemLabel = it => this.t(it.label || it.alt || it.id);
    const refreshTargets = () => {
      for (const [tid, tel] of Object.entries(targetEls)) {
        const n = Object.values(placements).filter(v => v === tid).length;
        tel.classList.toggle('has-item', n > 0);
        if (!this.layoutMode) tel.setAttribute('aria-label', `Drop zone: ${targetLabel(tid)}${n ? `, ${n} item${n > 1 ? 's' : ''}` : ', empty'}`);
      }
    };

    const stage = document.getElementById('stage');
    const toPct = (clientX, clientY) => {
      const r = stage.getBoundingClientRect();
      return {
        x: ((clientX - r.left) / r.width) * 100,
        y: ((clientY - r.top) / r.height) * 100,
      };
    };

    const snapInto = (itemEl, targetId) => {
      const t = (slide.targets || []).find(x => x.id === targetId);
      if (!t) return;
      const n = Object.values(placements).filter(v => v === targetId).length - 1;
      itemEl.style.left = 'calc(' + t.x + ' + ' + (8 + Math.max(0, n) * 26) + 'px)';
      itemEl.style.top  = 'calc(' + t.y + ' + 10px)';
    };

    const itemEls = {};
    const describeItem = (it, el) => {
      const where = placements[it.id] ? `placed on ${targetLabel(placements[it.id])}` : 'not placed';
      el.setAttribute('aria-label', `${itemLabel(it)}, ${where}`);
    };
    // Keyboard drag-and-drop: Enter/Space picks an item up, then Enter/Space on a
    // drop zone places it. Picking up a placed item and pressing it again
    // returns it to its start. Escape cancels.
    const dropOn = (it, targetId) => {
      const el = itemEls[it.id];
      if (targetId) {
        placements[it.id] = targetId;
        snapInto(el, targetId);
      } else {
        delete placements[it.id];
        el.style.left = it.x; el.style.top = it.y;
      }
      refreshTargets();
      describeItem(it, el);
    };
    const setPicked = it => {
      Object.values(itemEls).forEach(x => { x.classList.remove('kb-picked'); x.setAttribute('aria-pressed', 'false'); });
      this.ddPicked = it ? { slideId: slide.id, item: it } : null;
      layer.classList.toggle('dd-picking', !!it);
      if (it) {
        itemEls[it.id].classList.add('kb-picked');
        itemEls[it.id].setAttribute('aria-pressed', 'true');
      }
    };
    this.ddCancel = () => {
      if (!this.ddPicked) return;
      const it = this.ddPicked.item;
      setPicked(null);
      this.announce(`Cancelled. ${itemLabel(it)} not moved.`);
      itemEls[it.id]?.focus();
    };
    if (!already && !this.layoutMode) {
      for (const [tid, tel] of Object.entries(targetEls)) {
        this.makeActivatable(tel, `Drop zone: ${targetLabel(tid)}`, () => {
          const p = this.ddPicked;
          if (!p || p.slideId !== slide.id) { this.announce('Pick up an item first: focus an item and press Enter.'); return; }
          dropOn(p.item, tid);
          setPicked(null);
          this.announce(`${itemLabel(p.item)} placed on ${targetLabel(tid)}.`);
          itemEls[p.item.id]?.focus();
        });
      }
    }

    for (const it of slide.items || []) {
      const el = this.el('div', 'drag-item', { 'data-item-id': it.id });
      itemEls[it.id] = el;
      el.style.left = it.x; el.style.top = it.y;
      if (it.w) el.style.width = it.w;
      if (it.src) {
        const img = this.el('img', '', { alt: it.label ? '' : this.t(it.alt || '') }); img.src = it.src; el.appendChild(img);
      }
      if (it.label) {
        const lbl = this.el('span');
        this.setText(lbl, it.label);
        el.appendChild(lbl);
      }
      layer.appendChild(el);
      if (placements[it.id]) snapInto(el, placements[it.id]);
      if (already || this.layoutMode) continue;

      this.makeActivatable(el, itemLabel(it), () => {
        const p = this.ddPicked;
        if (p && p.item.id === it.id) {
          // Second press on the picked item: send it back to its start.
          setPicked(null);
          if (placements[it.id]) { dropOn(it, null); this.announce(`${itemLabel(it)} returned to the start.`); }
          else this.announce(`${itemLabel(it)} put down.`);
          return;
        }
        setPicked(it);
        this.announce(`Picked up ${itemLabel(it)}. Tab to a drop zone and press Enter. Press Escape to cancel.`);
      }, { pointerClick: false });
      el.setAttribute('aria-pressed', 'false');
      describeItem(it, el);

      el.addEventListener('pointerdown', down => {
        down.preventDefault();
        el.setPointerCapture(down.pointerId);
        el.classList.add('dragging');
        const move = mv => {
          const pnt = toPct(mv.clientX, mv.clientY);
          el.style.left = (pnt.x - 4) + '%';
          el.style.top  = (pnt.y - 3) + '%';
        };
        const up = uv => {
          el.classList.remove('dragging');
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          const pnt = toPct(uv.clientX, uv.clientY);
          const hit = (slide.targets || []).find(t => {
            const tx = parseFloat(t.x), ty = parseFloat(t.y);
            const tw = parseFloat(t.w || '20'), th = parseFloat(t.h || '18');
            return pnt.x >= tx && pnt.x <= tx + tw && pnt.y >= ty && pnt.y <= ty + th;
          });
          dropOn(it, hit ? hit.id : null);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
      });
    }

    refreshTargets();
    if (!already && !this.layoutMode) {
      const help = this.el('p', 'sr-only');
      help.textContent = 'Drag each item onto its drop zone. Keyboard: focus an item, press Enter to pick it up, then focus a drop zone and press Enter to place it.';
      layer.insertBefore(help, layer.firstChild);
    }

    const bar = this.el('div', 'dd-submit-bar');
    const submit = this.el('button', 'btn-primary btn-submit');
    submit.textContent = slide.submitLabel || 'Submit';
    if (already) submit.disabled = true;
    submit.addEventListener('click', () => {
      if (this.layoutMode) return;
      const correct = this.dragIsCorrect(slide, placements);
      this.applyGrade(slide, correct, { placements: { ...placements } }, layer, () => {
        for (const it of slide.items || []) {
          const el2 = layer.querySelector('[data-item-id="' + CSS.escape(it.id) + '"]');
          if (el2) {
            const ok = placements[it.id] === it.target;
            el2.classList.add(ok ? 'reveal-correct' : 'reveal-incorrect');
            el2.classList.add('locked');
            el2.removeAttribute('role');
            el2.setAttribute('tabindex', '-1');
            el2.setAttribute('aria-label', `${itemLabel(it)}: ${ok ? 'correct' : `incorrect, belongs on ${targetLabel(it.target)}`}`);
          }
        }
      });
    });
    bar.appendChild(submit);
    layer.appendChild(bar);
  }

  quizScore() {
    const graded = Object.values(this.quiz.answers).filter(a => a.submitted);
    const points = graded.reduce((s, a) => s + a.points, 0);
    const total = this.module.slides
      .filter(s => s.type === 'question' || s.graded)
      .reduce((s, q) => s + (q.points ?? 10), 0);
    const pct = total > 0 ? Math.round((points / total) * 100) : 0;
    return { points, total, pct, answered: graded.length };
  }

  renderResults(slide, layer) {
    const { points, total, pct } = this.quizScore();
    const passing = slide.passingScore ?? 70;
    const passed = pct >= passing;

    const card = this.el('div', 'results-card', { 'data-editable': 'card', 'data-slide': slide.id });
    if (slide._cardPos) this.applyPos(card, slide._cardPos, true);

    const h2 = this.el('h2');
    this.setText(h2, slide.heading || (passed ? 'Well done.' : 'Not quite yet.'));
    card.appendChild(h2);

    const scoreEl = this.el('div', `results-score ${passed ? 'pass' : 'fail'}`);
    scoreEl.textContent = `${pct}%`;
    card.appendChild(scoreEl);

    const detail = this.el('p', 'results-detail');
    detail.textContent = `${points} of ${total} points · passing score ${passing}%`;
    card.appendChild(detail);

    if (slide.text) {
      const p = this.el('p');
      this.setText(p, slide.text);
      card.appendChild(p);
    }

    const row = this.el('div', 'results-actions');
    const nextId = passed ? (slide.passNext || slide.next) : (slide.failNext || slide.next);
    if (nextId) {
      const btn = this.el('button', 'btn-primary btn-continue');
      btn.textContent = passed ? (slide.passLabel || 'Continue') : (slide.failLabel || 'Continue');
      btn.addEventListener('click', () => { if (!this.layoutMode) this.goTo(nextId); });
      row.appendChild(btn);
    }
    if (slide.retrySlide) {
      const retry = this.el('button', 'btn-primary btn-retry');
      retry.textContent = slide.retryLabel || 'Try again';
      retry.addEventListener('click', () => {
        if (this.layoutMode) return;
        this.quiz = { answers: {}, attempts: {} };
        if (slide.onRetry) this.runActions(slide.onRetry.filter(a => a.action !== 'goto'), slide);
        this.goTo(slide.retrySlide);
      });
      row.appendChild(retry);
    }
    card.appendChild(row);

    layer.appendChild(card);
    this.animateEnter(card, slide.cardEnter || 'zoom-in', slide.cardDelay);

    // Report to the LMS the moment results are shown.
    this.scorm?.setScore(pct);
    this.scorm?.setStatus(passed ? 'passed' : 'failed');
  }

  // ─── Player chrome: menu, progress, prev/next ──────────────────────────────

  initChrome() {
    const cfg = this.module.player || {};
    const chrome = document.getElementById('player-chrome');
    if (!chrome || cfg.enabled === false) return;
    chrome.classList.remove('hidden');

    document.getElementById('chrome-title').textContent = this.module.title || '';
    const sidebar = document.getElementById('chrome-sidebar');
    const menuBtn = document.getElementById('chrome-menu-btn');
    sidebar?.setAttribute('inert', '');   // closed menu is out of the tab order
    menuBtn?.addEventListener('click', () => this.setMenuOpen(!sidebar?.classList.contains('open')));

    // Captions toggle (only shown when some slide has captions).
    const ccBtn = document.getElementById('chrome-cc');
    const anyCaptions = this.module.slides.some(s => s.audio?.captions)
      || JSON.stringify(this.module.slides).includes('"captions"');
    if (ccBtn) {
      if (!anyCaptions) ccBtn.classList.add('hidden');
      ccBtn.setAttribute('aria-pressed', this.captionsOn ? 'true' : 'false');
      ccBtn.addEventListener('click', () => {
        this.captionsOn = !this.captionsOn;
        ccBtn.setAttribute('aria-pressed', this.captionsOn ? 'true' : 'false');
        try { localStorage.setItem('hlm-captions', this.captionsOn ? 'on' : 'off'); } catch { /* ignore */ }
        document.getElementById('caption-bar')?.classList.toggle('captions-off', !this.captionsOn);
        this.announce(this.captionsOn ? 'Captions on.' : 'Captions off.');
      });
    }
    // Author shortcut back to the editor: only on a local dev server, never inside an LMS.
    const editBtn = document.getElementById('chrome-edit');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    if (editBtn && local && window.parent === window && !this.layoutMode) {
      editBtn.classList.remove('hidden');
      editBtn.addEventListener('click', () => {
        const q = new URLSearchParams(location.search);
        q.delete('slide'); q.set('layout', ''); if (this.current?.id) q.set('slide', this.current.id);
        location.href = location.pathname + '?' + q.toString().replace('layout=&', 'layout&').replace(/layout=$/, 'layout');
      });
    }
    document.getElementById('chrome-prev')?.addEventListener('click', () => this.goBack());
    document.getElementById('chrome-next')?.addEventListener('click', () => {
      // "Next" follows the slide's own primary path when it has one.
      const s = this.current;
      const nid = s?.next || s?.choices?.[0]?.goto;
      if (nid) this.goTo(nid);
    });

    if (cfg.menu === false) document.getElementById('chrome-menu-btn')?.classList.add('hidden');
    if (cfg.prevNext === false) {
      document.getElementById('chrome-prev')?.classList.add('hidden');
      document.getElementById('chrome-next')?.classList.add('hidden');
    }
    this.buildMenu();
  }

  /** Sidebar outline: slides with a menuTitle (or all, if player.menuAll). */
  buildMenu() {
    const list = document.getElementById('chrome-menu-list');
    if (!list) return;
    list.innerHTML = '';
    const items = this.module.slides.filter(s =>
      s.menuTitle || this.module.player?.menuAll);
    for (const s of items) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.textContent = s.menuTitle || s.id;
      btn.dataset.slideId = s.id;
      btn.addEventListener('click', () => {
        this.setMenuOpen(false, true);
        this.goTo(s.id);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
  }

  updateChrome() {
    const bar = document.getElementById('chrome-progress-fill');
    if (bar) {
      const pct = Math.min(100, Math.round((this.visited.size / this.module.slides.length) * 100));
      bar.style.width = `${pct}%`;
      const track = document.getElementById('chrome-progress');
      track?.setAttribute('aria-valuenow', String(pct));
      track?.setAttribute('aria-valuetext', `${pct}% complete`);
    }
    document.querySelectorAll('#chrome-menu-list button').forEach(btn => {
      const isCurrent = btn.dataset.slideId === this.current?.id;
      btn.classList.toggle('visited', this.visited.has(btn.dataset.slideId));
      btn.classList.toggle('current', isCurrent);
      if (isCurrent) btn.setAttribute('aria-current', 'step'); else btn.removeAttribute('aria-current');
      btn.setAttribute('aria-label', btn.textContent + (this.visited.has(btn.dataset.slideId) ? ' (visited)' : ''));
    });
    const prev = document.getElementById('chrome-prev');
    if (prev) prev.disabled = this.history.length === 0;
    const next = document.getElementById('chrome-next');
    if (next) next.disabled = !(this.current?.next || this.current?.choices?.length);
  }

  // ─── Progress persistence & resume ─────────────────────────────────────────

  storageKey() { return `hlm-progress:${this.module.title || 'module'}`; }

  persistProgress() {
    if (this.isPreview) return;   // previews never overwrite a learner's saved progress
    try {
      localStorage.setItem(this.storageKey(), JSON.stringify({
        at: this.current?.id,
        score: this.score,
        vars: this.vars,
        visited: [...this.visited],
        states: this.states,
        quiz: this.quiz,
        history: this.history.slice(-40),
      }));
    } catch { /* private mode */ }
    this.scorm?.setSuspendData(JSON.stringify({ at: this.current?.id, score: this.score }));
  }

  /** Offer to resume. Returns true when it handled navigation. */
  maybeResume(startId) {
    const mode = this.module.resume || 'prompt';
    if (mode === 'never') return false;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(this.storageKey()) || 'null'); } catch { /* ignore */ }
    if (!saved?.at || !this.slideMap[saved.at] || saved.at === startId) return false;

    const restore = () => {
      this.score   = saved.score ?? this.score;
      this.vars    = { ...this.vars, ...saved.vars };
      this.visited = new Set(saved.visited || []);
      this.states  = saved.states || {};
      this.quiz    = saved.quiz || this.quiz;
      this.history = saved.history || [];
      this.goTo(saved.at, { skipHistory: true });
    };

    if (mode === 'auto') { restore(); return true; }

    // prompt
    const bar = document.getElementById('resume-bar');
    if (!bar) { restore(); return true; }
    bar.classList.remove('hidden');
    document.getElementById('resume-yes').onclick = () => { bar.classList.add('hidden'); restore(); };
    document.getElementById('resume-no').onclick = () => {
      bar.classList.add('hidden');
      try { localStorage.removeItem(this.storageKey()); } catch { /* ignore */ }
    };
    this.goTo(startId); // show the start behind the prompt
    return true;
  }

  // ─── Audio ─────────────────────────────────────────────────────────────────

  /** Play narration. `captions` is a string (shown for the whole clip) or an
   *  array of cues [{ start, end, text }] in seconds. */
  playAudio(src, captions) {
    if (!src) return;
    this.stopAudio();
    this.audioEl = new Audio(src);
    this.showCaptions(this.audioEl, captions);
    this.audioEl.play().catch(() => { /* autoplay blocked until first gesture */ });
  }

  stopAudio() {
    if (this.audioEl) { this.audioEl.pause(); this.audioEl = null; }
    const bar = document.getElementById('caption-bar');
    if (bar) { bar.textContent = ''; bar.classList.add('hidden'); }
  }

  showCaptions(audio, captions) {
    const bar = document.getElementById('caption-bar');
    if (!bar || !captions) return;
    bar.classList.toggle('captions-off', !this.captionsOn);
    const show = text => {
      bar.textContent = text ? this.t(text) : '';
      bar.classList.toggle('hidden', !text);
    };
    if (typeof captions === 'string') { show(captions); return; }
    if (!Array.isArray(captions) || !audio.addEventListener) return;
    let last = null;
    audio.addEventListener('timeupdate', () => {
      const now = audio.currentTime;
      const cue = captions.find(c => now >= (c.start ?? 0) && now < (c.end ?? Infinity)) || null;
      if (cue !== last) { last = cue; show(cue?.text || ''); }
    });
    audio.addEventListener('ended', () => show(''));
  }

  // ─── Preview mode (opened by the editor's ▶ Play button) ───────────────────

  initPreviewBar() {
    document.body.classList.add('preview-mode');
    const bar = this.el('div', '', { id: 'preview-bar', role: 'region', 'aria-label': 'Preview controls' });
    const tag = this.el('span', 'preview-tag');
    tag.textContent = 'Preview';
    const restart = this.el('button', 'preview-restart', { title: 'Replay from the slide you started on' });
    restart.textContent = '↺ Restart';
    restart.addEventListener('click', () => location.reload());
    const stop = this.el('button', 'preview-stop', { title: 'Stop the preview and go back to the editor (Esc)' });
    stop.textContent = '■ Stop preview (Esc)';
    stop.addEventListener('click', () => this.exitPreview());
    // Which slide this is, numbered the same way as the editor's slide list (scene.slide).
    const where = this.el('span', 'preview-where', { 'aria-live': 'polite' });
    const back = this.el('button', 'preview-back', { title: 'Go back to the previous slide' });
    back.textContent = '← Back';
    back.addEventListener('click', () => this.goBack());
    bar.append(tag, where, back, restart, stop);
    document.body.appendChild(bar);
    if (this.current) this.updatePreviewBar(this.current);
  }

  /** Editor-style number for a slide: a new scene starts at the first slide and at each menuTitle. */
  slideNumber(slideId) {
    let scene = 0, n = 0, title = '';
    for (const [i, s] of this.module.slides.entries()) {
      if (i === 0 || s.menuTitle) { scene++; n = 0; title = s.menuTitle || 'Untitled scene'; }
      n++;
      if (s.id === slideId) return { num: `${scene}.${n}`, title };
    }
    return { num: '?', title: '' };
  }

  updatePreviewBar(slide) {
    const bar = document.getElementById('preview-bar');
    if (!bar || !slide) return;
    const { num, title } = this.slideNumber(slide.id);
    const where = bar.querySelector('.preview-where');
    where.textContent = `Slide ${num} · ${slide.id}`;
    where.title = title;
    bar.querySelector('.preview-back').disabled = this.history.length === 0;
  }

  /** Stop the preview: close this tab (the editor tab underneath comes back).
   *  If the browser won't let the tab close (it wasn't opened by the editor),
   *  open the editor here at the slide being previewed. */
  exitPreview() {
    this.stopAudio();
    this.timers.forEach(t => clearTimeout(t));
    try { window.opener?.focus(); } catch { /* cross-tab focus may be blocked */ }
    window.close();
    setTimeout(() => {
      if (!window.closed) location.href = `${location.pathname}?layout&slide=${encodeURIComponent(this.current?.id || '')}`;
    }, 150);
  }

  // ─── Accessibility helpers ─────────────────────────────────────────────────

  /** True when white text on `bg` would fail WCAG AA (4.5:1) and dark text
   *  reads better. Handles #rgb, #rrggbb and rgb()/rgba() (alpha ≥ 0.6). */
  needsDarkText(bg) {
    if (!bg || bg === 'none' || bg === 'transparent') return false;
    let r, g, b, a = 1;
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(bg).trim());
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(String(bg).trim());
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h.split('').map(x => x + x).join('');
      [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    } else if (rgb) {
      [r, g, b, a = 1] = rgb[1].split(',').map(s => parseFloat(s));
    } else return false;
    if (a < 0.6) return false;
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    const vsWhite = 1.05 / (L + 0.05);
    const vsDark  = (L + 0.05) / (0.0113 + 0.05);   // #1a1a2e ≈ L 0.0113
    return vsWhite < 4.5 && vsDark > vsWhite;
  }

  /** Make a non-button element work like a button: focusable, named, and
   *  activated by click, Enter or Space. opts.pointerClick=false → keyboard only
   *  (used for drag items, where mouse users drag instead). */
  makeActivatable(el, label, handler, opts = {}) {
    if (!el.setAttribute) return;
    const isNative = el.tagName === 'BUTTON';
    if (!isNative) {
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
    }
    if (label) el.setAttribute('aria-label', label);
    if (opts.pointerClick !== false) {
      el.addEventListener('click', e => { e.stopPropagation(); handler(e); });
    }
    if (!isNative || opts.pointerClick === false) {
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          handler(e);
        }
      });
    }
  }

  /** Speak a short message through the polite live region. */
  announce(msg) {
    const live = document.getElementById('a11y-live');
    if (!live || !msg) return;
    live.textContent = '';
    setTimeout(() => { live.textContent = msg; }, 60);
  }

  /** Human name for a slide (menu title, heading, title, or position). */
  slideName(slide) {
    const raw = slide.ariaLabel || slide.menuTitle || slide.card?.title || slide.heading || '';
    if (raw) return this.t(raw);
    const who = (this.module.characters || {})[slide.character];
    if (slide.type === 'dialogue' && slide.character) return `${who?.name || slide.character} speaks`;
    if (slide.type === 'choice') return 'Your choice';
    if (['question', 'dragdrop'].includes(slide.type)) return 'Knowledge check';
    if (slide.type === 'results') return 'Results';
    return '';
  }

  /** After each slide renders: label the slide region, update the page title,
   *  and move focus to the new content so screen-reader and keyboard users
   *  start at the top of the slide. */
  afterRender(slide) {
    if (this.layoutMode) return;
    const layer = document.getElementById('slide-layer');
    if (!layer || !layer.setAttribute) return;
    const idx   = this.module.slides.findIndex(s => s.id === slide.id) + 1;
    const total = this.module.slides.length;
    const name  = this.slideName(slide);
    layer.setAttribute('role', 'region');
    layer.setAttribute('aria-roledescription', 'slide');
    layer.setAttribute('aria-label', `${name ? name + ', ' : ''}slide ${idx} of ${total}`);
    layer.setAttribute('tabindex', '-1');
    document.title = name ? `${name} – ${this.module.title || ''}` : (this.module.title || document.title);

    const resume = document.getElementById('resume-bar');
    if (resume && !resume.classList.contains('hidden')) {
      document.getElementById('resume-yes')?.focus();
      return;
    }
    // Don't yank focus on the very first slide unless the learner has interacted.
    if (!this._hasNavigated) { this._hasNavigated = true; return; }
    layer.focus({ preventScroll: true });
  }

  /** Mark everything outside `keep` inert (unclickable, unfocusable, hidden
   *  from screen readers) while a dialog is open. */
  setBackgroundInert(on, keep) {
    const targets = [
      document.getElementById('player-chrome'),
      document.getElementById('hud'),
      ...[...(document.getElementById('slide-layer')?.children || [])]
        .filter(c => c.id !== 'slide-layers-host'),
      ...[...(document.getElementById('slide-layers-host')?.children || [])],
      document.getElementById('hotspot-popup'),
    ].filter(Boolean);
    for (const t of targets) {
      if (on && t !== keep && !t.contains(keep)) t.setAttribute('inert', '');
      else if (!on) t.removeAttribute('inert');
    }
  }

  /** Register an open dialog: focus moves in, background becomes inert,
   *  Escape (or close) returns focus where it was. */
  openDialog(el, close, opener) {
    if (this.layoutMode || !el.setAttribute) return;
    const d = { el, close, returnTo: opener || document.activeElement };
    this.dialogStack.push(d);
    this.setBackgroundInert(false);
    this.setBackgroundInert(true, el);
    const focusable = el.querySelector('button, [href], input, select, textarea, [tabindex="0"]');
    if (focusable) focusable.focus();
    else { el.setAttribute('tabindex', '-1'); el.focus(); }
  }

  closeDialog(d) {
    this.dialogStack = this.dialogStack.filter(x => x !== d);
    d.close();
    this.setBackgroundInert(false);
    const top = this.dialogStack[this.dialogStack.length - 1];
    if (top) this.setBackgroundInert(true, top.el);
    if (d.returnTo && document.contains(d.returnTo)) d.returnTo.focus();
  }

  /** Close the top-most dialog. Returns true if one was closed. */
  closeTopDialog() {
    const d = this.dialogStack[this.dialogStack.length - 1];
    if (!d) {
      // Popup opened outside the stack (e.g. layout mode) — just hide it.
      const popup = document.getElementById('hotspot-popup');
      if (popup && !popup.classList.contains('hidden')) { popup.classList.add('hidden'); return true; }
      return false;
    }
    this.closeDialog(d);
    return true;
  }

  /** Navigation: drop all dialogs without restoring focus. */
  resetDialogs() {
    if (!this.dialogStack.length) return;
    for (const d of this.dialogStack) { try { d.close(); } catch { /* element gone */ } }
    this.dialogStack = [];
    this.setBackgroundInert(false);
  }

  setMenuOpen(open, skipFocus) {
    const sidebar = document.getElementById('chrome-sidebar');
    const btn = document.getElementById('chrome-menu-btn');
    if (!sidebar) return;
    sidebar.classList.toggle('open', open);
    btn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      sidebar.removeAttribute('inert');
      sidebar.querySelector('button.current, button')?.focus();
    } else {
      sidebar.setAttribute('inert', '');
      if (!skipFocus) btn?.focus();
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  el(tag, cls, attrs = {}) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  applyPos(el, pos, centered) {
    if (!pos) return;
    if (pos.x) el.style.left = pos.x;
    if (pos.y) { el.style.top = pos.y; el.style.bottom = ''; }
    if (pos.width) el.style.width = pos.width;
    // Only remove centering transform when a position was explicitly saved
    if (centered && (pos.x || pos.y)) el.style.transform = 'none';
  }

  applyBtnMod(el, slide, key) {
    const m = slide._btns?.[key];
    if (!m) return;
    if (m.dx != null || m.dy != null) el.style.transform = `translate(${m.dx || 0}px, ${m.dy || 0}px)`;
    if (m.width) el.style.width = m.width;
    this.applyBtnAlign(el, m.align);
  }

  /** Align a button inside its card or bubble: 'left' | 'center' | 'right'.
   *  Uses auto margins, so it stays aligned if the box is resized. */
  applyBtnAlign(el, align) {
    if (!align) return;
    el.style.display = 'block';
    if (!el.style.width) el.style.width = 'fit-content';
    el.style.marginLeft  = align === 'left'  ? '0' : 'auto';
    el.style.marginRight = align === 'right' ? '0' : 'auto';
  }

  applyTextStyles(el, slide, prop) {
    const styles = slide._textStyles?.[prop];
    if (styles) Object.assign(el.style, styles);
  }
}

window.addEventListener('DOMContentLoaded', () => new LearningEngine().init());
