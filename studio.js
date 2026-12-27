'use strict';

/* Studio shell: lays the layout editor out like Articulate Storyline 360.
 *
 *   ribbon tabs (Home / Insert / Slides / Design / Transitions / Animations / View)
 *   Scenes panel (left)      slide thumbnails grouped into scenes
 *   stage (center)           with zoom in the status bar
 *   Timeline / States / Notes (bottom)
 *   Format Shape, Triggers, Slide Layers (right)
 *
 * It rearranges the controls LayoutEditor already owns (same element ids, same
 * handlers) and adds the Storyline panels on top. All edits still go through
 * LayoutEditor (pushUndo / saveMod), so undo, autosave and Save keep working. */

const ST_ENTER = [
  ['none', 'None'], ['fade', 'Fade'], ['slide-up', 'Fly in: from bottom'],
  ['slide-down', 'Fly in: from top'], ['slide-left', 'Fly in: from left'],
  ['slide-right', 'Fly in: from right'], ['zoom-in', 'Grow'], ['zoom-out', 'Shrink'],
];
const ST_TYPE_NAME = {
  title: 'Title', dialogue: 'Dialogue', choice: 'Branching choice', info: 'Text card',
  question: 'Graded question', dragdrop: 'Drag and drop', results: 'Result slide',
};
const ST_PX_PER_SEC = 64;
const ST_TL_SECONDS = 10;

class StudioShell {
  constructor(editor) {
    this.ed = editor;
    this.engine = editor.engine;
    this.zoom = 'fit';
    this.activeTab = 'home';
    this.bottomTab = 'timeline';
    this.collapsed = new Set();
    this.previewLayers = new Set();
    this.build();
    this.initSplitters();
    this.selectTab('home');
    this.selectBottom('timeline');
    this.scaleStage();
    // Selection changes happen inside LayoutEditor's own mouse handlers;
    // refresh the selection-dependent panels right after them.
    document.getElementById('stage').addEventListener('click', () => setTimeout(() => this.onSelection(), 0));
    document.getElementById('stage').addEventListener('mouseup', () => setTimeout(() => this.onSelection(), 0));
    new ResizeObserver(() => this.scaleStage()).observe(this.stageArea);
  }

  // ─── Resizable panels (drag the borders; double-click resets) ───────────────

  initSplitters() {
    const KEY = 'hlm-studio-sizes';
    const DEF = { left: 196, right: 292, bottom: 178 };
    const LIM = { left: [120, 520], right: [200, 640], bottom: [70, 520] };
    let sizes = { ...DEF };
    try { Object.assign(sizes, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* ignore */ }
    const apply = () => {
      for (const k of Object.keys(DEF)) this.root.style.setProperty(`--st-${k}`, `${sizes[k]}px`);
      this.scaleStage();
    };
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(sizes)); } catch { /* ignore */ } };
    const body = document.getElementById('st-body');
    const center = document.getElementById('st-center');
    const make = (key, host, cls, label) => {
      const h = this.h('div', `st-split ${cls}`);
      h.setAttribute('role', 'separator');
      h.setAttribute('aria-label', label);
      h.title = `${label}. Drag to resize; double-click to reset.`;
      h.addEventListener('pointerdown', e => {
        e.preventDefault();
        h.setPointerCapture(e.pointerId);
        h.classList.add('dragging'); document.body.classList.add('st-resizing', key === 'bottom' ? 'st-resizing-v' : 'st-resizing-h');
        const start = { x: e.clientX, y: e.clientY, v: sizes[key] };
        const move = ev => {
          const d = key === 'left' ? ev.clientX - start.x : key === 'right' ? start.x - ev.clientX : start.y - ev.clientY;
          sizes[key] = Math.round(Math.min(LIM[key][1], Math.max(LIM[key][0], start.v + d)));
          apply();
        };
        const up = () => {
          h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
          h.classList.remove('dragging'); document.body.classList.remove('st-resizing', 'st-resizing-v', 'st-resizing-h');
          save();
        };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      });
      h.addEventListener('dblclick', () => { sizes[key] = DEF[key]; apply(); save(); });
      host.appendChild(h);
    };
    make('left', body, 'st-split-left', 'Resize the Scenes panel');
    make('right', body, 'st-split-right', 'Resize the right-hand panels');
    make('bottom', center, 'st-split-bottom', 'Resize the Timeline panel');
    apply();
  }

  // ─── tiny DOM helpers ──────────────────────────────────────────────────────

  h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  take(id) { return document.getElementById(id); }
  btn(icon, label, title, fn, cls = 'st-btn') {
    const b = this.h('button', cls);
    b.type = 'button';
    if (icon) b.appendChild(this.h('span', 'st-ico', icon));
    if (label) b.appendChild(this.h('span', 'st-lbl', label));
    if (title) b.title = title;
    b.addEventListener('click', fn);
    return b;
  }
  group(label, ...nodes) {
    const g = this.h('div', 'st-group');
    const body = this.h('div', 'st-group-body');
    nodes.filter(Boolean).forEach(n => body.appendChild(n));
    g.appendChild(body);
    g.appendChild(this.h('div', 'st-group-label', label));
    return g;
  }
  field(label, control) {
    const f = this.h('label', 'st-field');
    f.appendChild(this.h('span', 'st-field-label', label));
    f.appendChild(control);
    return f;
  }
  select(options, onChange) {
    const s = this.h('select', 'st-select');
    for (const [v, t] of options) { const o = this.h('option', '', t); o.value = v; s.appendChild(o); }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  stack(...nodes) {
    const d = this.h('div', 'st-stack');
    nodes.filter(Boolean).forEach(n => d.appendChild(n));
    return d;
  }
  get slide() { return this.ed.currentSlide; }
  get slides() { return this.engine.module.slides; }

  // ─── shell ─────────────────────────────────────────────────────────────────

  build() {
    document.body.classList.add('studio');
    const root = this.root = this.h('div');
    root.id = 'studio';

    // Title bar: quick access + project name + save
    const bar = this.h('div'); bar.id = 'st-titlebar';
    const quick = this.h('div', 'st-quick');
    const undo = this.take('layout-undo'), redo = this.take('layout-redo');
    undo.textContent = '↶'; undo.title = 'Undo (Ctrl+Z)';
    redo.textContent = '↷'; redo.title = 'Redo (Ctrl+Y)';
    quick.append(undo, redo);
    const name = this.h('div', 'st-project');
    name.append(this.h('strong', '', this.engine.module.title || 'Untitled'),
                this.h('span', '', ` · ${this.ed.moduleFile}`));
    const right = this.h('div', 'st-title-right');
    right.append(this.take('layout-mod-count'), this.take('layout-save'));
    bar.append(quick, name, right);

    // Ribbon
    const tabs = this.h('div'); tabs.id = 'st-tabs';
    const ribbon = this.ribbon = this.h('div'); ribbon.id = 'st-ribbon';
    this.tabDefs = [
      ['file', 'File', () => this.tabFile()],
      ['home', 'Home', () => this.tabHome()],
      ['insert', 'Insert', () => this.tabInsert()],
      ['slides', 'Slides', () => this.tabSlides()],
      ['design', 'Design', () => this.tabDesign()],
      ['transitions', 'Transitions', () => this.tabTransitions()],
      ['animations', 'Animations', () => this.tabAnimations()],
      ['view', 'View', () => this.tabView()],
    ];
    this.tabBtns = {}; this.tabPanels = {};
    for (const [id, label, make] of this.tabDefs) {
      const b = this.h('button', 'st-tab', label);
      b.addEventListener('click', () => this.selectTab(id));
      tabs.appendChild(b); this.tabBtns[id] = b;
      const p = this.h('div', 'st-ribbon-panel');
      make().forEach(g => p.appendChild(g));
      ribbon.appendChild(p); this.tabPanels[id] = p;
    }
    const spacer = this.h('div', 'st-tabs-spacer');
    const play = this.take('lp-play-btn');
    play.textContent = '▶ Preview'; play.className = 'st-preview-btn';
    play.title = 'Preview from this slide, including unsaved edits (opens a preview tab)';
    tabs.append(spacer, play);

    // Body
    const body = this.h('div'); body.id = 'st-body';

    const left = this.h('aside'); left.id = 'st-scenes';
    const lh = this.h('div', 'st-pane-head', 'Scenes');
    this.sceneList = this.h('div', 'st-scene-list');
    left.append(lh, this.sceneList);
    this.sceneList.addEventListener('keydown', e => this.onScenesKey(e));

    const center = this.h('div'); center.id = 'st-center';
    this.stageArea = this.h('div'); this.stageArea.id = 'st-stagearea';
    this.stageArea.appendChild(this.take('stage-wrap'));
    center.append(this.stageArea, this.buildBottom());

    const rightPane = this.h('aside'); rightPane.id = 'st-right';
    rightPane.append(this.buildFormatPane(), this.buildTriggersPane(), this.buildLayersPane());

    body.append(left, center, rightPane);

    // Status bar
    const status = this.h('div'); status.id = 'st-status';
    this.statusSlide = this.h('span', 'st-status-slide');
    const idWrap = this.h('label', 'st-status-id');
    idWrap.append(this.h('span', '', 'Slide ID'), this.take('lp-slide-id'));
    const saveStatus = this.take('layout-save-status');
    const zoomWrap = this.h('div', 'st-zoom');
    this.zoomLabel = this.h('span', 'st-zoom-label', 'Fit');
    this.zoomSlider = this.h('input');
    Object.assign(this.zoomSlider, { type: 'range', min: 25, max: 200, step: 5, value: 100, title: 'Zoom' });
    this.zoomSlider.addEventListener('input', () => { this.zoom = this.zoomSlider.value / 100; this.scaleStage(); });
    const fit = this.btn('', 'Fit to window', 'Fit the slide to the window', () => { this.zoom = 'fit'; this.scaleStage(); }, 'st-mini');
    zoomWrap.append(this.btn('−', '', 'Zoom out', () => this.nudgeZoom(-10), 'st-mini'), this.zoomSlider,
                    this.btn('+', '', 'Zoom in', () => this.nudgeZoom(10), 'st-mini'), this.zoomLabel, fit);
    status.append(this.statusSlide, idWrap, saveStatus, this.h('div', 'st-tabs-spacer'), zoomWrap);

    root.append(bar, tabs, ribbon, body, status);
    document.body.appendChild(root);

    // Media library popover (the image grid LayoutEditor already fills)
    const media = this.media = this.h('div'); media.id = 'st-media'; media.classList.add('hidden');
    this.mediaTitle = this.h('div', 'st-pane-head', 'Media library');
    const close = this.btn('✕', '', 'Close', () => media.classList.add('hidden'), 'st-mini st-media-close');
    const grid = this.take('lp-img-grid');
    grid.addEventListener('click', e => { if (e.target.tagName === 'IMG') { media.classList.add('hidden'); setTimeout(() => this.refreshAll(), 50); } });
    media.append(this.mediaTitle, close, grid, this.h('p', 'st-hint', 'Pictures come from the project’s images folder.'));
    document.body.appendChild(media);

    // The old side panel is now empty of anything we use.
    const old = this.take('layout-panel');
    if (old) old.style.display = 'none';
  }

  selectTab(id) {
    this.activeTab = id;
    for (const [k, b] of Object.entries(this.tabBtns)) b.classList.toggle('active', k === id);
    for (const [k, p] of Object.entries(this.tabPanels)) p.classList.toggle('active', k === id);
  }

  // ─── ribbon tabs ───────────────────────────────────────────────────────────

  tabFile() {
    const exp = this.take('layout-export'); exp.className = 'st-btn'; exp.textContent = '';
    exp.append(this.h('span', 'st-ico', '⭳'), this.h('span', 'st-lbl', 'Download a copy'));
    const clear = this.take('layout-clear'); clear.className = 'st-btn st-danger'; clear.textContent = '';
    clear.append(this.h('span', 'st-ico', '⟲'), this.h('span', 'st-lbl', 'Discard unsaved'));
    clear.title = 'Throw away every change since the last save';
    return [
      this.group('Project',
        this.btn('💾', 'Save', 'Save to ' + this.ed.moduleFile + ' (Ctrl+S)', () => this.ed.saveToDisk()), exp, clear),
      this.group('Preview',
        this.btn('▶', 'This slide', 'Preview from the current slide', () => this.ed.playFromHere()),
        this.btn('⏵⏵', 'Entire project', 'Preview from the first slide', () => this.previewAll())),
    ];
  }

  tabHome() {
    const text = this.take('lp-text-controls');
    // Font family (new): saved like any other text style.
    const font = this.select([['', 'Font'], ["'Inter', sans-serif", 'Inter'], ["'Playfair Display', serif", 'Playfair Display'],
      ['Georgia, serif', 'Georgia'], ['Arial, sans-serif', 'Arial'], ["'Courier New', monospace", 'Courier New']],
      v => { if (v) this.ed.saveTextStyle('fontFamily', v); });
    font.id = 'st-font'; font.title = 'Font';
    text.insertBefore(font, text.children[2] || null);
    return [
      this.group('Clipboard',
        this.btn('⧉', 'Duplicate', 'Duplicate the selected object', () => this.duplicateObject()),
        this.btn('🗑', 'Delete', 'Delete the selected object (Delete key)', () => { this.ed.deleteSelected(); this.refreshAll(); })),
      this.group('Slide',
        this.btn('＋', 'New slide', 'Add a slide after this one', e => this.newSlideMenu(e.currentTarget)),
        this.btn('⧉', 'Duplicate', 'Duplicate this slide', () => { this.ed.duplicateSlide(); this.refreshScenes(); })),
      this.group('Font', text),
      this.group('Arrange',
        this.stack(
          this.btn('', 'Bring forward', 'Move the selected object one step toward the front', () => this.reorderObject(1), 'st-mini'),
          this.btn('', 'Send backward', 'Move the selected object one step toward the back', () => this.reorderObject(-1), 'st-mini')),
        this.alignGrid()),
    ];
  }

  alignGrid() {
    const g = this.h('div', 'st-align');
    const defs = [['⇤', 'Align left', 'x', 0], ['↔', 'Center on slide', 'x', 0.5], ['⇥', 'Align right', 'x', 1],
                  ['⤒', 'Align top', 'y', 0], ['↕', 'Middle of slide', 'y', 0.5], ['⤓', 'Align bottom', 'y', 1]];
    for (const [ico, title, axis, f] of defs) g.appendChild(this.btn(ico, '', title, () => this.alignObject(axis, f), 'st-mini'));
    return g;
  }

  tabInsert() {
    const addText = this.take('lp-add-text'), addChoice = this.take('lp-add-choice'), addHot = this.take('lp-add-hotspot');
    const dress = (b, ico, lbl, title) => { b.className = 'st-btn'; b.textContent = ''; b.title = title;
      b.append(this.h('span', 'st-ico', ico), this.h('span', 'st-lbl', lbl)); return b; };
    [addText, addChoice, addHot].forEach(b => b.addEventListener('click', () => setTimeout(() => this.refreshAll(), 50)));
    return [
      this.group('Slide', this.btn('＋', 'New slide', 'Add a slide after this one', e => this.newSlideMenu(e.currentTarget))),
      this.group('Text', dress(addText, 'T', 'Text box', 'Add a text box')),
      this.group('Media',
        this.btn('🖼', 'Picture', 'Add a picture from the media library', () => this.openMedia('img')),
        this.btn('🧍', 'Character', 'Add a character picture', () => this.openMedia('char'))),
      this.group('Interactive objects',
        dress(addChoice, '▭', 'Button', 'Add a choice button to this slide'),
        dress(addHot, '◎', 'Hotspot', 'Add a clickable hotspot with a popup'),
        this.btn('⚡', 'Trigger', 'Add a trigger to this slide', () => this.take('trigger-add')?.click()),
        this.btn('▤', 'Layer', 'Add a slide layer', () => this.addLayer())),
    ];
  }

  tabSlides() {
    const dupe = this.take('lp-duplicate'), del = this.take('lp-delete-slide');
    dupe.className = 'st-btn'; dupe.textContent = ''; dupe.append(this.h('span', 'st-ico', '⧉'), this.h('span', 'st-lbl', 'Duplicate'));
    del.className = 'st-btn st-danger'; del.textContent = ''; del.append(this.h('span', 'st-ico', '🗑'), this.h('span', 'st-lbl', 'Delete'));
    [dupe, del].forEach(b => b.addEventListener('click', () => setTimeout(() => this.refreshScenes(), 50)));
    const prev = this.take('layout-prev'), next = this.take('layout-next');
    prev.className = next.className = 'st-mini'; prev.textContent = '◀ Previous'; next.textContent = 'Next ▶';

    this.titleInput = this.h('input', 'st-input'); this.titleInput.placeholder = 'Shown in the learner’s menu';
    this.titleInput.addEventListener('change', () => { this.setSlideProp('menuTitle', this.titleInput.value.trim() || undefined); this.refreshScenes(); });
    this.titleInput.addEventListener('keydown', e => e.stopPropagation());
    this.nextSel = this.h('select', 'st-select');
    this.nextSel.addEventListener('change', () => this.setSlideProp('next', this.nextSel.value || undefined));
    this.typeLabel = this.h('span', 'st-readout');
    return [
      this.group('Slides',
        this.btn('＋', 'New slide', 'Add a slide after this one', e => this.newSlideMenu(e.currentTarget)), dupe, del),
      this.group('Order',
        this.stack(this.btn('', '▲ Move up', 'Move this slide earlier', () => this.moveSlide(-1), 'st-mini'),
                   this.btn('', '▼ Move down', 'Move this slide later', () => this.moveSlide(1), 'st-mini')),
        this.stack(prev, next)),
      this.group('Slide properties',
        this.stack(this.field('Menu title', this.titleInput), this.field('Advances to', this.nextSel)),
        this.stack(this.field('Layout', this.typeLabel))),
    ];
  }

  tabDesign() {
    this.bgColor = this.h('input'); this.bgColor.type = 'color'; this.bgColor.className = 'st-color';
    this.bgColor.addEventListener('change', () => this.setBackgroundColor(this.bgColor.value));
    const opts = this.take('lp-slide-opts');
    opts.querySelector('.lp-section-label')?.remove();
    this.charSel = this.h('select', 'st-select');
    this.charSel.addEventListener('change', () => this.setCharacter(this.charSel.value));
    this.poseSel = this.h('select', 'st-select');
    this.poseSel.addEventListener('change', () => { this.setSlideProp('emotion', this.poseSel.value); this.rerender(); });
    this.pointerSel = this.select([['right', 'Points right'], ['left', 'Points left'], ['none', 'No pointer']],
      v => { this.setSlideProp('bubblePointer', v); this.rerender(); });
    return [
      this.group('Background',
        this.btn('🖼', 'Picture', 'Choose a background picture', () => this.openMedia('bg')),
        this.stack(this.field('Solid color', this.bgColor),
                   this.btn('', 'Remove picture', 'Use only the solid color', () => this.clearBackgroundImage(), 'st-mini'))),
      this.group('Background options', opts),
      this.group('Character',
        this.stack(this.field('Character', this.charSel), this.field('Pose', this.poseSel)),
        this.stack(this.field('Speech bubble', this.pointerSel))),
    ];
  }

  tabTransitions() {
    this.transSel = this.select([['auto', 'Automatic (fade when the background changes)'], ['none', 'None'],
      ['snap', 'Snap (everything holds, then switches at once)'],
      ['black', 'Fade through black'], ['white', 'Fade through white'], ['custom', 'Fade through a color']],
      v => this.setTransition(v));
    this.transColor = this.h('input'); this.transColor.type = 'color'; this.transColor.className = 'st-color';
    this.transColor.addEventListener('change', () => { this.transSel.value = 'custom'; this.setTransition('custom'); });
    this.transDur = this.h('input'); this.transDur.type = 'number'; this.transDur.className = 'st-input st-num';
    this.transDur.min = '0.2'; this.transDur.max = '5'; this.transDur.step = '0.1'; this.transDur.placeholder = 'auto';
    this.transDur.title = 'Total fade length in seconds (out + in). Leave empty for the default.';
    this.transDur.addEventListener('change', () => this.setFadeDuration(this.transDur.value));
    return [
      this.group('Transition to this slide',
        this.stack(this.field('Effect', this.transSel), this.field('Color', this.transColor),
          this.field('Length (s)', this.transDur))),
      this.group('Apply',
        this.btn('⧉', 'Apply to all', 'Use this slide’s transition on every slide', () => this.applyTransitionToAll())),
      this.group('Preview', this.btn('▶', 'Preview', 'Play from this slide in a preview tab', () => this.ed.playFromHere())),
    ];
  }

  tabAnimations() {
    const el = this.take('lp-element-opts');
    return [
      this.group('Entrance animation (selected object)', el,
        this.h('p', 'st-hint', 'Select a card, bubble or character on the slide, or set every object’s animation and start time in the Timeline below.')),
      this.group('Preview', this.btn('↻', 'Replay', 'Replay this slide’s animations', () => this.rerender())),
    ];
  }

  tabView() {
    const flow = this.take('lp-flow-btn');
    flow.className = 'st-btn'; flow.textContent = '';
    flow.append(this.h('span', 'st-ico', '▦'), this.h('span', 'st-lbl', 'Story View'));
    flow.title = 'See every slide and how they connect';
    return [
      this.group('Views', flow,
        this.btn('▭', 'Slide View', 'Back to editing the slide', () => this.ed.closeFlowMap())),
      this.group('Show',
        this.stack(this.btn('', 'Scenes panel', 'Show or hide the Scenes panel', () => this.root.classList.toggle('no-left'), 'st-mini'),
                   this.btn('', 'Timeline panel', 'Show or hide the Timeline panel', () => this.root.classList.toggle('no-bottom'), 'st-mini')),
        this.stack(this.btn('', 'Triggers and layers', 'Show or hide the right-hand panels', () => this.root.classList.toggle('no-right'), 'st-mini'))),
      this.group('Zoom',
        this.btn('⤢', 'Fit to window', 'Fit the slide to the window', () => { this.zoom = 'fit'; this.scaleStage(); }),
        this.btn('1:1', '100%', 'Actual size', () => { this.zoom = 1; this.scaleStage(); })),
      this.group('Preview',
        this.btn('▶', 'This slide', 'Preview from the current slide', () => this.ed.playFromHere()),
        this.btn('⏵⏵', 'Entire project', 'Preview from the first slide', () => this.previewAll())),
    ];
  }

  // ─── right-hand panes ──────────────────────────────────────────────────────

  pane(title, id) {
    const p = this.h('section', 'st-pane'); p.id = id;
    const head = this.h('div', 'st-pane-head', title);
    head.addEventListener('click', () => p.classList.toggle('collapsed'));
    const body = this.h('div', 'st-pane-body');
    p.append(head, body);
    return [p, body, head];
  }

  buildFormatPane() {
    const [p, body] = this.pane('Format Shape', 'st-format');
    this.formatEmpty = this.h('p', 'st-hint', 'Select an object on the slide to format it.');
    body.append(this.take('layout-props'), this.take('lp-btn-wiring'), this.take('lp-overlay-opts'),
                this.take('lp-hotspot-opts'), this.formatEmpty);
    return p;
  }

  buildTriggersPane() {
    const [p, body] = this.pane('Triggers', 'st-triggers');
    const tp = this.take('trigger-panel');
    if (tp) { tp.querySelector('h3')?.remove(); body.appendChild(tp); }
    return p;
  }

  buildLayersPane() {
    const [p, body] = this.pane('Slide Layers', 'st-layers');
    this.layerList = this.h('div', 'st-layer-list');
    body.append(this.layerList, this.btn('＋', 'New layer', 'Add a layer to this slide', () => this.addLayer(), 'st-mini st-wide'));
    return p;
  }

  // ─── bottom panel: Timeline / States / Notes ───────────────────────────────

  buildBottom() {
    const wrap = this.h('div'); wrap.id = 'st-bottom';
    const tabs = this.h('div', 'st-bottom-tabs');
    this.bottomBtns = {}; this.bottomPanels = {};
    for (const [id, label] of [['timeline', 'Timeline'], ['states', 'States'], ['notes', 'Notes']]) {
      const b = this.h('button', 'st-btab', label);
      b.addEventListener('click', () => this.selectBottom(id));
      tabs.appendChild(b); this.bottomBtns[id] = b;
      const p = this.h('div', 'st-bottom-panel'); this.bottomPanels[id] = p; wrap.appendChild(p);
    }
    wrap.insertBefore(tabs, wrap.firstChild);
    this.notes = this.h('textarea', 'st-notes');
    this.notes.placeholder = 'Notes for this slide: narration script, reminders, things to fix. Learners never see these.';
    this.notes.addEventListener('change', () => this.setSlideProp('notes', this.notes.value.trim() || undefined));
    this.notes.addEventListener('keydown', e => e.stopPropagation());
    this.bottomPanels.notes.appendChild(this.notes);
    return wrap;
  }

  selectBottom(id) {
    this.bottomTab = id;
    for (const [k, b] of Object.entries(this.bottomBtns)) b.classList.toggle('active', k === id);
    for (const [k, p] of Object.entries(this.bottomPanels)) p.classList.toggle('active', k === id);
    if (id === 'states') this.refreshStates();
  }

  // ─── refresh hooks ─────────────────────────────────────────────────────────

  onSlide(slide) {
    this.previewLayers.clear();
    this.refreshAll();
  }

  refreshAll() {
    const slide = this.slide;
    if (!slide) return;
    this.refreshScenes();
    this.refreshTimeline();
    this.refreshLayers();
    this.refreshStates();
    this.refreshSlideProps();
    this.onSelection();
    const i = this.slides.findIndex(s => s.id === slide.id);
    this.statusSlide.textContent = `Slide ${i + 1} of ${this.slides.length}`;
  }

  onSelection() {
    const anyOpen = ['lp-btn-wiring', 'lp-overlay-opts', 'lp-hotspot-opts']
      .some(id => !this.take(id)?.classList.contains('hidden'));
    const hasInfo = !this.take('layout-props')?.querySelector('.lp-empty');
    this.formatEmpty.style.display = anyOpen || hasInfo ? 'none' : '';
    this.take('layout-props').style.display = hasInfo ? '' : 'none';
    if (this.bottomTab === 'states') this.refreshStates();
    this.highlightTimeline();
  }

  refreshSlideProps() {
    const s = this.slide;
    this.titleInput.value = s.menuTitle || '';
    this.ed.populateGotoSelect(this.nextSel, s.next || '');
    this.nextSel.options[0].textContent = '(nothing set)';
    this.typeLabel.textContent = ST_TYPE_NAME[s.type] || 'Blank (free-form)';
    this.notes.value = s.notes || '';
    this.bgColor.value = /^#[0-9a-f]{6}$/i.test(s.bgColor || '') ? s.bgColor : '#1a1a2e';

    // Character
    const chars = this.engine.module.characters || {};
    const usesChar = s.type === 'dialogue' || s.type === 'choice';
    this.charSel.innerHTML = ''; this.poseSel.innerHTML = '';
    const none = this.h('option', '', '(none)'); none.value = ''; this.charSel.appendChild(none);
    for (const [k, c] of Object.entries(chars)) { const o = this.h('option', '', c.name || k); o.value = k; this.charSel.appendChild(o); }
    this.charSel.value = s.character || '';
    for (const k of Object.keys(chars[s.character]?.emotions || {})) { const o = this.h('option', '', k); o.value = k; this.poseSel.appendChild(o); }
    this.poseSel.value = s.emotion || 'neutral';
    this.charSel.disabled = this.poseSel.disabled = !usesChar;
    this.pointerSel.disabled = s.type !== 'dialogue';
    this.pointerSel.value = s.bubblePointer || 'right';

    // Transition
    const fc = (s.fadeColor || '').toLowerCase();
    this.transSel.value = s.transition === 'none' ? 'none' : s.transition === 'snap' ? 'snap' : !fc ? 'auto'
      : fc === '#000000' || fc === '#000' ? 'black' : fc === '#ffffff' || fc === '#fff' ? 'white' : 'custom';
    this.transColor.value = /^#[0-9a-f]{6}$/i.test(fc) ? fc : '#1a1a2e';
    this.transDur.value = s.fadeDuration != null ? String(s.fadeDuration) : '';
    this.transDur.disabled = s.transition === 'none' || s.transition === 'snap';
  }

  // ─── Scenes panel ──────────────────────────────────────────────────────────

  scenes() {
    const out = [];
    this.slides.forEach((s, i) => {
      if (i === 0 || s.menuTitle) out.push({ title: s.menuTitle || 'Untitled scene', slides: [] });
      out[out.length - 1].slides.push(s);
    });
    return out;
  }

  slideLabel(s) {
    const plain = html => { const d = document.createElement('div'); d.innerHTML = String(html ?? ''); return d.textContent.trim(); };
    // First text a learner would read: skip labels, the Lingo support badge
    // and empty speech bubbles (the "…" dots).
    const elText = (s.elements || [])
      .filter(e => (e.type === 'text' || e.type === 'typewriter') && !['label', 'lingo-support'].includes(e.style))
      .map(e => plain(e.content)).find(t => t);
    const raw = s.menuTitle || s.card?.title || s.heading || s.question || s.text
      || elText || s.overlays?.find(o => o.type === 'text')?.text || s.id;
    return plain(raw).replace(/\[PLACEHOLDER:\s*/, '◌ ').slice(0, 70);
  }

  refreshScenes() {
    const list = this.sceneList, cur = this.slide?.id;
    const scroll = list.scrollTop;
    list.innerHTML = '';
    this.scenes().forEach((scene, si) => {
      const sec = this.h('div', 'st-scene');
      const key = scene.slides[0].id;
      if (this.collapsed.has(key) && !scene.slides.some(s => s.id === cur)) sec.classList.add('collapsed');
      const head = this.h('button', 'st-scene-head');
      head.append(this.h('span', 'st-scene-caret', '▾'), this.h('span', '', `${si + 1}  ${scene.title}`),
                  this.h('span', 'st-scene-count', String(scene.slides.length)));
      head.addEventListener('click', () => {
        this.collapsed.has(key) ? this.collapsed.delete(key) : this.collapsed.add(key);
        sec.classList.toggle('collapsed');
      });
      sec.appendChild(head);
      scene.slides.forEach((s, i) => {
        const item = this.h('button', 'st-thumb-item');
        if (s.id === cur) item.classList.add('current');
        item.title = s.id;
        const thumb = this.h('div', 'st-thumb');
        if (s.bg) thumb.style.backgroundImage = `url("${s.bg}")`;
        if (s.bgColor) thumb.style.backgroundColor = s.bgColor;
        const dim = this.h('div', 'st-thumb-dim'); dim.style.opacity = s.overlay ?? 0;
        const chip = this.h('div', 'st-thumb-chip st-chip-' + (s.type || 'blank'), ST_TYPE_NAME[s.type] || 'Blank');
        thumb.append(dim, chip);
        if (s.type && s.type !== 'dialogue') thumb.appendChild(this.h('div', 'st-thumb-card'));
        if (s.type === 'dialogue') thumb.appendChild(this.h('div', 'st-thumb-bubble'));
        const cap = this.h('div', 'st-thumb-cap');
        cap.append(this.h('span', 'st-thumb-num', `${si + 1}.${i + 1}`), this.h('span', 'st-thumb-name', this.slideLabel(s)));
        item.append(thumb, cap);
        item.addEventListener('click', () => { if (s.id !== this.slide?.id) this.engine.goTo(s.id, { skipHistory: true }); });
        sec.appendChild(item);
      });
      list.appendChild(sec);
    });
    list.scrollTop = scroll;
    const curEl = list.querySelector('.st-thumb-item.current');
    if (curEl && this._wantThumbFocus) curEl.focus();
    if (curEl) {
      const r = curEl.getBoundingClientRect(), lr = list.getBoundingClientRect();
      if (r.top < lr.top || r.bottom > lr.bottom) curEl.scrollIntoView({ block: 'nearest' });
    }
  }

  // Keyboard in the Scenes panel: Up/Down move between slides, Delete/Backspace
  // deletes the current slide (after a confirmation).
  onScenesKey(e) {
    if (this.sceneList.querySelector('.st-confirm')) return;
    if (!e.target.closest('.st-thumb-item')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      const slides = this.engine.module.slides;
      const i = slides.findIndex(s => s.id === this.slide?.id) + (e.key === 'ArrowUp' ? -1 : 1);
      if (i < 0 || i >= slides.length) return;
      this.engine.goTo(slides[i].id, { skipHistory: true });
      this.focusCurrentThumb();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); e.stopPropagation();
      this.confirmDeleteSlide();
    }
  }

  focusCurrentThumb() {
    // The list is rebuilt after each slide change, so focus the new thumbnail
    // once refreshScenes() has run (and again shortly after, as a fallback).
    this._wantThumbFocus = true;
    const go = () => { const c = this.sceneList.querySelector('.st-thumb-item.current'); if (c && document.activeElement !== c) c.focus(); };
    requestAnimationFrame(go); setTimeout(go, 120); setTimeout(() => { go(); this._wantThumbFocus = false; }, 400);
  }

  confirmDeleteSlide() {
    const slides = this.engine.module.slides, s = this.slide;
    if (!s || slides.length <= 1) return;
    const item = this.sceneList.querySelector('.st-thumb-item.current');
    if (!item) return;
    const links = slides.filter(o => o.id !== s.id && JSON.stringify(o).includes(`"${s.id}"`)).length;
    const box = this.h('div', 'st-confirm');
    box.setAttribute('role', 'alertdialog');
    const msg = this.h('div', 'st-confirm-msg', `Delete slide "${s.id}"? (Ctrl+Z undoes this.)` +
      (links ? ` ${links} other slide${links > 1 ? 's link' : ' links'} to it.` : ''));
    const yes = this.h('button', 'st-btn st-danger', 'Delete');
    const no = this.h('button', 'st-btn', 'Cancel');
    const row = this.h('div', 'st-confirm-row'); row.append(yes, no);
    box.append(msg, row);
    item.after(box);
    const close = () => { box.remove(); this.focusCurrentThumb(); };
    no.addEventListener('click', close);
    yes.addEventListener('click', () => {
      box.remove();
      const origConfirm = window.confirm;
      window.confirm = () => true;          // deleteSlide() asks with a native dialog; we already asked
      try { this.ed.deleteSlide(); } finally { window.confirm = origConfirm; }
      this.refreshAll?.();
      this.focusCurrentThumb();
    });
    box.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); close(); }
    });
    yes.focus();
  }

  // ─── slide operations ──────────────────────────────────────────────────────

  rerender() { if (this.slide) this.engine.renderSlide(this.slide); }

  /** Set (or with undefined, remove) a top-level slide property, undoably. */
  setSlideProp(key, value) {
    const s = this.slide;
    if (!s) return;
    if (value === undefined) {
      // LayoutEditor stores edits as overrides, so a removal is saved as null
      // and stripped from the slide itself (null and missing read the same).
      this.ed.pushUndo();
      this.ed.saveMod(s.id, key, null);
      delete s[key];
    } else {
      this.ed.pushUndo();
      this.ed.saveMod(s.id, key, value);
    }
  }

  setBackgroundColor(color) {
    this.setSlideProp('bgColor', color);
    document.getElementById('bg-layer').style.backgroundColor = color;
    this.refreshScenes();
  }

  clearBackgroundImage() {
    const s = this.slide;
    if (!s?.bg) return;
    if (!s.bgColor) this.ed.saveMod(s.id, 'bgColor', this.bgColor.value);
    this.setSlideProp('bg', undefined);
    this.engine.prevSlide = null;
    this.rerender();
    this.refreshScenes();
  }

  setCharacter(key) {
    const s = this.slide;
    if (!key) { this.setSlideProp('character', undefined); }
    else {
      this.setSlideProp('character', key);
      const poses = Object.keys(this.engine.module.characters[key]?.emotions || {});
      if (!poses.includes(s.emotion)) this.ed.saveMod(s.id, 'emotion', poses.includes('neutral') ? 'neutral' : poses[0]);
    }
    this.rerender();
    this.refreshSlideProps();
  }

  setTransition(v) {
    const s = this.slide;
    if (!s) return;
    this.ed.pushUndo();
    const set = (k, val) => { this.ed.saveMod(s.id, k, val); if (val === null) delete s[k]; };
    set('transition', v === 'none' ? 'none' : v === 'snap' ? 'snap' : null);
    set('fadeColor', v === 'black' ? '#000000' : v === 'white' ? '#ffffff' : v === 'custom' ? this.transColor.value : null);
    if (this.transDur) this.transDur.disabled = v === 'none' || v === 'snap';
  }

  setFadeDuration(v) {
    const s = this.slide;
    if (!s) return;
    const n = parseFloat(v);
    const val = Number.isFinite(n) && n > 0 ? Math.min(5, Math.max(0.2, Math.round(n * 10) / 10)) : null;
    this.ed.pushUndo();
    this.ed.saveMod(s.id, 'fadeDuration', val);
    if (val === null) delete s.fadeDuration; else s.fadeDuration = val;
    this.transDur.value = val == null ? '' : String(val);
  }

  applyTransitionToAll() {
    const src = this.slide;
    if (!src) return;
    this.ed.pushUndo();
    for (const s of this.slides) {
      if (s === src) continue;
      for (const k of ['transition', 'fadeColor', 'fadeDuration']) {
        const val = src[k] ?? null;
        if ((s[k] ?? null) === val) continue;
        this.ed.saveMod(s.id, k, val);
        if (val === null) delete s[k];
      }
    }
  }

  moveSlide(delta) {
    const arr = this.slides, i = arr.findIndex(s => s.id === this.slide?.id), j = i + delta;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.ed.updateModCount();
    this.ed.updateNavButtons();
    this.refreshAll();
    this.engine.updateIndicator?.(this.slide);
  }

  newSlideMenu(anchor) {
    document.getElementById('st-menu')?.remove();
    const menu = this.h('div'); menu.id = 'st-menu';
    const items = [['blank', 'Blank', 'Free-form: place text, pictures and hotspots anywhere'],
      ['info', 'Text card', 'A card with a heading, text and a Continue button'],
      ['dialogue', 'Dialogue', 'A character with a speech bubble'],
      ['choice', 'Branching choice', 'A question whose answers lead to different slides'],
      ['title', 'Title', 'Big title card with a start button'],
      ['question', 'Graded question: multiple choice', 'Scored, with attempts and feedback'],
      ['question-text', 'Graded question: text entry', 'Learner types an answer'],
      ['dragdrop', 'Graded question: drag and drop', 'Drag items onto targets'],
      ['results', 'Result slide', 'Shows the quiz score with pass and fail paths']];
    for (const [kind, name, desc] of items) {
      const b = this.h('button', 'st-menu-item');
      b.append(this.h('strong', '', name), this.h('span', '', desc));
      b.addEventListener('click', () => { menu.remove(); this.addSlide(kind); });
      menu.appendChild(b);
    }
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.min(r.left, window.innerWidth - 340) + 'px';
    menu.style.top = r.bottom + 4 + 'px';
    document.body.appendChild(menu);
    const off = e => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target)) {
        menu.remove(); document.removeEventListener('click', off); document.removeEventListener('keydown', off);
      }
    };
    setTimeout(() => { document.addEventListener('click', off); document.addEventListener('keydown', off); }, 0);
  }

  addSlide(kind) {
    const cur = this.slide, arr = this.slides;
    const idx = cur ? arr.findIndex(s => s.id === cur.id) : arr.length - 1;
    const id = 'slide-' + Date.now().toString(36);
    const base = { id };
    if (cur?.bg) { base.bg = cur.bg; base.bgDecorative = true; }
    if (cur?.bgColor) base.bgColor = cur.bgColor;
    base.overlay = 0;
    const firstChar = Object.keys(this.engine.module.characters || {})[0];
    const T = {
      blank: { overlays: [], elements: [] },
      info: { type: 'info', heading: 'Heading', text: 'Your text here.', ctaLabel: 'Continue' },
      dialogue: { type: 'dialogue', character: cur?.character || firstChar, emotion: 'neutral', bubblePointer: 'right',
                  text: 'What the character says.', ctaLabel: 'Continue' },
      choice: { type: 'choice', question: 'What do you do?', choices: [{ label: 'First option', goto: '' }, { label: 'Second option', goto: '' }] },
      title: { type: 'title', card: { title: 'Title', subtitle: 'Subtitle', cta: 'Begin' } },
      question: { type: 'question', question: 'Your question?', mode: 'single',
                  options: [{ label: 'Option A' }, { label: 'Option B' }, { label: 'Option C' }], correct: [0], points: 10, attempts: 2 },
      'question-text': { type: 'question', mode: 'text', question: 'Your question?', placeholder: 'Type your answer', answers: [], points: 10, attempts: 1 },
      dragdrop: { type: 'dragdrop', question: 'Drag each item to where it belongs.',
                  targets: [{ id: 't-a', label: 'Group A', x: '8%', y: '34%', w: '38%', h: '44%' }, { id: 't-b', label: 'Group B', x: '54%', y: '34%', w: '38%', h: '44%' }],
                  items: [{ id: 'i-1', label: 'Item 1', x: '30%', y: '14%', target: 't-a' }, { id: 'i-2', label: 'Item 2', x: '52%', y: '14%', target: 't-b' }],
                  points: 10, attempts: 2 },
      results: { type: 'results', heading: 'Your results', passingScore: 80, text: '' },
    };
    const slide = Object.assign(base, JSON.parse(JSON.stringify(T[kind] || T.blank)));
    // Slot into the linear flow: this slide takes over the current slide's "next".
    if (cur && typeof cur.next === 'string' && cur.next) {
      slide.next = cur.next;
      this.ed.pushUndo();
      this.ed.saveMod(cur.id, 'next', id);
    }
    arr.splice(idx + 1, 0, slide);
    this.engine.slideMap[id] = slide;
    this.ed.originalSlideData[id] = JSON.parse(JSON.stringify(slide));
    this.engine.goTo(id, { skipHistory: true });
  }

  previewAll() {
    try { localStorage.setItem('hlm_preview_module', JSON.stringify(this.engine.module)); } catch { /* play saved copy */ }
    const start = this.engine.module.startSlide || this.slides[0].id;
    window.open(`${location.pathname}?preview=1&slide=${encodeURIComponent(start)}`, 'hlm-preview')?.focus();
  }

  openMedia(mode) {
    this.ed.imgMode = mode;
    this.mediaTitle.textContent = mode === 'bg' ? 'Choose a background' : mode === 'char' ? 'Insert a character' : 'Insert a picture';
    this.media.classList.remove('hidden');
  }

  // ─── selected object: arrange ──────────────────────────────────────────────

  selectedOverlay() {
    const ov = this.ed.selectedOverlayData, el = this.ed.selectedOverlayEl;
    return ov && el && this.slide?.overlays?.includes(ov) ? { ov, el } : null;
  }

  commitOverlays(reselectId) {
    const s = this.slide;
    this.ed.saveMod(s.id, 'overlays', JSON.parse(JSON.stringify(s.overlays)));
    this.rerender();
    this.refreshTimeline();
  }

  duplicateObject() {
    const sel = this.selectedOverlay();
    if (!sel) return this.flash('Select a text box or picture first.');
    this.ed.pushUndo();
    const copy = JSON.parse(JSON.stringify(sel.ov));
    copy.id = 'ov-' + Date.now();
    copy.x = (parseFloat(copy.x) + 3).toFixed(1) + '%';
    copy.y = (parseFloat(copy.y) + 4).toFixed(1) + '%';
    this.slide.overlays.push(copy);
    this.commitOverlays();
  }

  reorderObject(delta) {
    // Elements placed directly on the slide (text boxes, buttons…): their stacking
    // order is their order in slide.elements (later = in front).
    const lel = this.ed.selectedLegacyEl, ldef = this.ed.selectedLegacyDef;
    if (lel && ldef && lel.isConnected) {
      const slide = this.engine.slideMap[this.ed.selectedLegacySlideId];
      const arr = slide?.elements || [];
      const i = arr.findIndex(e => e === ldef || (ldef.id && e.id === ldef.id)), j = i + delta;
      if (i < 0) return this.flash('Couldn\u2019t find that object on this slide.');
      if (j < 0 || j >= arr.length) return this.flash(delta > 0 ? 'Already at the front.' : 'Already at the back.');
      this.ed.pushUndo();
      [arr[i], arr[j]] = [arr[j], arr[i]];
      const other = lel.parentNode?.querySelector(`.slide-element[data-id="${CSS.escape(arr[i].id || '')}"]`);
      if (other) { if (delta > 0) other.after(lel); else other.before(lel); }
      this.ed.saveMod(slide.id, 'elements', JSON.parse(JSON.stringify(arr)));
      this.ed.updateModCount();
      return this.flash(delta > 0 ? 'Moved forward.' : 'Moved backward.');
    }
    const sel = this.selectedOverlay();
    if (!sel) return this.flash('Select a text box or picture first.');
    const arr = this.slide.overlays, i = arr.indexOf(sel.ov), j = i + delta;
    if (j < 0 || j >= arr.length) return;
    this.ed.pushUndo();
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.commitOverlays();
  }

  alignObject(axis, f) {
    // Elements placed directly on the slide (text boxes, buttons, characters).
    const lel = this.ed.selectedLegacyEl, ldef = this.ed.selectedLegacyDef;
    if (lel && ldef && lel.isConnected) {
      const slide = this.engine.slideMap[this.ed.selectedLegacySlideId];
      const d = (slide?.elements || []).find(e => e === ldef || (ldef.id && e.id === ldef.id));
      if (d) {
        const stage = document.getElementById('stage').getBoundingClientRect();
        const r = lel.getBoundingClientRect();
        this.ed.pushUndo();
        const pct = axis === 'x' ? (100 - r.width / stage.width * 100) * f : (100 - r.height / stage.height * 100) * f;
        const v = Math.round(pct * 10) / 10;
        d[axis] = v; if (d !== ldef) ldef[axis] = v;
        lel.style[axis === 'x' ? 'left' : 'top'] = v + '%';
        this.ed.saveMod(slide.id, 'elements', JSON.parse(JSON.stringify(slide.elements)));
        this.ed.updateModCount();
        return;
      }
    }
    const sel = this.selectedOverlay();
    if (!sel) return this.flash('Select a text box or picture first.');
    this.ed.pushUndo();
    if (axis === 'x') sel.ov.x = ((100 - sel.el.offsetWidth / 1280 * 100) * f).toFixed(2) + '%';
    else sel.ov.y = ((100 - sel.el.offsetHeight / 720 * 100) * f).toFixed(2) + '%';
    this.commitOverlays();
  }

  flash(msg) {
    this.ed.setSaveStatus(msg);
    clearTimeout(this.flashT);
    this.flashT = setTimeout(() => { if (this.take('layout-save-status').textContent === msg) this.ed.setSaveStatus(''); }, 3000);
  }

  // ─── Timeline ──────────────────────────────────────────────────────────────

  timelineObjects() {
    const s = this.slide, out = [];
    const q = sel => document.querySelector(`#slide-layer ${sel}`);
    const snip = t => { const d = document.createElement('div'); d.innerHTML = String(t || ''); return d.textContent.trim().slice(0, 40); };
    const cardDefault = s.type === 'title' ? 'zoom-in' : s.type === 'info' ? 'fade' : 'slide-up';
    const fixed = (kind, name, el, enterProp, delayProp, def) => out.push({
      kind, name, el, icon: kind === 'char' ? '🧍' : '▭',
      enter: s[enterProp] ?? def, delay: s[delayProp] ?? 0,
      save: (k, v) => { this.ed.pushUndo(); this.ed.saveMod(s.id, k === 'enter' ? enterProp : delayProp, v); },
      select: () => this.ed.selectDraggable(el, s),
    });
    const ch = q('[data-editable="char"]');
    if (ch) fixed('char', this.engine.module.characters?.[s.character]?.name || 'Character', ch, 'characterEnter', 'charDelay', 'slide-right');
    const bub = q('[data-editable="bubble"]');
    if (bub) fixed('bubble', 'Speech bubble', bub, 'bubbleEnter', 'bubbleDelay', 'slide-up');
    const card = q('[data-editable="card"]');
    if (card) fixed('card', s.type === 'choice' ? 'Choice card' : s.type === 'question' ? 'Question card' : 'Card', card, 'cardEnter', 'cardDelay', cardDefault);

    for (const ov of s.overlays || []) {
      const el = q(`.overlay-el[data-overlay-id="${CSS.escape(ov.id)}"]`);
      out.push({
        kind: 'overlay', el, icon: ov.type === 'image' ? '🖼' : 'T',
        name: ov.type === 'image' ? (ov.alt || ov.src?.split('/').pop() || 'Picture') : snip(ov.text || ov.blocks?.[0]?.text) || 'Text box',
        enter: ov.enter || 'fade', delay: ov.delay || 0,
        save: (k, v) => { this.ed.pushUndo(); ov[k] = v; this.ed.saveMod(s.id, 'overlays', JSON.parse(JSON.stringify(s.overlays))); },
        select: () => { if (el) { this.ed.selectOverlay(el, s, ov); this.ed.refreshOverlayOpts?.(ov); this.take('lp-overlay-opts')?.classList.toggle('hidden', ov.type !== 'text'); } },
      });
    }
    for (const def of s.elements || []) {
      const el = def.id ? q(`.slide-element[data-id="${CSS.escape(def.id)}"]`) : null;
      out.push({
        kind: 'element', el, icon: 'T', name: snip(def.content) || def.id || def.type,
        enter: def.enter ?? 'fade', delay: def.delay ?? 0,
        save: (k, v) => { this.ed.pushUndo(); def[k] = v; this.ed.saveMod(s.id, 'elements', JSON.parse(JSON.stringify(s.elements))); },
        select: () => { if (el) this.ed.selectLegacyEl(el, def, s.id); },
      });
    }
    for (const hs of s.hotspots || []) {
      const el = q(`.hotspot-el[data-hotspot-id="${CSS.escape(hs.id)}"]`);
      out.push({ kind: 'hotspot', el, icon: '◎', name: 'Hotspot: ' + (hs.label || hs.id), enter: null, delay: 0,
        select: () => { if (el) this.ed.selectHotspot(el, s, hs); } });
    }
    return out;
  }

  refreshTimeline() {
    const p = this.bottomPanels.timeline;
    p.innerHTML = '';
    if (!this.slide) return;
    const objs = this.tlObjs = this.timelineObjects();
    const table = this.h('div', 'st-tl');
    const head = this.h('div', 'st-tl-row st-tl-head');
    const ruler = this.h('div', 'st-tl-track st-tl-ruler');
    for (let i = 0; i <= ST_TL_SECONDS; i++) {
      const t = this.h('span', 'st-tl-tick', i + 's'); t.style.left = i * ST_PX_PER_SEC + 'px'; ruler.appendChild(t);
    }
    head.append(this.h('div', 'st-tl-name', 'Object'), this.h('div', 'st-tl-anim', 'Entrance'), ruler);
    table.appendChild(head);
    if (!objs.length) table.appendChild(this.h('p', 'st-hint', 'Nothing on this slide yet. Use the Insert tab to add objects.'));
    // Front-most object first, like Storyline's timeline.
    [...objs].reverse().forEach(o => {
      const row = this.h('div', 'st-tl-row'); o.row = row;
      const name = this.h('button', 'st-tl-name');
      name.append(this.h('span', 'st-tl-ico', o.icon), this.h('span', '', o.name));
      name.title = 'Select on the slide';
      name.addEventListener('click', () => { o.select(); this.onSelection(); });
      const anim = this.h('div', 'st-tl-anim');
      const track = this.h('div', 'st-tl-track');
      const bar = this.h('div', 'st-tl-bar');
      const label = this.h('span', 'st-tl-bar-label');
      bar.appendChild(label);
      const paint = () => {
        bar.style.left = o.delay * ST_PX_PER_SEC + 'px';
        label.textContent = o.enter == null ? 'always visible' : o.delay ? `starts at ${(+o.delay).toFixed(1)}s` : 'starts at 0s';
      };
      paint();
      if (o.enter != null) {
        const sel = this.select(ST_ENTER, v => { o.enter = v; o.save('enter', v); this.rerender(); });
        sel.value = o.enter; sel.title = 'Entrance animation';
        anim.appendChild(sel);
        bar.title = 'Drag to change when this object appears';
        bar.addEventListener('mousedown', e => {
          e.preventDefault();
          const x0 = e.clientX, d0 = +o.delay;
          const move = ev => {
            o.delay = Math.max(0, Math.min(ST_TL_SECONDS - 0.5, Math.round((d0 + (ev.clientX - x0) / ST_PX_PER_SEC) * 10) / 10));
            paint();
          };
          const up = () => {
            document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
            if (o.delay !== d0) o.save('delay', o.delay);
          };
          document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
        });
      } else {
        anim.appendChild(this.h('span', 'st-hint', 'none'));
        bar.classList.add('fixed');
      }
      track.appendChild(bar);
      row.append(name, anim, track);
      table.appendChild(row);
    });
    p.appendChild(table);
    this.highlightTimeline();
  }

  selectedEl() {
    const e = this.ed;
    return e.selectedOverlayEl || e.selectedHotspotEl || e.selectedLegacyEl || e.selectedDraggableEl || null;
  }

  highlightTimeline() {
    const sel = this.selectedEl();
    for (const o of this.tlObjs || []) o.row?.classList.toggle('selected', !!sel && o.el === sel);
  }

  // ─── States ────────────────────────────────────────────────────────────────

  refreshStates() {
    const p = this.bottomPanels.states;
    p.innerHTML = '';
    const el = this.selectedEl();
    const obj = (this.tlObjs || []).find(o => o.el === el);
    if (!el || !obj) {
      p.appendChild(this.h('p', 'st-hint', 'Select an object on the slide to see its states.'));
      return;
    }
    const canState = !!el.dataset.elId;
    p.appendChild(this.h('div', 'st-states-title', `States for: ${obj.name}`));
    const rowEl = this.h('div', 'st-states');
    const current = [...el.classList].find(c => c.startsWith('state-'))?.slice(6) || 'normal';
    for (const [id, name, desc] of [['normal', 'Normal', 'How it first appears'], ['visited', 'Visited', 'After the learner clicks it'],
      ['selected', 'Selected', 'While it is the chosen one'], ['disabled', 'Disabled', 'Visible but not clickable'], ['hidden', 'Hidden', 'Not shown']]) {
      const b = this.h('button', 'st-state');
      if (id === current) b.classList.add('active');
      b.append(this.h('strong', '', name), this.h('span', '', desc));
      b.disabled = !canState && id !== 'normal';
      b.addEventListener('click', () => { this.engine.paintState(el, id); this.refreshStates(); });
      rowEl.appendChild(b);
    }
    p.append(rowEl, this.h('p', 'st-hint', canState
      ? 'Click a state to see it on the slide (a look only; nothing is saved). To change states for learners, add a trigger with the action "setState".'
      : 'States work on text boxes, pictures and hotspots. Cards, bubbles and characters stay in their Normal state.'));
  }

  // ─── Slide Layers ──────────────────────────────────────────────────────────

  commitLayers() {
    const s = this.slide;
    this.ed.saveMod(s.id, 'layers', JSON.parse(JSON.stringify(s.layers || [])));
    this.ed.refreshTriggerPanel(s);
  }

  addLayer() {
    const s = this.slide;
    if (!s) return;
    this.ed.pushUndo();
    if (!s.layers) s.layers = [];
    let n = s.layers.length + 1, id;
    do { id = 'layer-' + n++; } while (s.layers.some(l => l.id === id));
    s.layers.push({ id, modal: true, overlays: [{ id: id + '-text', type: 'text', text: 'Layer text', style: 'body',
      x: '25%', y: '32%', w: '50%', bgColor: 'rgba(255,255,255,0.95)', borderRadius: 12 }] });
    this.commitLayers();
    this.previewLayers.add(id);
    this.refreshLayers();
  }

  refreshLayers() {
    const s = this.slide, list = this.layerList;
    list.innerHTML = '';
    if (!s) return;
    // Top layer first, base layer last, as in Storyline.
    [...(s.layers || [])].reverse().forEach(ly => {
      const row = this.h('div', 'st-layer');
      const on = this.previewLayers.has(ly.id);
      const eye = this.btn(on ? '👁' : '◌', '', on ? 'Hide on the slide' : 'Show on the slide', () => {
        on ? this.previewLayers.delete(ly.id) : this.previewLayers.add(ly.id);
        this.refreshLayers();
      }, 'st-mini');
      const name = this.h('input', 'st-input'); name.value = ly.id; name.title = 'Layer name (triggers use this name)';
      name.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); });
      name.addEventListener('change', () => {
        const v = name.value.trim().replace(/\s+/g, '-');
        if (!v || s.layers.some(l => l !== ly && l.id === v)) { name.value = ly.id; return; }
        this.ed.pushUndo();
        const old = ly.id; ly.id = v;
        for (const t of s.triggers || []) {
          if (t.on === 'layerShow:' + old) t.on = 'layerShow:' + v;
          for (const a of t.do || []) if (a.layer === old) a.layer = v;
        }
        if (s.triggers) this.ed.saveMod(s.id, 'triggers', JSON.parse(JSON.stringify(s.triggers)));
        if (this.previewLayers.delete(old)) this.previewLayers.add(v);
        this.commitLayers(); this.refreshLayers();
      });
      const del = this.btn('✕', '', 'Delete this layer', () => {
        this.ed.pushUndo();
        s.layers = s.layers.filter(l => l !== ly);
        this.previewLayers.delete(ly.id);
        this.commitLayers(); this.refreshLayers();
      }, 'st-mini');
      const top = this.h('div', 'st-layer-top'); top.append(eye, name, del);
      row.appendChild(top);

      const opts = this.h('div', 'st-layer-opts');
      const check = (label, key, title, dflt = false) => {
        const l = this.h('label', 'st-check'); l.title = title;
        const c = this.h('input'); c.type = 'checkbox'; c.checked = ly[key] ?? dflt;
        c.addEventListener('change', () => { this.ed.pushUndo(); ly[key] = c.checked; this.commitLayers(); this.refreshLayers(); });
        l.append(c, document.createTextNode(label)); return l;
      };
      opts.append(check('Popup', 'modal', 'Dim the slide behind it and add a close button'),
                  check('Hide base', 'hideBase', 'Hide the slide underneath while this layer shows'),
                  check('Show at start', 'visible', 'Show as soon as the slide opens'));
      row.appendChild(opts);
      for (const ov of ly.overlays || []) {
        if (ov.type !== 'text' || ov.blocks?.length) continue;
        const ta = this.h('textarea', 'st-input'); ta.rows = 2; ta.value = ov.text || ''; ta.title = 'Text on this layer';
        ta.addEventListener('keydown', e => e.stopPropagation());
        ta.addEventListener('change', () => { this.ed.pushUndo(); ov.text = ta.value; this.commitLayers(); this.refreshLayers(); });
        row.appendChild(ta);
      }
      list.appendChild(row);
    });
    const base = this.h('div', 'st-layer st-layer-base');
    base.append(this.h('span', 'st-ico', '▤'), this.h('span', '', 'Base Layer'));
    list.appendChild(base);

    // Show the previewed layers on the stage.
    document.querySelectorAll('.slide-layer-el').forEach(el => el.remove());
    document.getElementById('slide-layer')?.classList.remove('base-hidden');
    for (const id of this.previewLayers) if ((s.layers || []).some(l => l.id === id)) this.engine.showLayer(s, id);
  }

  // ─── zoom ──────────────────────────────────────────────────────────────────

  nudgeZoom(d) {
    const cur = Math.round(this.currentScale * 100 / 5) * 5;
    this.zoom = Math.max(25, Math.min(200, cur + d)) / 100;
    this.scaleStage();
  }

  scaleStage() {
    const area = this.stageArea, stage = this.take('stage'), wrap = this.take('stage-wrap');
    if (!area || !stage || !wrap) return;
    const pad = 16;
    const fit = Math.max(0.1, Math.min((area.clientWidth - pad * 2) / 1280, (area.clientHeight - pad * 2) / 720));
    const scale = this.zoom === 'fit' ? fit : this.zoom;
    this.currentScale = scale;
    stage.style.transform = `scale(${scale})`;
    stage.style.transformOrigin = 'top left';
    wrap.style.paddingLeft = wrap.style.paddingTop = '0';
    wrap.style.width = Math.round(1280 * scale) + 'px';
    wrap.style.height = Math.round(720 * scale) + 'px';
    if (this.zoomLabel) {
      this.zoomLabel.textContent = Math.round(scale * 100) + '%' + (this.zoom === 'fit' ? ' (fit)' : '');
      this.zoomSlider.value = Math.round(scale * 100);
    }
  }
}

window.StudioShell = StudioShell;
