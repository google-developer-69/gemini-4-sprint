// Interface tests: ui.js and audio.js against a fake DOM and a fake AudioContext.
// Run from the tidebreak folder: node tests/interface.test.mjs

import assert from 'node:assert/strict';

// ---------- importing with no DOM and no Web Audio must not throw ----------
assert.equal(typeof globalThis.document, 'undefined');
assert.equal(typeof globalThis.AudioContext, 'undefined');
const { createUI, formatClock, formatValue, alertLevel } = await import('../src/ui.js');
const { createAudio } = await import('../src/audio.js');
const { CFG } = await import('../src/config.js');

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (err) { console.log(`FAIL ${name}`); throw err; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- fake DOM ----------
let writes = 0;
function makeDoc() {
  const win = {
    listeners: new Map(),
    coarse: false,
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); },
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
    dispatch(type, ev) { for (const fn of [...(this.listeners.get(type) || [])]) fn(ev); },
    count() { let n = 0; for (const s of this.listeners.values()) n += s.size; return n; },
    matchMedia(q) { return { matches: q.includes('coarse') ? win.coarse : false }; }
  };
  const doc = { defaultView: win, focused: null };
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.listeners = new Map();
      this._text = '';
      this._html = '';
      this._classes = new Set();
      const props = {};
      this.style = {
        props,
        setProperty(k, v) { writes++; props[k] = String(v); },
        getPropertyValue(k) { return props[k] ?? ''; },
        removeProperty(k) { writes++; delete props[k]; }
      };
      const classes = this._classes;
      this.classList = {
        add: (...c) => { writes++; c.forEach((x) => classes.add(x)); },
        remove: (...c) => { writes++; c.forEach((x) => classes.delete(x)); },
        toggle: (c, on) => { writes++; const want = on === undefined ? !classes.has(c) : !!on; if (want) classes.add(c); else classes.delete(c); return want; },
        contains: (c) => classes.has(c)
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { writes++; this._classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this._classes.add(c)); }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { writes++; this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = String(v); }
    get innerHTML() { return this._html; }
    set innerHTML(v) { writes++; this._html = String(v); }
    get offsetWidth() { return 100; }
    get firstChild() { return this.children[0] || null; }
    appendChild(c) { writes++; if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); return c; }
    removeChild(c) { writes++; const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    setAttribute(k, v) { writes++; this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { writes++; delete this.attrs[k]; }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    click() { for (const fn of [...(this.listeners.get('click') || [])]) fn({ type: 'click' }); }
    focus() { doc.focused = this; }
    has(c) { return this._classes.has(c); }
    find(cls) { return this.findAll(cls)[0] || null; }
    findAll(cls, out = []) { for (const c of this.children) { if (c._classes.has(cls)) out.push(c); c.findAll(cls, out); } return out; }
    get visible() { for (let n = this; n; n = n.parentNode) if (n._classes && n._classes.has('tb-hide')) return false; return true; }
  }
  doc.createElement = (tag) => new El(tag);
  doc.root = new El('div');
  return doc;
}

const baseView = (over = {}) => ({
  timeLeft: 125, t01: 0.4, hp: 80, maxHp: 100, stamina: 0.7, value: 1300, count: 3, weight: 0.42,
  alert: 0, prompt: null, extractProgress: 0, empCharges: 2, bearing: 0.5, distance: 87.3,
  swimming: false, waterDepth: 0, touch: false, ...over
});
const key = (k, extra = {}) => ({ key: k, code: k === ' ' ? 'Space' : k, preventDefault() { this.prevented = true; }, ...extra });

// ================= UI =================
await test('helpers: clock, value and alert level', () => {
  assert.equal(formatClock(125), '2:05');
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(29.2), '0:30');
  assert.equal(formatClock(-4), '0:00');
  assert.equal(formatValue(1300), '1,300');
  assert.equal(formatValue(0), '0');
  assert.deepEqual([0, 0.5, 1].map(alertLevel), [0, 1, 2]);
});

await test('createUI builds into the root; dispose leaves it empty and removes listeners', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  assert.equal(doc.root.children.length, 1);
  assert.ok(doc.root.find('tb-hud') && doc.root.find('tb-title') && doc.root.find('tb-pause') && doc.root.find('tb-result'));
  assert.ok(doc.defaultView.count() > 0, 'a key listener is registered');
  for (const m of ['showTitle', 'showHUD', 'showPause', 'showResult', 'update', 'flash', 'toast', 'setMuted', 'dispose']) {
    assert.equal(typeof ui[m], 'function', m);
  }
  ui.toast('pending');
  ui.flash('hurt');
  ui.dispose();
  assert.equal(doc.root.children.length, 0);
  assert.equal(doc.defaultView.count(), 0);
  const btn = doc.root.find('tb-btn');
  assert.equal(btn, null);
  // everything is a safe no-op after dispose
  ui.update(baseView()); ui.toast('x'); ui.flash('hurt'); ui.showHUD(); ui.setMuted(true); ui.dispose();
  assert.equal(doc.root.children.length, 0);
});

await test('title: teaches the game, shows best, Start button and Enter/Space call onStart', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const title = doc.root.find('tb-title');
  assert.equal(title.visible, false);
  let starts = 0;
  ui.showTitle({ best: 0, onStart: () => starts++ });
  assert.equal(title.visible, true);
  assert.equal(doc.root.find('tb-hud').visible, false);
  assert.equal(doc.root.find('tb-logo').textContent, 'TIDEBREAK');
  assert.equal(doc.root.find('tb-best').visible, false, 'no best line when best is 0');
  assert.equal(doc.root.findAll('tb-rule').length, 3);
  const text = title.textContent;
  assert.match(text, /only counts if you extract/i);
  assert.match(text, /cones/i);
  assert.match(text, /Crouch/);
  assert.match(text, /tide rises/i);
  assert.match(text, /lowlands/i);
  for (const r of doc.root.findAll('tb-rule-icon')) assert.match(r.innerHTML, /<svg/);
  assert.ok(doc.root.findAll('tb-key').some((k) => k.textContent === 'Shift'), 'key-caps are shown');
  assert.ok(doc.root.find('tb-for-touch').textContent.includes('Left stick'));

  const btn = title.find('tb-btn-primary');
  assert.equal(btn.textContent, 'Start run');
  assert.equal(doc.focused, btn, 'the start button is focused');
  btn.click();
  assert.equal(starts, 1);

  ui.showTitle({ best: 1300, onStart: () => starts++ });
  assert.equal(doc.root.find('tb-best').visible, true);
  assert.equal(doc.root.find('tb-best-num').textContent, '1,300');
  const ev = key('Enter');
  doc.defaultView.dispatch('keydown', ev);
  assert.equal(starts, 2);
  assert.equal(ev.prevented, true);
  btn.click(); // the click a browser sends after Enter on a focused button must not start twice
  assert.equal(starts, 2);

  ui.showTitle({ best: 1300, onStart: () => starts++ });
  doc.defaultView.dispatch('keydown', key(' '));
  assert.equal(starts, 3);

  ui.showTitle({ best: 1300, onStart: () => starts++ });
  doc.defaultView.dispatch('keydown', key('a'));
  doc.defaultView.dispatch('keydown', key('Enter', { repeat: true }));
  assert.equal(starts, 3, 'other keys and key repeat do not start');

  ui.showHUD();
  assert.equal(title.visible, false);
  doc.defaultView.dispatch('keydown', key('Enter'));
  assert.equal(starts, 3, 'Enter does nothing during a run');
  ui.dispose();
});

await test('title: touch layout on coarse pointers', () => {
  const doc = makeDoc();
  doc.defaultView.coarse = true;
  const ui = createUI(doc.root);
  ui.showTitle({ best: 0, onStart() {} });
  assert.equal(doc.root.children[0].has('tb-touch'), true);
  ui.dispose();
  const doc2 = makeDoc();
  const ui2 = createUI(doc2.root);
  ui2.showTitle({ best: 0, onStart() {} });
  assert.equal(doc2.root.children[0].has('tb-touch'), false);
  ui2.dispose();
});

await test('update: an identical view performs zero DOM writes the second time', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const view = baseView({ prompt: { text: 'Hold E: Relic (+900)', progress: 0.5 }, alert: 0.6, swimming: true });
  let before = writes;
  ui.update(view);
  assert.ok(writes > before, 'the first update writes');
  before = writes;
  ui.update(view);
  assert.equal(writes - before, 0);
  ui.update({ ...view, prompt: { text: 'Hold E: Relic (+900)', progress: 0.5 } });
  assert.equal(writes - before, 0, 'a fresh but equal prompt object writes nothing');
  ui.update({ ...view, timeLeft: 124.999, hp: 80.001, bearing: 0.5001, distance: 87.31 });
  assert.equal(writes - before, 0, 'sub-step changes write nothing');
  ui.update({ ...view, timeLeft: 123.5 });
  assert.equal(writes - before, 1, 'one changed value is one write');
  ui.dispose();
});

await test('HUD: clock, bars, loot, EMP pips, compass', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const hud = doc.root.find('tb-hud');
  assert.equal(hud.visible, true);
  ui.update(baseView());
  const clock = hud.find('tb-clock');
  assert.equal(clock.textContent, '2:05');
  assert.equal(clock.has('tb-urgent'), false);
  ui.update(baseView({ timeLeft: 30.5 }));
  assert.equal(clock.has('tb-urgent'), false, '31 s left is not urgent yet');
  ui.update(baseView({ timeLeft: 29.4 }));
  assert.equal(clock.textContent, '0:30');
  assert.equal(clock.has('tb-urgent'), true);
  ui.update(baseView({ timeLeft: 0 }));
  assert.equal(clock.textContent, '0:00');

  ui.update(baseView());
  assert.equal(clock.has('tb-urgent'), false);
  assert.equal(hud.find('tb-tide').find('tb-fill').style.props['--v'], '0.40');
  assert.equal(hud.find('tb-tide').find('tb-num').textContent, '40%');
  assert.equal(hud.find('tb-hp').find('tb-fill').style.props['--v'], '0.80');
  assert.equal(hud.find('tb-stamina').find('tb-fill').style.props['--v'], '0.70');
  assert.equal(hud.find('tb-value').textContent, '1,300');
  assert.equal(hud.find('tb-count').textContent, '3 crates');
  assert.equal(hud.find('tb-pack').find('tb-fill').style.props['--v'], '0.42');
  assert.equal(hud.findAll('tb-pip').length, CFG.EMP.CHARGES);
  assert.equal(hud.findAll('tb-pip').filter((p) => p.has('tb-on')).length, 2);
  ui.update(baseView({ empCharges: 1, count: 1, hp: 20 }));
  assert.equal(hud.findAll('tb-pip').filter((p) => p.has('tb-on')).length, 1);
  assert.equal(hud.find('tb-count').textContent, '1 crate');
  assert.equal(hud.find('tb-hp').has('tb-low'), true);

  ui.update(baseView({ bearing: Math.PI / 2, distance: 87.3 }));
  assert.equal(hud.find('tb-needle').style.props['--rot'], '90deg');
  assert.equal(hud.find('tb-dist').textContent, '87 m');
  ui.update(baseView({ bearing: -Math.PI / 2 - Math.PI * 2, distance: 2 }));
  assert.equal(hud.find('tb-needle').style.props['--rot'], '-90deg');
  assert.equal(hud.find('tb-dist').textContent, 'HERE');
  assert.ok(hud.find('tb-cross'), 'there is a crosshair');
  ui.dispose();
});

await test('HUD: alert escalates in text and level', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const box = doc.root.find('tb-alert');
  const seen = [];
  for (const a of [0, 0.5, 1]) {
    ui.update(baseView({ alert: a }));
    seen.push([box.getAttribute('data-level'), box.find('tb-alert-text').textContent, box.find('tb-fill').style.props['--v']]);
  }
  assert.deepEqual(seen, [['0', 'CALM', '0.00'], ['1', 'SUSPICIOUS', '0.50'], ['2', 'HUNTED', '1.00']]);
  ui.dispose();
});

await test('HUD: prompt shows, hides and reflects progress; extract progress too', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const prompt = doc.root.find('tb-prompt');
  const ring = prompt.find('tb-ring');
  assert.equal(prompt.getAttribute('aria-live'), 'polite');
  ui.update(baseView());
  assert.equal(prompt.visible, false);
  ui.update(baseView({ prompt: { text: 'Hold E: Relic (+900)', progress: 0.25 } }));
  assert.equal(prompt.visible, true);
  assert.equal(prompt.find('tb-prompt-text').textContent, 'Hold E: Relic (+900)');
  assert.equal(ring.style.props['--p'], '0.25');
  ui.update(baseView({ prompt: { text: 'Hold E: Relic (+900)', progress: 0.8 } }));
  assert.equal(ring.style.props['--p'], '0.80');
  ui.update(baseView());
  assert.equal(prompt.visible, false);

  ui.update(baseView({ extractProgress: 0.6 }));
  assert.equal(prompt.visible, true);
  assert.equal(ring.style.props['--p'], '0.60');
  assert.equal(prompt.has('tb-extract'), true);
  assert.match(prompt.find('tb-prompt-text').textContent, /Extract/);
  ui.update(baseView({ prompt: { text: 'Hold E: Board the boat', progress: 0 }, extractProgress: 0.9 }));
  assert.equal(ring.style.props['--p'], '0.90');
  ui.update(baseView());
  assert.equal(prompt.visible, false);
  ui.dispose();
});

await test('HUD: touch hides keyboard hints; water warnings', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const wrap = doc.root.children[0];
  ui.update(baseView({ prompt: { text: 'Hold E: Relic (+900)', progress: 0.1 } }));
  assert.equal(wrap.has('tb-touch'), false);
  ui.update(baseView({ touch: true, prompt: { text: 'Hold E: Relic (+900)', progress: 0.1 } }));
  assert.equal(wrap.has('tb-touch'), true);
  assert.equal(doc.root.find('tb-prompt-text').textContent, 'Hold: Relic (+900)');
  assert.ok(doc.root.find('tb-hints').has('tb-kbd-hint') && doc.root.find('tb-ring-key').has('tb-kbd-hint'));

  const warn = doc.root.find('tb-warning');
  assert.equal(warn.visible, false);
  ui.update(baseView({ swimming: true, waterDepth: 1.5 }));
  assert.equal(warn.visible, true);
  assert.match(warn.textContent, /SWIMMING/);
  ui.update(baseView({ swimming: true, waterDepth: CFG.DROWN_DEPTH + 0.1 }));
  assert.match(warn.textContent, /DROWNING/);
  assert.equal(warn.getAttribute('data-kind'), 'drown');
  ui.update(baseView());
  assert.equal(warn.visible, false);
  ui.dispose();
});

await test('flash and toast', async () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  for (const kind of ['hurt', 'pickup', 'spotted', 'emp', 'lost']) {
    const node = doc.root.find(`tb-flash-${kind}`);
    assert.ok(node, kind);
    assert.equal(node.has('tb-go'), false);
    ui.flash(kind);
    assert.equal(node.has('tb-go'), true);
  }
  assert.equal(doc.root.find('tb-flash-spotted').textContent, 'SPOTTED');
  ui.flash('nonsense'); // ignored
  await sleep(700);
  assert.equal(doc.root.find('tb-flash-hurt').has('tb-go'), false, 'the flash clears itself');

  const toasts = doc.root.find('tb-toasts');
  assert.equal(toasts.getAttribute('aria-live'), 'polite');
  ui.toast('Relic +900');
  assert.equal(toasts.children.length, 1);
  assert.equal(toasts.children[0].textContent, 'Relic +900');
  for (let i = 0; i < 6; i++) ui.toast(`t${i}`);
  assert.equal(toasts.children.length, 3, 'the stack is capped');
  assert.equal(toasts.children[2].textContent, 't5');
  await sleep(2900);
  assert.equal(toasts.children.length, 0, 'toasts remove themselves');

  const badge = doc.root.find('tb-muted');
  assert.equal(badge.visible, false);
  ui.setMuted(true);
  assert.equal(badge.visible, true);
  ui.setMuted(false);
  assert.equal(badge.visible, false);
  ui.dispose();
});

await test('pause: Resume and Restart', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const pause = doc.root.find('tb-pause');
  assert.equal(pause.visible, false);
  const calls = [];
  ui.showPause({ onResume: () => calls.push('resume'), onRestart: () => calls.push('restart') });
  assert.equal(pause.visible, true);
  assert.equal(doc.root.find('tb-hud').visible, true, 'the HUD stays behind the pause panel');
  const [resume, restart] = pause.findAll('tb-btn');
  assert.equal(resume.textContent, 'Resume');
  assert.equal(restart.textContent, 'Restart');
  assert.equal(doc.focused, resume);
  resume.click();
  ui.showPause({ onResume: () => calls.push('resume'), onRestart: () => calls.push('restart') });
  restart.click();
  assert.deepEqual(calls, ['resume', 'restart']);
  ui.showHUD();
  assert.equal(pause.visible, false);
  resume.click();
  assert.deepEqual(calls, ['resume', 'restart'], 'a hidden pause button does nothing');
  ui.dispose();
});

await test('result: a different headline per outcome; banked is zero unless extracted', async () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const result = doc.root.find('tb-result');
  const heads = new Set();
  const subs = new Set();
  let restarts = 0;
  for (const outcome of ['extracted', 'caught', 'drowned', 'left']) {
    ui.showResult({ outcome, value: 1300, count: 3, totalCount: 16, seconds: 125, best: 1300, isBest: outcome === 'extracted', onRestart: () => restarts++ });
    assert.equal(result.visible, true);
    assert.equal(doc.root.find('tb-hud').visible, false);
    assert.equal(result.getAttribute('data-outcome'), outcome);
    heads.add(result.find('tb-result-head').textContent);
    subs.add(result.find('tb-result-sub').textContent);
    const banked = result.find('tb-banked').textContent;
    const note = result.find('tb-result-note').textContent;
    if (outcome === 'extracted') {
      assert.equal(banked, '1,300');
      assert.doesNotMatch(note, /lost/i);
      assert.equal(result.find('tb-newbest').visible, true);
    } else {
      assert.equal(banked, '0');
      assert.match(note, /lost/i, 'says plainly that loot was lost');
      assert.match(note, /1,300/);
      assert.equal(result.find('tb-newbest').visible, false);
    }
    const vals = result.findAll('tb-stat-val').map((n) => n.textContent);
    assert.deepEqual(vals, ['3 / 16', '2:05', '1,300']);
  }
  assert.equal(heads.size, 4);
  assert.equal(subs.size, 4);

  ui.showResult({ outcome: 'caught', value: 0, count: 0, totalCount: 16, seconds: 40, best: 0, isBest: false, onRestart: () => restarts++ });
  assert.doesNotMatch(result.find('tb-result-note').textContent, /lost/i, 'nothing carried, nothing lost');

  const again = result.find('tb-btn-primary');
  assert.equal(again.textContent, 'Play again');
  assert.equal(doc.focused, again);
  doc.defaultView.dispatch('keydown', key(' '));
  again.click();
  assert.equal(restarts, 0, 'input right as the screen appears is ignored (a held Space must not skip it)');
  await sleep(560);
  doc.defaultView.dispatch('keydown', key('Enter'));
  assert.equal(restarts, 1);
  ui.showResult({ outcome: 'left', value: 0, count: 0, totalCount: 16, seconds: 210, best: 0, isBest: false, onRestart: () => restarts++ });
  await sleep(560);
  again.click();
  assert.equal(restarts, 2);
  ui.dispose();
});

// ================= audio =================
const NAMES = ['step', 'stepWater', 'jump', 'land', 'hurt', 'splash', 'open', 'pickup1', 'pickup2', 'pickup3', 'lost',
  'suspicious', 'spotted', 'zap', 'shorted', 'emp', 'extractStart', 'extractDone', 'win', 'lose', 'ui', 'tick'];

class FakeParam {
  constructor(v = 0) { this.value = v; this.target = v; this.calls = []; }
  setValueAtTime(v, t) { this.calls.push(['set', v, t]); this.target = v; return this; }
  linearRampToValueAtTime(v, t) { assert.ok(Number.isFinite(v) && Number.isFinite(t)); this.calls.push(['lin', v, t]); this.target = v; return this; }
  exponentialRampToValueAtTime(v, t) { assert.ok(v > 0, 'exponential ramps need a positive target'); this.calls.push(['exp', v, t]); this.target = v; return this; }
  setTargetAtTime(v, t, tc) { assert.ok(Number.isFinite(v) && tc > 0); this.calls.push(['target', v, t, tc]); this.target = v; return this; }
  cancelScheduledValues() { return this; }
}
class FakeNode {
  constructor(ctx, kind, params) {
    this.ctx = ctx; this.kind = kind; this.outputs = []; this.started = false; this.stopped = false;
    for (const p of params) this[p] = new FakeParam(p === 'gain' ? 1 : 0);
    ctx.created.push(this);
  }
  connect(dest) { assert.ok(dest, 'connect needs a destination'); this.outputs.push(dest); return dest; }
  disconnect() { this.outputs.length = 0; }
  start(t = 0) { this.started = true; this.startAt = t; }
  stop(t = 0) { this.stopped = true; this.stopAt = t; }
}
class FakeAudioContext {
  static instances = [];
  constructor() {
    this.created = []; this.currentTime = 0; this.sampleRate = 8000; this.state = 'suspended';
    this.destination = { kind: 'destination' }; this.resumed = 0; this.closed = false;
    FakeAudioContext.instances.push(this);
  }
  createGain() { return new FakeNode(this, 'gain', ['gain']); }
  createOscillator() { return new FakeNode(this, 'osc', ['frequency', 'detune']); }
  createBufferSource() { return new FakeNode(this, 'noise', ['playbackRate']); }
  createBiquadFilter() { return new FakeNode(this, 'filter', ['frequency', 'Q', 'gain']); }
  createDynamicsCompressor() { return new FakeNode(this, 'compressor', ['threshold', 'knee', 'ratio', 'attack', 'release']); }
  createBuffer(ch, len, rate) { const data = new Float32Array(len); return { length: len, sampleRate: rate, getChannelData: () => data }; }
  resume() { this.resumed++; this.state = 'running'; return Promise.resolve(); }
  close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
  kinds(from = 0) { return this.created.slice(from).map((n) => n.kind); }
}

await test('audio: every method is a safe no-op before unlock and without Web Audio', () => {
  const audio = createAudio();
  assert.equal(audio.muted, false);
  for (const n of NAMES) audio.play(n);
  audio.play('nope', { volume: 2 });
  audio.setAmbient({ alert: 1, tide: 1, swimming: true, running: true });
  audio.setAmbient();
  audio.setMuted(true);
  assert.equal(audio.muted, true);
  audio.unlock(); // no AudioContext exists in Node: must not throw
  audio.play('win');
  assert.equal(audio.nodes, null);
  audio.dispose();
  audio.dispose();
  audio.play('win');
});

globalThis.AudioContext = FakeAudioContext;

await test('audio: unlock builds the graph once and resumes the context', () => {
  const audio = createAudio();
  assert.equal(FakeAudioContext.instances.length, 0, 'no context before a user gesture');
  for (const n of NAMES) audio.play(n);
  assert.equal(FakeAudioContext.instances.length, 0);
  audio.unlock();
  const ctx = FakeAudioContext.instances.at(-1);
  assert.equal(ctx.resumed, 1);
  assert.ok(ctx.kinds().includes('compressor'), 'there is a limiter');
  const { master, limiter, sea, wind, drone } = audio.nodes;
  assert.ok(master.outputs.includes(ctx.destination));
  assert.ok(limiter.outputs.includes(master), 'the limiter feeds the master gain');
  assert.ok(master.gain.value > 0 && master.gain.value <= 1);
  for (const g of [sea, wind, drone]) assert.equal(g.gain.value, 0, 'beds start silent');
  const count = ctx.created.length;
  audio.unlock();
  assert.equal(FakeAudioContext.instances.at(-1), ctx, 'a second unlock reuses the context');
  assert.equal(ctx.created.length, count);
  audio.dispose();
  assert.equal(ctx.closed, true);
  assert.ok(ctx.created.filter((n) => n.kind === 'osc' && n.started).every((n) => n.stopped), 'loops are stopped');
});

await test('audio: every contract name creates nodes; unknown names create none', () => {
  const audio = createAudio();
  audio.unlock();
  const ctx = FakeAudioContext.instances.at(-1);
  const signatures = new Map();
  for (const name of NAMES) {
    ctx.currentTime += 5;
    // finish earlier voices so the voice cap never interferes
    for (const node of ctx.created) if (node.onended) { const f = node.onended; node.onended = null; f(); }
    const from = ctx.created.length;
    audio.play(name);
    const made = ctx.created.slice(from);
    assert.ok(made.length >= 3, `${name} creates nodes`);
    const sources = made.filter((n) => n.kind === 'osc' || n.kind === 'noise');
    assert.ok(sources.length >= 1 && sources.every((s) => s.started && s.stopped), `${name} starts and stops its sources`);
    assert.ok(sources.every((s) => s.stopAt > s.startAt && s.stopAt - ctx.currentTime < 4), `${name} is a short one-shot`);
    const peak = Math.max(...made.filter((n) => n.kind === 'gain').flatMap((g) => g.gain.calls.filter((c) => c[0] === 'lin').map((c) => c[1])));
    assert.ok(peak > 0 && peak <= 0.25, `${name} keeps a conservative level (${peak})`);
    signatures.set(name, JSON.stringify(made.map((n) => [n.kind, n.type, n.frequency ? Math.round(n.frequency.target / 20) : 0, n.gain ? n.gain.calls.length : 0])));
  }
  assert.equal(new Set(signatures.values()).size, NAMES.length, 'every sound has its own recipe');
  const richness = ['pickup1', 'pickup2', 'pickup3'].map((n) => JSON.parse(signatures.get(n)).filter((x) => x[0] === 'osc').length);
  assert.ok(richness[0] === 3 && richness[1] > richness[0] && richness[2] > richness[1], `pickups get richer by tier (${richness})`);

  const from = ctx.created.length;
  audio.play('nope');
  audio.play('toString');
  audio.play(undefined);
  audio.play('win', { volume: 0 });
  assert.equal(ctx.created.length, from, 'unknown names and zero volume create nothing');

  ctx.currentTime += 5;
  audio.play('ui', { volume: 0.5 });
  assert.equal(ctx.created[from].kind, 'gain');
  assert.equal(ctx.created[from].gain.value, 0.5, 'opts.volume scales the sound');
  audio.dispose();
  audio.play('win');
  assert.equal(ctx.created.length, from + ctx.created.slice(from).length);
});

await test('audio: footsteps are rate-limited', () => {
  const audio = createAudio();
  audio.unlock();
  const ctx = FakeAudioContext.instances.at(-1);
  ctx.currentTime = 10;
  let from = ctx.created.length;
  audio.play('step');
  const one = ctx.created.length - from;
  assert.ok(one > 0);
  for (let i = 0; i < 20; i++) { audio.play('step'); audio.play('stepWater'); }
  assert.equal(ctx.created.length - from, one, 'steps in the same instant do not stack');
  ctx.currentTime += 0.3;
  from = ctx.created.length;
  audio.play('stepWater');
  assert.ok(ctx.created.length > from, 'a later step plays');
  audio.dispose();
});

await test('audio: setMuted ramps the master gain', () => {
  const audio = createAudio();
  audio.unlock();
  const { master } = audio.nodes;
  const open = master.gain.value;
  audio.setMuted(true);
  assert.equal(audio.muted, true);
  assert.equal(master.gain.target, 0);
  assert.equal(master.gain.calls.at(-1)[0], 'target', 'muting is a smooth ramp, not a jump');
  audio.setMuted(false);
  assert.equal(audio.muted, false);
  assert.equal(master.gain.target, open);
  audio.dispose();

  const quiet = createAudio();
  quiet.setMuted(true);
  quiet.unlock();
  assert.equal(quiet.nodes.master.gain.value, 0, 'a mute chosen before unlock is honoured');
  quiet.dispose();
});

await test('audio: ambient beds follow tide, alert and swimming, and go silent when not running', () => {
  const audio = createAudio();
  audio.unlock();
  const n = audio.nodes;
  audio.setAmbient({ alert: 0, tide: 0, swimming: false, running: true });
  const lowSea = n.sea.gain.target, lowWind = n.wind.gain.target;
  assert.ok(lowSea > 0 && lowWind > 0);
  assert.equal(n.drone.gain.target, 0, 'no drone while nobody is aware');
  const calls = n.sea.gain.calls.length;
  audio.setAmbient({ alert: 0, tide: 0, swimming: false, running: true });
  assert.equal(n.sea.gain.calls.length, calls, 'unchanged ambient state schedules nothing');

  audio.setAmbient({ alert: 1, tide: 1, swimming: false, running: true });
  assert.ok(n.sea.gain.target > lowSea && n.wind.gain.target > lowWind, 'the sea and wind swell with the tide');
  assert.ok(n.drone.gain.target > 0, 'the drone comes in with alert');
  const highPitch = n.droneA.frequency.target;
  audio.setAmbient({ alert: 0.5, tide: 1, swimming: false, running: true });
  assert.ok(n.droneA.frequency.target < highPitch && n.drone.gain.target > 0, 'drone pitch and level follow alert');
  assert.ok(n.sea.gain.target + n.wind.gain.target + n.drone.gain.target + n.swell.gain.target + n.tremolo.gain.target < 0.6, 'beds stay well under full scale');

  const open = n.muffle.frequency.target;
  audio.setAmbient({ alert: 0.5, tide: 1, swimming: true, running: true });
  assert.ok(n.muffle.frequency.target < 1000 && n.muffle.frequency.target < open, 'swimming muffles everything');
  audio.setAmbient({ alert: 0.5, tide: 1, swimming: false, running: true });
  assert.equal(n.muffle.frequency.target, open);

  audio.setAmbient({ alert: 1, tide: 1, swimming: false, running: false });
  for (const name of ['sea', 'wind', 'drone', 'swell', 'tremolo']) assert.equal(n[name].gain.target, 0, `${name} is silent when not running`);
  for (const name of ['sea', 'wind', 'drone', 'muffle']) {
    const param = name === 'muffle' ? n[name].frequency : n[name].gain;
    assert.ok(param.calls.every((c) => c[0] === 'target'), `${name} only ever changes smoothly`);
  }
  audio.dispose();
});

await test('audio: a context that fails to build leaves audio as a no-op', () => {
  globalThis.AudioContext = class { constructor() { throw new Error('blocked'); } };
  const audio = createAudio();
  audio.unlock();
  audio.play('win');
  audio.setAmbient({ alert: 1, tide: 1, swimming: false, running: true });
  audio.setMuted(true);
  assert.equal(audio.nodes, null);
  audio.dispose();
  globalThis.AudioContext = FakeAudioContext;
});

console.log(`\ninterface: ${passed} tests passed`);
