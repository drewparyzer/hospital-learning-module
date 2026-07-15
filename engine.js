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
  }

  // ─── Init ──────────────────────────────────────────────────────────────────

  async init() {
    try {
      const r = await fetch('module.json');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.module = await r.json();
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
    window.addEventListener('beforeunload', () => { this.persistProgress(); this.scorm?.finish(); });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') document.getElementById('hotspot-popup')?.classList.add('hidden');
      if (this.layoutMode) return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        document.querySelector('.btn-primary.btn-continue:not([disabled])')?.click();
      }
    });

    const popup = document.getElementById('hotspot-popup');
    if (popup) {
      popup.addEventListener('click', e => e.stopPropagation());
      document.getElementById('hotspot-popup-close')?.addEventListener('click', () => popup.classList.add('hidden'));
    }

    if (this.layoutMode) {
      document.body.classList.add('layout-mode');
      window._layout = new LayoutEditor(this);
      window._layout.init();
    } else {
      this.initChrome();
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
    const hudEl   = document.getElementById('hud');
    const hudH    = (hudEl && !hudEl.classList.contains('hidden')) ? hudEl.offsetHeight : 0;
    const panelW  = this.layoutMode ? 280 : 0;
    const availW  = window.innerWidth  - panelW;
    const availH  = window.innerHeight - hudH;
    const scale   = Math.min(availW / STAGE_W, availH / STAGE_H);

    const stage   = document.getElementById('stage');
    const wrap    = document.getElementById('stage-wrap');
    const scaledW = Math.round(STAGE_W * scale);
    const scaledH = Math.round(STAGE_H * scale);

    stage.style.transform       = `scale(${scale})`;
    stage.style.transformOrigin = 'top left';
    wrap.style.paddingLeft      = Math.max(0, Math.round((availW - scaledW) / 2)) + 'px';
    wrap.style.paddingTop       = hudH + 'px';
    wrap.style.height           = (hudH + scaledH) + 'px';
  }

  // ─── Navigation ────────────────────────────────────────────────────────────

  goTo(id, opts = {}) {
    const slide = this.slideMap[id];
    if (!slide) { console.error(`Slide "${id}" not found`); return; }

    if (!opts.skipHistory && this.current) this.history.push(this.current.id);
    this.current = slide;

    // Leaving a slide cancels its pending timeline triggers + narration.
    this.timers.forEach(t => clearTimeout(t));
    this.timers = [];
    this.stopAudio();

    this.visited.add(id);
    if (!this.layoutMode) {
      this.persistProgress();
      this.updateChrome();
    }

    const render = () => {
      this.renderSlide(slide);
    };

    const color = opts.fadeColor || slide.fadeColor;
    if (color) {
      this.fadeToColor(color, render);
    } else {
      render();
    }
  }

  // ─── Transitions ───────────────────────────────────────────────────────────

  fadeToColor(color, callback) {
    const ov = document.getElementById('transition-overlay');
    ov.style.background = color;
    gsap.timeline()
      .to(ov, { opacity: 1, duration: 0.35, ease: 'power2.inOut' })
      .call(callback)
      .to(ov, { opacity: 0, duration: 0.45, ease: 'power2.inOut', delay: 0.08 });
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
    if (meterTypes.includes(slide.type) || slide.showMeter) {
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
      gsap.set(bg, { scale: 1, x: 0, y: 0 });
      if (slide.bgEffect === 'ken-burns') {
        gsap.to(bg, { scale: 1.1, x: '-2%', duration: 14, ease: 'none' });
      }
      layer.innerHTML = '';
      this.renderContent(slide, layer);
      if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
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
      this.renderContent(slide, layer);
      if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
    } else {
      // Same background — cross-fade content only, animate overlay if it changed
      const newOv = slide.overlay ?? 0;
      const curOv = parseFloat(ov.style.opacity) || 0;
      if (Math.abs(newOv - curOv) > 0.01) {
        gsap.to(ov, { opacity: newOv, duration: 0.65, ease: 'power2.inOut', delay: 0.3 });
      }
      gsap.to(layer, {
        opacity: 0, duration: 0.26,
        onComplete: () => {
          layer.innerHTML = '';
          layer.style.opacity = '';
          this.renderContent(slide, layer);
          if (this.layoutMode && window._layout) window._layout.onSlideRendered(slide);
          gsap.from(layer, { opacity: 0, duration: 0.32 });
        }
      });
    }

    this.prevSlide = slide;
    this.updateIndicator(slide);
  }

  updateIndicator(slide) {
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
      if (slide.audio?.src && slide.audio.autoplay !== false) this.playAudio(slide.audio.src);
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
      el.dataset.hotspotId = hs.id;
      el.dataset.slide     = slide.id;
      el.style.left   = hs.x || '10%';
      el.style.top    = hs.y || '10%';
      el.style.width  = hs.w || '20%';
      el.style.height = hs.h || '15%';

      if (hs.tooltip) {
        const tip = document.createElement('div');
        tip.className = 'hotspot-tooltip';
        tip.textContent = hs.tooltip;
        el.appendChild(tip);
      }

      const lbl = document.createElement('div');
      lbl.className = 'hotspot-label';
      lbl.textContent = hs.label || hs.id;
      el.appendChild(lbl);

      if (!this.layoutMode && (hs.popup || hs.onClick)) {
        el.addEventListener('click', e => {
          e.stopPropagation();
          if (hs.popup) this.showHotspotPopup(hs);
          if (hs.onClick) this.runActions(hs.onClick, slide);
          this.fireTriggers(slide, `click:${hs.id}`);
          this.applyState(slide.id, hs.id, 'visited');
        });
      }

      layer.appendChild(el);
    }
  }

  showHotspotPopup(hs) {
    const popup = document.getElementById('hotspot-popup');
    if (!popup) return;
    const heading = document.getElementById('hotspot-popup-heading');
    const body    = document.getElementById('hotspot-popup-body');
    if (heading) heading.textContent = hs.popup?.heading || '';
    if (body)    body.textContent    = hs.popup?.body    || '';
    popup.classList.remove('hidden');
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
        if (ov.blocks?.length) {
          el.classList.add('overlay-multiblock');
          for (const block of ov.blocks) {
            const blockEl = document.createElement('div');
            blockEl.className = `overlay-block text-style-${block.style || 'body'}`;
            blockEl.dataset.overlayId = ov.id;
            blockEl.dataset.blockId   = block.id;
            blockEl.dataset.slide     = slide.id;
            this.setText(blockEl, block.text || '');
            this.applyTextStyles(blockEl, slide, `_ov_${ov.id}|${block.id}`);
            el.appendChild(blockEl);
          }
        } else {
          el.classList.add(`text-style-${ov.style || 'body'}`);
          this.setText(el, ov.text || 'Text');
          this.applyTextStyles(el, slide, '_ov_' + ov.id);
        }
      } else if (ov.type === 'image') {
        const img = document.createElement('img');
        img.src = ov.src || '';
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
      const img = this.el('img', 'protagonist-avatar');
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
    wrap.style.bottom = pos.bottom || '0';
    if (pos.width) wrap.style.width = pos.width;

    const img = this.el('img', 'character-img');
    img.src = src;
    wrap.appendChild(img);
    layer.appendChild(wrap);
    this.animateEnter(wrap, slide.characterEnter || 'slide-right', slide.charDelay);
  }

  resolveCharacter(name, emotion) {
    const c = (this.module.characters || {})[name];
    if (!c) return null;
    return c.emotions?.[emotion || 'neutral'] || c.emotions?.neutral || c.default || null;
  }

  // ─── Legacy / custom slides (elements array) ───────────────────────────────

  renderElements(slide, layer) {
    for (const def of slide.elements || []) {
      const el = this.makeEl(def);
      this.bindElementTriggers(el, def, slide);
      layer.appendChild(el);
      this.animateEl(el, def);
      if (this.layoutMode && window._layout) window._layout.makeLegacyDraggable(el, def, slide.id);
    }

    if (slide.choices?.length) {
      const wrap = this.el('div', 'legacy-choices');
      for (const c of slide.choices) {
        const btn = this.el('button', 'choice-btn');
        btn.textContent = c.label;
        btn.addEventListener('click', () => {
          if (c.score != null) this.updateScore(c.score);
          this.goTo(c.goto);
        });
        wrap.appendChild(btn);
      }
      layer.appendChild(wrap);
      gsap.set(wrap, { xPercent: -50, opacity: 0, y: 20 });
      gsap.to(wrap, { opacity: 1, y: 0, duration: 0.5, delay: slide.choiceDelay ?? 1.4, ease: 'power2.out' });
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

    switch (def.type) {
      case 'text':
        el.classList.add(`text-style-${def.style || 'body'}`);
        el.innerHTML = def.content || '';
        break;
      case 'typewriter':
        el.classList.add(`text-style-${def.style || 'chat'}`);
        el.innerHTML = `<span class="tw-text"></span><span class="cursor">|</span>`;
        break;
      case 'image': {
        const img = document.createElement('img');
        img.src = def.src || '';
        img.alt = def.alt || '';
        el.appendChild(img);
        break;
      }
      case 'button': {
        const btn = document.createElement('button');
        btn.className = def.style === 'choice' ? 'choice-btn' : 'btn-primary';
        btn.textContent = def.label || '';
        btn.addEventListener('click', () => { if (def.goto) this.goTo(def.goto); });
        el.appendChild(btn);
        break;
      }
    }
    return el;
  }

  animateEl(el, def) {
    const enter = def.enter ?? 'fade';
    const delay = def.delay  ?? 0;
    const dur   = def.duration ?? 0.65;
    const cx    = def.center ?? false;

    if (enter === 'none') {
      gsap.set(el, { opacity: 1, ...(cx ? { xPercent: -50 } : {}) });
      if (def.type === 'typewriter') this.typewrite(el, def);
      return;
    }

    const init = { opacity: 0, ...(cx ? { xPercent: -50 } : {}) };
    if (enter === 'slide-left')  init.x     = -80;
    if (enter === 'slide-right') init.x     =  80;
    if (enter === 'slide-up')    init.y     =  55;
    if (enter === 'slide-down')  init.y     = -55;
    if (enter === 'zoom-in')     init.scale =  0.82;
    if (enter === 'zoom-out')    init.scale =  1.18;
    gsap.set(el, init);

    const to = {
      opacity: 1, x: 0, y: 0, scale: 1,
      ...(cx ? { xPercent: -50 } : {}),
      duration: dur, delay, ease: 'power2.out',
    };
    if (def.type === 'typewriter') to.onComplete = () => this.typewrite(el, def);
    gsap.to(el, to);
  }

  typewrite(el, def) {
    const span   = el.querySelector('.tw-text');
    const cursor = el.querySelector('.cursor');
    const text   = def.content || '';
    let i = 0;
    const tick = setInterval(() => {
      if (i < text.length) {
        span.textContent += text[i++];
      } else {
        clearInterval(tick);
        setTimeout(() => cursor && gsap.to(cursor, { opacity: 0, duration: 0.3 }), 1100);
      }
    }, def.speed ?? 25);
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
  }

  /** Re-render live %var% text without rebuilding the slide. */
  refreshInterpolated() {
    document.querySelectorAll('[data-tpl]').forEach(el => {
      el.textContent = this.t(el.dataset.tpl);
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
        case 'set':        this.setVar(a.var, a.value); break;
        case 'adjust':     this.setVar(a.var, (Number(this.vars[a.var]) || 0) + Number(a.value ?? 1)); break;
        case 'toggle':     this.setVar(a.var, !this.vars[a.var]); break;
        case 'score':      this.updateScore(Number(a.value) || 0); break;
        case 'goto':       this.goTo(a.slide, { fadeColor: a.fadeColor }); return; // nav ends the list
        case 'back':       this.goBack(); return;
        case 'showLayer':  this.showLayer(slide, a.layer); break;
        case 'hideLayer':  this.hideLayer(a.layer); break;
        case 'setState':   this.applyState(slide.id, a.target, a.state); break;
        case 'playAudio':  this.playAudio(a.src); break;
        case 'stopAudio':  this.stopAudio(); break;
        case 'resetQuiz':  this.quiz = { answers: {}, attempts: {} }; break;
        case 'complete':   this.scorm?.setStatus(a.status || 'completed'); this.persistProgress(); break;
        default: console.warn('Unknown action', a);
      }
    }
  }

  goBack() {
    const prev = this.history.pop();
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

    const wrap = this.el('div', 'slide-layer-el', { 'data-layer-id': layerId });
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
      this.animateEl(el, elDef);
    }
    if (def.closeButton !== false && def.modal) {
      const x = this.el('button', 'layer-close');
      x.textContent = '✕';
      x.addEventListener('click', () => this.hideLayer(layerId));
      content.appendChild(x);
    }
    host.appendChild(wrap);
    this.animateEnter(wrap, def.enter || 'fade');
    if (!this.layoutMode) this.fireTriggers(slide, `layerShow:${layerId}`);
  }

  hideLayer(layerId) {
    document.querySelectorAll(`[data-layer-id="${CSS.escape(layerId)}"]`).forEach(el => el.remove());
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
    if (hasClick && !this.layoutMode) {
      el.classList.add('has-trigger');
      el.addEventListener('click', e => {
        e.stopPropagation();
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

    const q = this.el('p', 'question-text', { 'data-editable-text': 'question', 'data-slide': slide.id });
    this.setText(q, slide.question || '');
    this.applyTextStyles(q, slide, 'question');
    card.appendChild(q);

    const multi = slide.mode === 'multiple';
    const chosen = new Set(this.quiz.answers[slide.id]?.chosen || []);
    const already = this.quiz.answers[slide.id]?.submitted;

    // Text-entry mode: a typed answer instead of options.
    if (slide.mode === 'text') {
      const input = this.el('input', 'q-input');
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

    const list = this.el('div', 'question-options');
    (slide.options || []).forEach((opt, i) => {
      const btn = this.el('button', 'option-btn', { 'data-editable-text': `options.${i}.label`, 'data-slide': slide.id });
      this.setText(btn, opt.label);
      if (chosen.has(i)) btn.classList.add('selected');
      if (already) btn.disabled = true;
      btn.addEventListener('click', () => {
        if (this.layoutMode || already) return;
        if (multi) {
          btn.classList.toggle('selected');
          chosen.has(i) ? chosen.delete(i) : chosen.add(i);
        } else {
          list.querySelectorAll('.option-btn').forEach(b => b.classList.remove('selected'));
          btn.classList.add('selected');
          chosen.clear(); chosen.add(i);
        }
      });
      list.appendChild(btn);
    });
    card.appendChild(list);

    const submit = this.el('button', 'btn-primary btn-submit');
    submit.textContent = slide.submitLabel || 'Submit';
    if (already) submit.disabled = true;
    submit.addEventListener('click', () => {
      if (this.layoutMode || !chosen.size) return;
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
      card.querySelectorAll('.option-btn').forEach((b, i) => {
        if (correctSet.has(i)) b.classList.add('reveal-correct');
        else if (chosen.includes(i)) b.classList.add('reveal-incorrect');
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
      this.showLayer(this.current, layerId);
    } else if (!correct && !outOfTries) {
      // No authored try-again layer: quick shake as default feedback.
      gsap.fromTo(card, { x: -8 }, { x: 0, duration: 0.4, ease: 'elastic.out(1, 0.35)' });
    } else if (slide.next) {
      this.goTo(slide.next);
    }
    if (!this.layoutMode) this.fireTriggers(slide, correct ? 'correct' : 'incorrect');
    return { correct, outOfTries };
  }

  /** Text-entry match: trimmed, case-insensitive, whitespace-collapsed. */
  textMatches(slide, input) {
    const norm = v => String(v).trim().toLowerCase().replace(/\s+/g, ' ');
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

    for (const it of slide.items || []) {
      const el = this.el('div', 'drag-item', { 'data-item-id': it.id });
      el.style.left = it.x; el.style.top = it.y;
      if (it.w) el.style.width = it.w;
      if (it.src) {
        const img = this.el('img'); img.src = it.src; el.appendChild(img);
      }
      if (it.label) {
        const lbl = this.el('span');
        this.setText(lbl, it.label);
        el.appendChild(lbl);
      }
      layer.appendChild(el);
      if (placements[it.id]) snapInto(el, placements[it.id]);
      if (already || this.layoutMode) continue;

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
          if (hit) {
            placements[it.id] = hit.id;
            snapInto(el, hit.id);
            if (targetEls[hit.id]) targetEls[hit.id].classList.add('has-item');
          } else {
            delete placements[it.id];
            el.style.left = it.x; el.style.top = it.y;
          }
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
      });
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
            el2.classList.add(placements[it.id] === it.target ? 'reveal-correct' : 'reveal-incorrect');
            el2.classList.add('locked');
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
      .filter(s => s.type === 'question')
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
    document.getElementById('chrome-menu-btn')?.addEventListener('click', () => {
      document.getElementById('chrome-sidebar')?.classList.toggle('open');
    });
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
        this.goTo(s.id);
        document.getElementById('chrome-sidebar')?.classList.remove('open');
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
  }

  updateChrome() {
    const bar = document.getElementById('chrome-progress-fill');
    if (bar) {
      const pct = Math.round((this.visited.size / this.module.slides.length) * 100);
      bar.style.width = `${Math.min(100, pct)}%`;
    }
    document.querySelectorAll('#chrome-menu-list button').forEach(btn => {
      btn.classList.toggle('visited', this.visited.has(btn.dataset.slideId));
      btn.classList.toggle('current', btn.dataset.slideId === this.current?.id);
    });
    const prev = document.getElementById('chrome-prev');
    if (prev) prev.disabled = this.history.length === 0;
    const next = document.getElementById('chrome-next');
    if (next) next.disabled = !(this.current?.next || this.current?.choices?.length);
  }

  // ─── Progress persistence & resume ─────────────────────────────────────────

  storageKey() { return `hlm-progress:${this.module.title || 'module'}`; }

  persistProgress() {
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

  playAudio(src) {
    if (!src) return;
    this.stopAudio();
    this.audioEl = new Audio(src);
    this.audioEl.play().catch(() => { /* autoplay blocked until first gesture */ });
  }

  stopAudio() {
    if (this.audioEl) { this.audioEl.pause(); this.audioEl = null; }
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
  }

  applyTextStyles(el, slide, prop) {
    const styles = slide._textStyles?.[prop];
    if (styles) Object.assign(el.style, styles);
  }
}

window.addEventListener('DOMContentLoaded', () => new LearningEngine().init());
