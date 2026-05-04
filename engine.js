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

    this.scaleStage();
    window.addEventListener('resize', () => this.scaleStage());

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
    }

    this.goTo(this.module.startSlide || this.module.slides[0].id);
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
      default:         this.renderElements(slide, layer); break;
    }
    this.renderOverlays(slide, layer);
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

      if (!this.layoutMode && hs.popup) {
        el.addEventListener('click', e => {
          e.stopPropagation();
          this.showHotspotPopup(hs);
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
            blockEl.textContent = block.text || '';
            this.applyTextStyles(blockEl, slide, `_ov_${ov.id}|${block.id}`);
            el.appendChild(blockEl);
          }
        } else {
          el.classList.add(`text-style-${ov.style || 'body'}`);
          el.textContent = ov.text || 'Text';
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
      h1.textContent = slide.card.title;
      this.applyTextStyles(h1, slide, 'card.title');
      card.appendChild(h1);
    }
    if (slide.card?.subtitle) {
      const p = this.el('p', 'title-subtitle', { 'data-editable-text': 'card.subtitle', 'data-slide': slide.id });
      p.textContent = slide.card.subtitle;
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
    p.textContent = slide.text || '';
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
    q.textContent = slide.question || '';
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
      btn.textContent = c.label;
      this.applyTextStyles(btn, slide, `choices.${i}.label`);
      btn.addEventListener('click', () => {
        if (this.layoutMode) return;
        if (c.score != null) this.updateScore(c.score);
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
      h2.textContent = slide.heading;
      this.applyTextStyles(h2, slide, 'heading');
      card.appendChild(h2);
    }
    if (slide.text) {
      const p = this.el('p', '', { 'data-editable-text': 'text', 'data-slide': slide.id });
      p.textContent = slide.text;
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
