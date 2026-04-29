'use strict';

class LearningEngine {
  constructor() {
    this.module     = null;
    this.slideMap   = {};
    this.current    = null;
    this.history    = [];
    this.visited    = 0;
    this.layoutMode = location.search.includes('layout');

    this.stage    = document.getElementById('stage');
    this.bg       = document.getElementById('slide-bg');
    this.content  = document.getElementById('slide-content');
    this.btnNext  = document.getElementById('btn-next');
    this.btnBack  = document.getElementById('btn-back');
    this.progress = document.getElementById('progress-fill');
  }

  // ——— Initialization ———

  async load(url) {
    let data;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      data = await r.json();
    } catch (e) {
      return this.error(`Cannot load ${url}<br>${e.message}`);
    }

    this.module = data;
    for (const s of data.slides) this.slideMap[s.id] = s;

    document.title = data.title || document.title;

    if (this.layoutMode) {
      document.body.classList.add('layout-mode');
      document.getElementById('layout-panel').style.display = 'block';
    }

    this.btnBack.addEventListener('click', () => this.back());
    this.setupKeyboard();
    this.goTo(data.startSlide);
  }

  setupKeyboard() {
    document.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        if (!this.btnNext.classList.contains('hidden')) this.btnNext.click();
      } else if (e.key === 'ArrowLeft') {
        this.back();
      }
    });
  }

  // ——— Navigation ———

  goTo(id) {
    const slide = this.slideMap[id];
    if (!slide) return this.error(`Slide not found: "${id}"`);
    if (this.current) this.history.push(this.current);
    this.current = id;
    this.visited++;
    this.show(slide);
  }

  back() {
    if (!this.history.length) return;
    this.current = this.history.pop();
    this.visited = Math.max(1, this.visited - 1);
    this.show(this.slideMap[this.current]);
  }

  // ——— Slide Rendering ———

  show(slide) {
    this.updateProgress();

    gsap.to(this.content, {
      opacity: 0, duration: 0.22,
      onComplete: () => {
        this.content.innerHTML = '';
        this.drawBg(slide);
        this.drawElements(slide);
        this.drawNav(slide);
        gsap.fromTo(this.content, { opacity: 0 }, { opacity: 1, duration: 0.28 });
      }
    });
  }

  // ——— Background ———

  drawBg(slide) {
    gsap.killTweensOf(this.bg);

    this.bg.style.backgroundImage = slide.bg ? `url("${slide.bg}")` : 'none';
    if (slide.bgColor) this.bg.style.backgroundColor = slide.bgColor;

    const overlay = document.getElementById('slide-overlay');
    overlay.style.opacity = slide.overlay ?? 1;

    gsap.set(this.bg, { scale: 1.05, x: 0, y: 0 });

    if (slide.bgEffect === 'ken-burns') {
      gsap.to(this.bg, {
        scale: 1.13, x: '-2%', y: '-1%',
        duration: 15, ease: 'none'
      });
    } else {
      gsap.to(this.bg, { scale: 1, duration: 1.2, ease: 'power2.out' });
    }
  }

  // ——— Elements ———

  drawElements(slide) {
    if (!slide.elements?.length) return;

    if (this.layoutMode) {
      const lbl = document.getElementById('slide-id-label');
      if (lbl) lbl.textContent = slide.id;
    }

    for (const def of slide.elements) {
      const el = this.makeEl(def);
      this.content.appendChild(el);
      this.animateEl(el, def);
      if (this.layoutMode) this.makeDraggable(el, def);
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
        img.src = def.src || def.content || '';
        img.alt = def.alt || '';
        el.appendChild(img);
        break;
      }
    }

    return el;
  }

  animateEl(el, def) {
    const enter = def.enter ?? 'fade';
    const delay = def.delay ?? 0;
    const dur   = def.duration ?? 0.65;
    const cx    = def.center ?? false;

    // Instant appearance — no tween
    if (enter === 'none') {
      gsap.set(el, { opacity: 1, ...(cx ? { xPercent: -50 } : {}) });
      if (def.type === 'typewriter') this.typewrite(el, def);
      return;
    }

    // Initial hidden state
    const init = { opacity: 0, ...(cx ? { xPercent: -50 } : {}) };
    if (enter === 'slide-left')  init.x     = -80;
    if (enter === 'slide-right') init.x     =  80;
    if (enter === 'slide-up')    init.y     =  55;
    if (enter === 'slide-down')  init.y     = -55;
    if (enter === 'zoom-in')     init.scale =  0.82;
    if (enter === 'zoom-out')    init.scale =  1.18;
    gsap.set(el, init);

    // Final state
    const to = {
      opacity: 1, x: 0, y: 0, scale: 1,
      ...(cx ? { xPercent: -50 } : {}),
      duration: dur, delay, ease: 'power2.out'
    };

    if (def.type === 'typewriter') {
      to.onComplete = () => this.typewrite(el, def);
    }

    gsap.to(el, to);
  }

  typewrite(el, def) {
    const span   = el.querySelector('.tw-text');
    const cursor = el.querySelector('.cursor');
    const text   = def.content || '';
    const speed  = def.speed ?? 25; // ms per character

    let i = 0;
    const tick = setInterval(() => {
      if (i < text.length) {
        span.textContent += text[i++];
      } else {
        clearInterval(tick);
        setTimeout(() => cursor && gsap.to(cursor, { opacity: 0, duration: 0.3 }), 1100);
      }
    }, speed);
  }

  // ——— Navigation / Choices ———

  drawNav(slide) {
    this.btnBack.classList.toggle('hidden', this.history.length === 0);
    this.btnNext.classList.add('hidden');
    this.btnNext.onclick = null;

    if (slide.choices?.length) {
      this.drawChoices(slide);
    } else if (slide.next) {
      this.btnNext.classList.remove('hidden');
      this.btnNext.textContent = slide.nextLabel ?? 'Continue →';
      this.btnNext.onclick = () => this.goTo(slide.next);
    }
  }

  drawChoices(slide) {
    const wrap = document.createElement('div');
    wrap.id = 'choices';

    for (const c of slide.choices) {
      const btn = document.createElement('button');
      btn.className = 'choice-btn';
      btn.textContent = c.label;
      btn.onclick = () => this.goTo(c.goto);
      wrap.appendChild(btn);
    }

    this.content.appendChild(wrap);

    // Center horizontally via GSAP xPercent (avoids CSS transform conflict)
    gsap.set(wrap, { xPercent: -50, opacity: 0, y: 20 });
    gsap.to(wrap, {
      opacity: 1, y: 0, duration: 0.5,
      delay: slide.choiceDelay ?? 1.4,
      ease: 'power2.out'
    });
  }

  // ——— Progress ———

  updateProgress() {
    const total = this.module.slides.length;
    const pct   = Math.min((this.visited / total) * 100, 100);
    gsap.to(this.progress, { width: `${pct}%`, duration: 0.65, ease: 'power2.out' });
  }

  error(msg) {
    this.content.innerHTML = `<div class="engine-error">${msg}</div>`;
  }

  // ——— Layout Mode ———

  makeDraggable(el, def) {
    el.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();

      // Freeze any in-progress animation and make visible
      gsap.killTweensOf(el);
      gsap.set(el, {
        opacity: 1, x: 0, y: 0, scale: 1,
        ...(def.center ? { xPercent: -50 } : {})
      });

      this.selectEl(el, def);

      const rect   = this.stage.getBoundingClientRect();
      const sx     = e.clientX;
      const sy     = e.clientY;
      const startL = parseFloat(el.style.left);
      const startT = parseFloat(el.style.top);

      const onMove = e => {
        const nx = Math.max(0, Math.min(99, startL + ((e.clientX - sx) / rect.width)  * 100));
        const ny = Math.max(0, Math.min(99, startT + ((e.clientY - sy) / rect.height) * 100));
        el.style.left = `${nx.toFixed(1)}%`;
        el.style.top  = `${ny.toFixed(1)}%`;
        this.updatePanel(def, nx, ny);
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  selectEl(el, def) {
    if (this._sel) this._sel.classList.remove('selected');
    this._sel = el;
    el.classList.add('selected');
    this.updatePanel(def, parseFloat(el.style.left), parseFloat(el.style.top));
  }

  updatePanel(def, x, y) {
    const pre = document.getElementById('coord-json');
    if (!pre) return;

    const idLine = def.id ? `"id": "${def.id}",\n` : '';
    pre.textContent = `${idLine}"x": ${x.toFixed(1)},\n"y": ${y.toFixed(1)}`;

    const btn = document.getElementById('btn-copy-coords');
    if (btn) btn.onclick = () => {
      navigator.clipboard.writeText(pre.textContent);
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy JSON'; }, 1500);
    };
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const engine = new LearningEngine();
  engine.load('module.json');
});
