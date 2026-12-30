// Interface tests: ui.js and audio.js against a fake DOM and a fake AudioContext.
// Run from the tidebreak folder: node tests/interface.test.mjs

import assert from 'node:assert/strict';

// ---------- importing with no DOM and no Web Audio must not throw ----------
assert.equal(typeof globalThis.document, 'undefined');
assert.equal(typeof globalThis.AudioContext, 'undefined');
const { createUI, formatClock, formatValue, alertLevel } = await import('../src/ui.js');
const { createAudio } = await import('../src/audio.js');
const { CFG, LOOKS, DEFAULT_LOOK, normaliseLook } = await import('../src/config.js');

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
    click(ev = {}) { this.fire('click', ev); }
    fire(type, ev = {}) { const e = { type, target: this, ...ev }; for (const fn of [...(this.listeners.get(type) || [])]) fn(e); return e; }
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

// ---------- customise ----------
const LOOK_KEYS = Object.keys(LOOKS);
const groupsOf = (doc) => doc.root.findAll('tb-cgroup');
const groupFor = (doc, k) => groupsOf(doc).find((g) => g.getAttribute('data-key') === k);
const optionsOf = (group) => group.findAll('tb-copt');
const optionFor = (doc, k, id) => optionsOf(groupFor(doc, k)).find((o) => o.getAttribute('data-id') === id);
const selectedIn = (group) => optionsOf(group).filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.getAttribute('data-id'));
const shownLook = (doc) => Object.fromEntries(LOOK_KEYS.map((k) => [k, selectedIn(groupFor(doc, k))[0]]));
const otherId = (k, id) => LOOKS[k].find((o) => o.id !== id).id;
const footButton = (doc, label) => doc.root.find('tb-custom-foot').findAll('tb-btn').find((b) => b.textContent === label);

await test('title: Customise button only with onCustomize; it calls the callback once', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const title = doc.root.find('tb-title');
  const custom = title.find('tb-btn-secondary');
  assert.equal(custom.textContent, 'Customise');
  let starts = 0, opens = 0;
  ui.showTitle({ best: 0, onStart: () => starts++ });
  assert.equal(custom.visible, false, 'no Customise button without onCustomize');
  custom.click();
  assert.equal(opens, 0);

  ui.showTitle({ best: 0, onStart: () => starts++, onCustomize: () => opens++ });
  assert.equal(custom.visible, true);
  assert.equal(title.find('tb-btn-primary').textContent, 'Start run', 'Start stays the primary action');
  assert.equal(doc.focused, title.find('tb-btn-primary'));
  // Enter while the Customise button has focus belongs to that button, not to Start
  doc.defaultView.dispatch('keydown', key('Enter', { target: custom }));
  doc.defaultView.dispatch('keyup', key('Enter'));
  assert.equal(starts, 0);
  custom.click();
  custom.click();
  assert.equal(opens, 1, 'a double click opens it once');
  assert.equal(starts, 0);

  ui.showTitle({ best: 0, onStart: () => starts++ });
  assert.equal(custom.visible, false, 'the button goes away again when the callback is dropped');
  ui.dispose();
});

await test('customise: one group per LOOKS key, one option per entry, initial look selected', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  assert.equal(typeof ui.showCustomize, 'function');
  const screen = doc.root.find('tb-custom');
  assert.equal(screen.visible, false);
  const look = { style: 'custom', body: 'male', skin: LOOKS.skin.at(-1).id, hair: LOOKS.hair.at(-1).id, hairColor: LOOKS.hairColor[0].id, outfit: LOOKS.outfit.at(-1).id, outfitColor: LOOKS.outfitColor.at(-1).id };
  const changes = [];
  ui.showTitle({ best: 0, onStart() {}, onCustomize() {} });
  ui.showCustomize({ look, onChange: (l) => changes.push(l), onDone() {} });
  assert.equal(screen.visible, true);
  assert.equal(doc.root.find('tb-title').visible, false, 'it replaces the title');
  assert.equal(doc.root.find('tb-hud').visible, false);
  assert.equal(screen.has('tb-screen'), false, 'no full-window backdrop over the character');

  const groups = groupsOf(doc);
  assert.deepEqual(groups.map((g) => g.getAttribute('data-key')), LOOK_KEYS);
  const headings = groups.map((g) => g.find('tb-label').textContent);
  assert.deepEqual(headings, ['Style', 'Body', 'Skin', 'Hair', 'Hair colour', 'Outfit', 'Outfit colour']);
  for (const k of LOOK_KEYS) {
    const g = groupFor(doc, k);
    const opts = optionsOf(g);
    assert.equal(g.getAttribute('role'), 'radiogroup');
    assert.equal(opts.length, LOOKS[k].length, `${k} has one option per entry`);
    assert.deepEqual(opts.map((o) => o.getAttribute('data-id')), LOOKS[k].map((o) => o.id));
    assert.ok(opts.every((o) => o.getAttribute('role') === 'radio' && o.tagName === 'BUTTON'));
    assert.deepEqual(selectedIn(g), [look[k]], `${k} shows the initial choice and only that`);
    assert.deepEqual(opts.filter((o) => o.getAttribute('tabindex') === '0').map((o) => o.getAttribute('data-id')), [look[k]], 'one tab stop per group');
    const entry = LOOKS[k].find((o) => o.id === look[k]);
    assert.equal(g.find('tb-cval').textContent, entry.label, 'the chosen label is written out');
    LOOKS[k].forEach((e, i) => {
      // every option carries its label, as text or as an accessible name
      assert.ok(opts[i].textContent === e.label || opts[i].getAttribute('aria-label') === e.label, `${k}/${e.id} is labelled`);
      const hex = (n) => '#' + n.toString(16).padStart(6, '0');
      if (e.color != null) assert.equal(opts[i].style.props['--sw'], hex(e.color));
      if (e.primary != null) { assert.equal(opts[i].style.props['--sw'], hex(e.primary)); assert.equal(opts[i].style.props['--sw2'], hex(e.secondary)); }
    });
  }
  assert.equal(doc.focused, optionFor(doc, LOOK_KEYS[0], look[LOOK_KEYS[0]]), 'focus lands on the first group');
  assert.ok(footButton(doc, 'Randomise') && footButton(doc, 'Done'));
  assert.equal(changes.length, 0, 'showing the screen is not a change');
  ui.dispose();
});

await test('customise: choosing an option calls onChange once with a full look that differs only in that key', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  let current = { ...DEFAULT_LOOK };
  ui.showCustomize({ look: current, onChange: (l) => changes.push(l), onDone() {} });
  for (const k of LOOK_KEYS) {
    const want = otherId(k, current[k]);
    const before = changes.length;
    optionFor(doc, k, want).click();
    assert.equal(changes.length, before + 1, `${k}: one call`);
    const got = changes.at(-1);
    assert.deepEqual(got, { ...current, [k]: want });
    assert.deepEqual(Object.keys(got).sort(), Object.keys(DEFAULT_LOOK).sort());
    assert.deepEqual(got, normaliseLook(got));
    assert.deepEqual(selectedIn(groupFor(doc, k)), [want]);
    optionFor(doc, k, want).click();
    assert.equal(changes.length, before + 1, 'picking the selected option again is not a change');
    current = got;
  }
  assert.equal(new Set(changes).size, changes.length, 'a new object every time');
  changes[0].body = 'tampered';
  assert.notEqual(shownLook(doc).body, 'tampered', 'the caller cannot reach the internal look');

  // arrow keys move within a group and wrap; Home and End jump
  const k = 'hair';
  const ids = LOOKS[k].map((o) => o.id);
  const start = ids.indexOf(current[k]);
  let ev = optionFor(doc, k, ids[start]).fire('keydown', key('ArrowRight'));
  assert.equal(ev.prevented, true);
  const next = ids[(start + 1) % ids.length];
  assert.deepEqual(selectedIn(groupFor(doc, k)), [next]);
  assert.equal(doc.focused, optionFor(doc, k, next));
  assert.deepEqual(changes.at(-1), { ...current, [k]: next });
  optionFor(doc, k, next).fire('keydown', key('ArrowLeft'));
  assert.deepEqual(selectedIn(groupFor(doc, k)), [ids[start]]);
  optionFor(doc, k, ids[start]).fire('keydown', key('End'));
  assert.deepEqual(selectedIn(groupFor(doc, k)), [ids.at(-1)]);
  optionFor(doc, k, ids.at(-1)).fire('keydown', key('ArrowDown'));
  assert.deepEqual(selectedIn(groupFor(doc, k)), [ids[0]], 'wraps forward');
  optionFor(doc, k, ids[0]).fire('keydown', key('ArrowUp'));
  assert.deepEqual(selectedIn(groupFor(doc, k)), [ids.at(-1)], 'wraps back');
  optionFor(doc, k, ids.at(-1)).fire('keydown', key('Home'));
  assert.deepEqual(selectedIn(groupFor(doc, k)), [ids[0]]);
  const n = changes.length;
  ev = optionFor(doc, k, ids[0]).fire('keydown', key('x'));
  assert.equal(changes.length, n);
  assert.notEqual(ev.prevented, true, 'other keys are left alone');
  ui.dispose();
});

await test('customise: an invalid or missing initial look is normalised', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  ui.showCustomize({ look: { body: 'robot', skin: 42, hair: LOOKS.hair[0].id, extra: 'x' }, onChange: (l) => changes.push(l), onDone() {} });
  assert.deepEqual(shownLook(doc), { ...DEFAULT_LOOK, hair: LOOKS.hair[0].id });
  const want = otherId('skin', DEFAULT_LOOK.skin);
  optionFor(doc, 'skin', want).click();
  assert.deepEqual(changes, [{ ...DEFAULT_LOOK, hair: LOOKS.hair[0].id, skin: want }], 'no stray keys leak through');
  ui.showCustomize({ onChange() {}, onDone() {} });
  assert.deepEqual(shownLook(doc), DEFAULT_LOOK);
  ui.showCustomize();
  assert.deepEqual(shownLook(doc), DEFAULT_LOOK);
  optionFor(doc, 'body', otherId('body', DEFAULT_LOOK.body)).click(); // no callbacks given: must not throw
  ui.dispose();
});

await test('customise: the Realistic style dims the rows that only shape the built-in body, and Randomise picks Custom', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  ui.showCustomize({ look: { ...DEFAULT_LOOK, style: 'realistic' }, onChange: (l) => changes.push(l), onDone() {} });
  const idle = () => LOOK_KEYS.filter((k) => groupFor(doc, k).getAttribute('data-idle') === 'true');
  assert.deepEqual(idle(), LOOK_KEYS.filter((k) => k !== 'style'), 'every row but Style is dimmed');
  optionFor(doc, 'hairColor', otherId('hairColor', DEFAULT_LOOK.hairColor)).click();
  assert.equal(changes.length, 1, 'a dimmed row still works: the choice is kept for the Custom style');
  assert.equal(changes.at(-1).style, 'realistic');
  optionFor(doc, 'style', 'custom').click();
  assert.equal(changes.at(-1).style, 'custom');
  assert.deepEqual(idle(), [], 'nothing is dimmed for the Custom style');
  optionFor(doc, 'style', 'realistic').click();
  assert.equal(idle().length, LOOK_KEYS.length - 1);
  footButton(doc, 'Randomise').click();
  assert.equal(changes.at(-1).style, 'custom', 'a random look is a look for the built-in body');
  assert.deepEqual(idle(), []);
  ui.dispose();
});

await test('customise: Randomise always yields ids from LOOKS and calls onChange', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  ui.showCustomize({ look: DEFAULT_LOOK, onChange: (l) => changes.push(l), onDone() {} });
  const btn = footButton(doc, 'Randomise');
  const seen = new Set();
  let prev = { ...DEFAULT_LOOK };
  for (let i = 0; i < 300; i++) {
    btn.click();
    assert.equal(changes.length, i + 1, 'one call per press');
    const l = changes.at(-1);
    assert.deepEqual(Object.keys(l).sort(), Object.keys(DEFAULT_LOOK).sort());
    for (const k of LOOK_KEYS) assert.ok(LOOKS[k].some((o) => o.id === l[k]), `${k}: ${l[k]} exists`);
    assert.notDeepEqual(l, prev, 'a press always changes something');
    assert.deepEqual(shownLook(doc), l, 'the panel shows what was reported');
    seen.add(JSON.stringify(l));
    prev = l;
  }
  assert.ok(seen.size > 100, `it really is random (${seen.size} distinct looks)`);
  const real = Math.random;
  try {
    for (const r of [0, 0.999999999, 1]) { Math.random = () => r; btn.click(); for (const k of LOOK_KEYS) assert.ok(LOOKS[k].some((o) => o.id === changes.at(-1)[k])); }
  } finally { Math.random = real; }
  ui.dispose();
});

await test('customise: Done and Escape each call onDone once with the current look', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const done = [];
  ui.showCustomize({ look: DEFAULT_LOOK, onChange() {}, onDone: (l) => done.push(l) });
  const want = otherId('outfit', DEFAULT_LOOK.outfit);
  optionFor(doc, 'outfit', want).click();
  const btn = footButton(doc, 'Done');
  btn.click();
  btn.click();
  assert.deepEqual(done, [{ ...DEFAULT_LOOK, outfit: want }], 'a double click finishes once');

  ui.showCustomize({ look: done[0], onChange() {}, onDone: (l) => done.push(l) });
  assert.deepEqual(shownLook(doc), done[0]);
  const want2 = otherId('body', done[0].body);
  optionFor(doc, 'body', want2).click();
  const esc = key('Escape');
  doc.defaultView.dispatch('keydown', esc);
  doc.defaultView.dispatch('keydown', key('Escape', { repeat: true }));
  doc.defaultView.dispatch('keyup', key('Escape'));
  assert.equal(done.length, 2);
  assert.equal(esc.prevented, true);
  assert.deepEqual(done[1], { ...done[0], body: want2 });
  assert.notEqual(done[0], done[1]);

  ui.showHUD();
  doc.defaultView.dispatch('keydown', key('Escape'));
  btn.click();
  assert.equal(done.length, 2, 'Escape and Done do nothing once the screen is gone');
  ui.dispose();
});

await test('customise: Enter and Space never start a run, and a held key does not carry between screens', () => {
  const doc = makeDoc();
  const win = doc.defaultView;
  const ui = createUI(doc.root);
  let starts = 0, opens = 0;
  const done = [];
  const title = () => ui.showTitle({ best: 0, onStart: () => starts++, onCustomize: () => { opens++; ui.showCustomize({ look: DEFAULT_LOOK, onChange() {}, onDone: (l) => { done.push(l); title(); } }); } });
  title();
  const startBtn = doc.root.find('tb-title').find('tb-btn-primary');
  const customBtn = doc.root.find('tb-title').find('tb-btn-secondary');
  const doneBtn = footButton(doc, 'Done');

  customBtn.click();
  assert.equal(opens, 1);
  for (const k of ['Enter', ' ']) {
    const ev = key(k);
    win.dispatch('keydown', ev);
    win.dispatch('keyup', key(k));
    assert.notEqual(ev.prevented, true, 'the key is left for the focused control');
  }
  startBtn.click();
  assert.equal(starts, 0, 'nothing on the hidden title reacts');
  assert.equal(done.length, 0);

  // Enter held down on Done: the screen changes, and the auto-repeat clicks that the browser
  // then sends to the newly focused Start button (detail 0) must not start a run.
  win.dispatch('keydown', key('Enter', { target: doneBtn }));
  doneBtn.click({ detail: 0 });
  assert.equal(done.length, 1);
  assert.equal(doc.root.find('tb-title').visible, true, 'onDone brought the title back');
  assert.equal(doc.focused, startBtn);
  for (let i = 0; i < 5; i++) {
    win.dispatch('keydown', key('Enter', { repeat: true, target: startBtn }));
    startBtn.click({ detail: 0 });
  }
  assert.equal(starts, 0, 'the held key does not carry over');
  win.dispatch('keyup', key('Enter'));
  win.dispatch('keydown', key('Enter', { target: startBtn }));
  assert.equal(starts, 1, 'a fresh press works');
  win.dispatch('keyup', key('Enter'));

  // same the other way: Enter held on Customise must not press Done on the customise screen
  title();
  win.dispatch('keydown', key('Enter', { target: customBtn }));
  assert.equal(starts, 1);
  customBtn.click({ detail: 0 });
  assert.equal(opens, 2);
  doneBtn.click({ detail: 0 });
  assert.equal(done.length, 1);
  win.dispatch('blur', {});
  doneBtn.click({ detail: 0 });
  assert.equal(done.length, 2, 'losing focus forgets held keys');
  doneBtn.click({ detail: 1 });
  ui.dispose();
});

await test('customise: after onDone the title works again; dispose leaves nothing behind', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  let starts = 0;
  const done = [];
  ui.showTitle({ best: 500, onStart: () => starts++, onCustomize() {} });
  ui.showCustomize({ look: DEFAULT_LOOK, onChange() {}, onDone: (l) => { done.push(l); ui.showTitle({ best: 500, onStart: () => starts++, onCustomize() {} }); } });
  footButton(doc, 'Done').click();
  assert.equal(done.length, 1);
  assert.equal(doc.root.find('tb-custom').visible, false);
  assert.equal(doc.root.find('tb-title').visible, true);
  assert.equal(doc.root.find('tb-best-num').textContent, '500');
  doc.defaultView.dispatch('keydown', key('Enter'));
  assert.equal(starts, 1);
  optionFor(doc, 'body', otherId('body', DEFAULT_LOOK.body)).click();
  assert.deepEqual(shownLook(doc), DEFAULT_LOOK, 'hidden options are inert');

  const buttons = [...doc.root.findAll('tb-copt'), ...doc.root.findAll('tb-btn')];
  ui.dispose();
  assert.equal(doc.root.children.length, 0);
  assert.equal(doc.defaultView.count(), 0);
  assert.ok(buttons.length > 20);
  for (const b of buttons) for (const set of b.listeners.values()) assert.equal(set.size, 0, 'no element listeners left');
  ui.showCustomize({ look: DEFAULT_LOOK }); // safe after dispose
  assert.equal(doc.root.children.length, 0);
});

// ================= version 3: difficulty, settings, gun HUD, score breakdown =================
const { DIFFICULTIES, DEFAULT_DIFFICULTY, SETTINGS, normaliseSettings, WEAPON } = await import('../src/config.js');
const { aimAssistWord, difficultyFacts, formatSetting, formatMult, crosshairGap } = await import('../src/ui.js');

const allNodes = (n, out = []) => { out.push(n); for (const c of n.children) allNodes(c, out); return out; };
const listenerCount = (doc) => allNodes(doc.root).reduce((sum, n) => { for (const set of n.listeners.values()) sum += set.size; return sum; }, 0);
const diffOptions = (doc) => doc.root.find('tb-diff-list').findAll('tb-dopt');
const diffOption = (doc, id) => diffOptions(doc).find((o) => o.getAttribute('data-id') === id);
const checkedDiff = (doc) => diffOptions(doc).filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.getAttribute('data-id'));
const DIFF_IDS = DIFFICULTIES.map((d) => d.id);

await test('helpers: aim assist words, difficulty facts, setting formats, crosshair gap', () => {
  assert.deepEqual([1, 0.45, 0.15, 0].map(aimAssistWord), ['Strong', 'Light', 'Minimal', 'None']);
  assert.equal(formatMult(1.5), '\u00d71.5');
  assert.equal(formatMult(4), '\u00d74');
  const facts = difficultyFacts({ runSeconds: 330, sentries: 5, infiniteAmmo: true, aimAssist: 1, scoreMult: 1 });
  assert.deepEqual(facts, ['5:30 clock', '5 sentries', 'unlimited ammo', 'aim assist: Strong', 'score \u00d71']);
  assert.ok(difficultyFacts({ runSeconds: 200, sentries: 14, infiniteAmmo: false, aimAssist: 0, scoreMult: 4 }).includes('find ammo'));
  assert.equal(formatSetting('sensitivity', 1), '1.00x');
  assert.equal(formatSetting('fov', 62), '62\u00b0');
  assert.equal(formatSetting('volume', 0.8), '80%');
  assert.ok(crosshairGap(0.03, false, 600) > crosshairGap(0.01, false, 600));
  assert.ok(crosshairGap(0.03, true, 600) < crosshairGap(0.03, false, 600));
  assert.ok(crosshairGap(50, false, 600) <= 44 && crosshairGap(0, true, 600) >= 2);
});

await test('title: the difficulty picker is built from DIFFICULTIES and marks the chosen one', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const picked = [];
  const chosen = DIFF_IDS.at(-2);
  ui.showTitle({ best: 0, difficulty: chosen, onStart() {}, onDifficulty: (id) => picked.push(id) });
  assert.equal(doc.root.find('tb-diff-list').getAttribute('role'), 'radiogroup');
  const opts = diffOptions(doc);
  assert.equal(opts.length, DIFFICULTIES.length);
  assert.equal(opts.length, 4);
  DIFFICULTIES.forEach((d, i) => {
    assert.equal(opts[i].getAttribute('data-id'), d.id);
    assert.equal(opts[i].getAttribute('role'), 'radio');
    assert.equal(opts[i].tagName, 'BUTTON');
    assert.equal(opts[i].find('tb-dname').textContent, d.label);
    assert.equal(opts[i].find('tb-dblurb').textContent, d.blurb);
    const facts = opts[i].find('tb-dfacts').textContent;
    assert.ok(facts.includes(formatClock(d.runSeconds)), `${d.id}: clock`);
    assert.ok(facts.includes(`${d.sentries} sentries`), `${d.id}: sentries`);
    assert.ok(facts.includes(d.infiniteAmmo ? 'unlimited ammo' : 'find ammo'), `${d.id}: ammo`);
    assert.ok(facts.includes(aimAssistWord(d.aimAssist)), `${d.id}: aim assist`);
    assert.ok(facts.includes(formatMult(d.scoreMult)), `${d.id}: multiplier`);
  });
  assert.deepEqual(checkedDiff(doc), [chosen], 'the given difficulty is selected, and only that');
  assert.deepEqual(opts.filter((o) => o.getAttribute('tabindex') === '0').map((o) => o.getAttribute('data-id')), [chosen], 'one tab stop');
  assert.equal(picked.length, 0, 'showing is not choosing');

  const other = DIFF_IDS[0];
  diffOption(doc, other).click();
  assert.deepEqual(picked, [other]);
  assert.deepEqual(checkedDiff(doc), [other], 'the choice shows even before the coordinator re-shows the title');
  diffOption(doc, other).click();
  assert.deepEqual(picked, [other], 'choosing the selected one again is not a change');

  ui.showTitle({ best: 0, onStart() {} });
  assert.deepEqual(checkedDiff(doc), [DEFAULT_DIFFICULTY], 'no difficulty given: the default');
  diffOption(doc, other).click(); // no onDifficulty: must not throw
  ui.showTitle({ best: 0, difficulty: 'nope', onStart() {} });
  assert.deepEqual(checkedDiff(doc), [DEFAULT_DIFFICULTY], 'an unknown id falls back');

  ui.showHUD();
  diffOption(doc, DIFF_IDS[1]).click();
  assert.deepEqual(checkedDiff(doc), [DEFAULT_DIFFICULTY], 'a hidden picker is inert');
  ui.dispose();
});

await test('title: re-showing from onDifficulty keeps focus in the picker, is cheap and leaks nothing', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const best = Object.fromEntries(DIFF_IDS.map((id, i) => [id, i % 2 ? 0 : 500 + i * 350]));
  let cur = DIFF_IDS[1];
  let starts = 0;
  const calls = [];
  const show = () => ui.showTitle({
    best: best[cur], difficulty: cur, onStart: () => starts++, onCustomize() {}, onSettings() {},
    onDifficulty: (id) => { calls.push(id); cur = id; show(); }
  });
  show();
  const startBtn = doc.root.find('tb-title').find('tb-btn-primary');
  assert.equal(doc.focused, startBtn);
  const nodes = allNodes(doc.root).length;
  const elementListeners = listenerCount(doc);
  const windowListeners = doc.defaultView.count();
  const bestShown = () => (doc.root.find('tb-best').visible ? doc.root.find('tb-best-num').textContent : null);
  const expectBest = (id) => (best[id] > 0 ? formatValue(best[id]) : null);

  let at = 1;
  const press = (k) => {
    const ev = diffOption(doc, DIFF_IDS[at]).fire('keydown', key(k));
    return ev;
  };
  const moves = [['ArrowRight', 2], ['ArrowDown', 3], ['ArrowRight', 0], ['ArrowLeft', 3], ['ArrowUp', 2], ['Home', 0], ['End', 3]];
  for (const [k, to] of moves) {
    const before = calls.length;
    const ev = press(k);
    at = to;
    assert.equal(ev.prevented, true, k);
    assert.equal(calls.length, before + 1, `${k}: onDifficulty once`);
    assert.equal(calls.at(-1), DIFF_IDS[to], `${k}: the right id`);
    assert.deepEqual(checkedDiff(doc), [DIFF_IDS[to]]);
    assert.equal(doc.focused, diffOption(doc, DIFF_IDS[to]), `${k}: focus follows the selection, not the Start button`);
    assert.equal(bestShown(), expectBest(DIFF_IDS[to]), `${k}: the best is the chosen difficulty's`);
    assert.ok(doc.root.find('tb-goal').textContent.includes(formatClock(DIFFICULTIES[to].runSeconds)), `${k}: the goal reads from the chosen clock`);
    assert.ok(doc.root.find('tb-best').textContent.includes(DIFFICULTIES[to].label) || !doc.root.find('tb-best').visible);
  }
  const n = calls.length;
  const ev = diffOption(doc, DIFF_IDS[at]).fire('keydown', key('x'));
  assert.notEqual(ev.prevented, true);
  assert.equal(calls.length, n, 'other keys are left alone');

  diffOption(doc, DIFF_IDS[1]).click();
  assert.equal(calls.at(-1), DIFF_IDS[1]);
  assert.equal(doc.focused, diffOption(doc, DIFF_IDS[1]));

  for (let i = 0; i < 40; i++) { cur = DIFF_IDS[i % DIFF_IDS.length]; show(); }
  assert.equal(allNodes(doc.root).length, nodes, 'no elements added');
  assert.equal(listenerCount(doc), elementListeners, 'no element listeners added');
  assert.equal(doc.defaultView.count(), windowListeners, 'no window listeners added');
  assert.equal(doc.focused, startBtn, 'an ordinary show focuses Start');
  const before = writes;
  show();
  assert.equal(writes - before, 0, 'showing the same title again writes nothing');

  // Enter while a difficulty has focus starts the run with it
  doc.defaultView.dispatch('keydown', key('Enter', { target: diffOption(doc, cur) }));
  assert.equal(starts, 1);
  ui.dispose();
  assert.equal(listenerCount(doc), 0);
});

await test('title: Customise and Settings appear only with their callbacks', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const title = doc.root.find('tb-title');
  const custom = title.find('tb-btn-secondary');
  const settingsBtn = title.find('tb-btn-settings');
  assert.equal(custom.textContent, 'Customise');
  assert.equal(settingsBtn.textContent, 'Settings');
  let starts = 0, customs = 0, opens = 0;
  ui.showTitle({ onStart: () => starts++ });
  assert.deepEqual([custom.visible, settingsBtn.visible], [false, false]);
  settingsBtn.click();
  ui.showTitle({ onStart: () => starts++, onSettings: () => opens++ });
  assert.deepEqual([custom.visible, settingsBtn.visible], [false, true]);
  ui.showTitle({ onStart: () => starts++, onCustomize: () => customs++ });
  assert.deepEqual([custom.visible, settingsBtn.visible], [true, false]);
  ui.showTitle({ onStart: () => starts++, onCustomize: () => customs++, onSettings: () => opens++ });
  assert.deepEqual([custom.visible, settingsBtn.visible], [true, true]);
  assert.equal(doc.focused, title.find('tb-btn-primary'), 'Start stays the primary, focused action');
  doc.defaultView.dispatch('keydown', key('Enter', { target: settingsBtn }));
  doc.defaultView.dispatch('keyup', key('Enter'));
  assert.equal(starts, 0, 'Enter on Settings belongs to that button');
  settingsBtn.click();
  settingsBtn.click();
  assert.deepEqual([starts, customs, opens], [0, 0, 1], 'a double click opens settings once');
  ui.dispose();
});

await test('title: teaches firing, aiming, reloading, stashing and the chosen clock', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  for (const d of DIFFICULTIES) {
    ui.showTitle({ difficulty: d.id, onStart() {} });
    assert.ok(doc.root.find('tb-goal').textContent.includes(`${formatClock(d.runSeconds)} clock`), `${d.id}: goal names its clock`);
  }
  const keys = doc.root.find('tb-for-keys');
  const caps = keys.findAll('tb-key').map((k) => k.textContent);
  const labels = keys.findAll('tb-key-label').map((k) => k.textContent);
  const rows = Object.fromEntries(caps.map((c, i) => [c, labels[i]]));
  assert.match(rows['Left mouse'], /fire/i);
  assert.match(rows['Right mouse'], /aim/i);
  assert.match(rows.R, /reload/i);
  assert.equal(caps.length, labels.length, 'one label per key');
  const touch = doc.root.find('tb-for-touch').findAll('tb-pad').map((p) => p.textContent);
  for (const b of ['Fire', 'Aim', 'Reload']) assert.ok(touch.includes(b), `touch: ${b}`);
  const rules = doc.root.find('tb-rules').textContent;
  assert.match(rules, /stash/i);
  assert.match(rules, /several trips/i);
  assert.match(rules, /gunfire draws/i);
  assert.equal(doc.root.findAll('tb-rule').length, 3, 'still three rules');
  ui.dispose();
});

// ---------- settings ----------
const SET_KEYS = Object.keys(SETTINGS);
const kindOf = (spec) => (spec.options ? 'options' : typeof spec.default === 'boolean' ? 'switch' : 'slider');
const setRow = (doc, k) => doc.root.findAll('tb-set').find((r) => r.getAttribute('data-key') === k);
const segChecked = (row) => row.findAll('tb-seg-opt').filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.getAttribute('data-id'));
const shownSettings = (doc) => Object.fromEntries(SET_KEYS.map((k) => {
  const row = setRow(doc, k);
  const kind = kindOf(SETTINGS[k]);
  if (kind === 'slider') return [k, Number(row.find('tb-range').value)];
  if (kind === 'switch') return [k, row.find('tb-switch').getAttribute('aria-checked') === 'true'];
  return [k, segChecked(row)[0]];
}));
const settingsFoot = (doc, label) => doc.root.find('tb-settings-foot').findAll('tb-btn').find((b) => b.textContent === label);
const CUSTOM_SETTINGS = normaliseSettings({ sensitivity: 1.5, invertY: true, aimToggle: false, fov: 80, volume: 0.35, quality: 'low', shake: false, cones: true });

await test('settings: one control of the right kind per key of SETTINGS, showing the given values', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  assert.equal(typeof ui.showSettings, 'function');
  const screen = doc.root.find('tb-settings');
  assert.equal(screen.visible, false);
  const changes = [];
  ui.showTitle({ onStart() {}, onSettings() {} });
  ui.showSettings({ settings: CUSTOM_SETTINGS, onChange: (s) => changes.push(s), onDone() {} });
  assert.equal(screen.visible, true);
  assert.equal(doc.root.find('tb-title').visible, false, 'it replaces the title');
  assert.equal(doc.root.find('tb-hud').visible, false);
  const rows = doc.root.findAll('tb-set');
  assert.deepEqual(rows.map((r) => r.getAttribute('data-key')), SET_KEYS);
  const kinds = new Set();
  for (const k of SET_KEYS) {
    const spec = SETTINGS[k];
    const row = setRow(doc, k);
    const kind = kindOf(spec);
    kinds.add(kind);
    assert.equal(row.getAttribute('data-kind'), kind, k);
    assert.equal(row.find('tb-set-label').textContent, spec.label, `${k}: label from config`);
    assert.equal(row.findAll('tb-range').length, kind === 'slider' ? 1 : 0);
    assert.equal(row.findAll('tb-switch').length, kind === 'switch' ? 1 : 0);
    assert.equal(row.findAll('tb-seg-opt').length, kind === 'options' ? spec.options.length : 0);
    if (kind === 'slider') {
      const input = row.find('tb-range');
      assert.equal(input.tagName, 'INPUT');
      assert.deepEqual([input.getAttribute('type'), input.getAttribute('min'), input.getAttribute('max'), input.getAttribute('step')],
        ['range', String(spec.min), String(spec.max), String(spec.step)]);
      assert.equal(row.find('tb-set-val').textContent, formatSetting(k, CUSTOM_SETTINGS[k]), `${k}: live value`);
    } else if (kind === 'switch') {
      assert.equal(row.find('tb-switch').getAttribute('role'), 'switch');
      assert.equal(row.find('tb-switch-state').textContent, CUSTOM_SETTINGS[k] ? 'On' : 'Off', 'the state is written out, not colour alone');
    } else {
      assert.equal(row.find('tb-seg').getAttribute('role'), 'radiogroup');
      assert.deepEqual(row.findAll('tb-seg-opt').map((o) => o.textContent), spec.options.map((o) => o.label));
      assert.deepEqual(segChecked(row), [CUSTOM_SETTINGS[k]]);
    }
  }
  assert.deepEqual([...kinds].sort(), ['options', 'slider', 'switch'], 'the config exercises all three kinds');
  assert.equal(setRow(doc, 'sensitivity').find('tb-set-val').textContent, '1.50x');
  assert.equal(setRow(doc, 'fov').find('tb-set-val').textContent, '80\u00b0');
  assert.equal(setRow(doc, 'volume').find('tb-set-val').textContent, '35%');
  assert.deepEqual(shownSettings(doc), CUSTOM_SETTINGS);
  assert.ok(settingsFoot(doc, 'Reset to defaults') && settingsFoot(doc, 'Done'));
  assert.equal(doc.focused, setRow(doc, SET_KEYS[0]).find('tb-range'), 'focus lands on the first control');
  assert.equal(changes.length, 0, 'showing the screen is not a change');

  ui.showSettings({ settings: { sensitivity: 50, quality: 'ultra', invertY: 'yes', extra: 1 }, onChange() {}, onDone() {} });
  assert.deepEqual(shownSettings(doc), normaliseSettings({ sensitivity: 50, quality: 'ultra', invertY: 'yes' }), 'invalid input is normalised');
  ui.showSettings();
  assert.deepEqual(shownSettings(doc), normaliseSettings(null));
  setRow(doc, 'invertY').find('tb-switch').click(); // no callbacks: must not throw
  ui.dispose();
});

await test('settings: every change calls onChange with a full normalised object that differs only in that key', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  let current = { ...CUSTOM_SETTINGS };
  ui.showSettings({ settings: current, onChange: (s) => changes.push(s), onDone() {} });
  const expectChange = (k, value, what) => {
    const got = changes.at(-1);
    assert.deepEqual(got, { ...current, [k]: value }, what);
    assert.deepEqual(got, normaliseSettings(got));
    assert.deepEqual(shownSettings(doc), got, 'the panel shows what was reported');
    current = got;
  };
  for (const k of SET_KEYS) {
    const spec = SETTINGS[k];
    const row = setRow(doc, k);
    const kind = kindOf(spec);
    const before = changes.length;
    if (kind === 'slider') {
      const input = row.find('tb-range');
      const want = current[k] === spec.min ? spec.max : spec.min;
      input.value = String(want);
      input.fire('input'); // live while dragging
      assert.equal(changes.length, before + 1, `${k}: one call`);
      expectChange(k, want, k);
      assert.equal(row.find('tb-set-val').textContent, formatSetting(k, want), 'the value beside the slider follows');
      input.fire('change');
      assert.equal(changes.length, before + 1, 'the change event after a drag is not a second change');
      input.value = String(spec.max + 1000);
      input.fire('input');
      expectChange(k, spec.max, 'clamped through normaliseSettings');
      assert.equal(Number(input.value), spec.max, 'the slider snaps back into range');
      input.value = 'abc';
      input.fire('input');
      assert.equal(changes.length, before + 2, 'nonsense is ignored');
      input.value = String(spec.min + spec.step * 3 + 1e-12);
      input.fire('input');
      assert.equal(changes.at(-1)[k], Number((spec.min + spec.step * 3).toFixed(6)), 'float noise is rounded to the step');
      current = changes.at(-1);
    } else if (kind === 'switch') {
      const sw = row.find('tb-switch');
      sw.click();
      assert.equal(changes.length, before + 1, `${k}: one call`);
      expectChange(k, !CUSTOM_SETTINGS[k], k);
      assert.equal(sw.getAttribute('aria-checked'), String(current[k]));
      sw.click();
      expectChange(k, CUSTOM_SETTINGS[k], 'and back');
    } else {
      const opts = row.findAll('tb-seg-opt');
      const ids = spec.options.map((o) => o.id);
      const want = ids.find((id) => id !== current[k]);
      opts[ids.indexOf(want)].click();
      assert.equal(changes.length, before + 1, `${k}: one call`);
      expectChange(k, want, k);
      opts[ids.indexOf(want)].click();
      assert.equal(changes.length, before + 1, 'picking the selected option again is not a change');
      const i = ids.indexOf(want);
      const ev = opts[i].fire('keydown', key('ArrowRight'));
      const next = ids[(i + 1) % ids.length];
      assert.equal(ev.prevented, true);
      expectChange(k, next, 'arrow keys move and select');
      assert.equal(doc.focused, opts[ids.indexOf(next)]);
      opts[ids.indexOf(next)].fire('keydown', key('ArrowLeft'));
      expectChange(k, want, 'and back');
      assert.deepEqual(opts.filter((o) => o.getAttribute('tabindex') === '0').map((o) => o.getAttribute('data-id')), [want], 'one tab stop');
    }
  }
  assert.equal(new Set(changes).size, changes.length, 'a new object every time');
  changes.at(-1).quality = 'tampered';
  assert.notEqual(shownSettings(doc).quality, 'tampered', 'the caller cannot reach the internal settings');
  ui.dispose();
});

await test('settings: Reset restores every default; Done and Escape call onDone once; works over title and pause', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const changes = [];
  const done = [];
  ui.showSettings({ settings: CUSTOM_SETTINGS, onChange: (s) => changes.push(s), onDone: (s) => done.push(s) });
  settingsFoot(doc, 'Reset to defaults').click();
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], normaliseSettings(null));
  for (const k of SET_KEYS) assert.equal(changes[0][k], SETTINGS[k].default, `${k} is back to its default`);
  assert.deepEqual(shownSettings(doc), normaliseSettings(null));
  assert.equal(setRow(doc, 'sensitivity').find('tb-set-val').textContent, formatSetting('sensitivity', SETTINGS.sensitivity.default));

  const doneBtn = settingsFoot(doc, 'Done');
  doneBtn.click();
  doneBtn.click();
  assert.equal(done.length, 1, 'a double click finishes once');
  assert.deepEqual(done[0], normaliseSettings(null));

  ui.showSettings({ settings: CUSTOM_SETTINGS, onChange: (s) => changes.push(s), onDone: (s) => done.push(s) });
  for (const k of ['Enter', ' ']) {
    const ev = key(k);
    doc.defaultView.dispatch('keydown', ev);
    doc.defaultView.dispatch('keyup', key(k));
    assert.notEqual(ev.prevented, true, 'Enter and Space are left for the focused control');
  }
  const esc = key('Escape');
  doc.defaultView.dispatch('keydown', esc);
  doc.defaultView.dispatch('keydown', key('Escape', { repeat: true }));
  doc.defaultView.dispatch('keyup', key('Escape'));
  assert.equal(done.length, 2, 'Escape finishes once');
  assert.equal(esc.prevented, true);
  assert.deepEqual(done[1], CUSTOM_SETTINGS);

  ui.showHUD();
  doc.defaultView.dispatch('keydown', key('Escape'));
  doneBtn.click();
  settingsFoot(doc, 'Reset to defaults').click();
  setRow(doc, 'invertY').find('tb-switch').click();
  assert.deepEqual([done.length, changes.length], [2, 1], 'a hidden settings screen is inert');

  // from pause: settings replaces the pause panel and the HUD, and onDone brings pause back
  const pause = doc.root.find('tb-pause');
  const screen = doc.root.find('tb-settings');
  let backs = 0;
  const showPause = () => ui.showPause({ onResume() {}, onRestart() {}, onQuit() {}, onSettings: () => ui.showSettings({ settings: CUSTOM_SETTINGS, onChange() {}, onDone: () => { backs++; showPause(); } }) });
  showPause();
  pause.findAll('tb-btn').find((b) => b.textContent === 'Settings').click();
  assert.deepEqual([screen.visible, pause.visible, doc.root.find('tb-hud').visible], [true, false, false]);
  settingsFoot(doc, 'Done').click();
  assert.equal(backs, 1);
  assert.deepEqual([screen.visible, pause.visible, doc.root.find('tb-hud').visible], [false, true, true]);

  // from the title likewise
  let titles = 0;
  const showTitle = () => { titles++; ui.showTitle({ onStart() {}, onSettings: () => ui.showSettings({ settings: CUSTOM_SETTINGS, onDone: showTitle }) }); };
  showTitle();
  doc.root.find('tb-title').find('tb-btn-settings').click();
  assert.equal(screen.visible, true);
  doc.defaultView.dispatch('keydown', key('Escape'));
  doc.defaultView.dispatch('keyup', key('Escape'));
  assert.deepEqual([titles, screen.visible, doc.root.find('tb-title').visible], [2, false, true]);
  ui.dispose();
  assert.equal(doc.defaultView.count(), 0);
  assert.equal(listenerCount(doc), 0);
});

await test('pause: only buttons with a callback are shown, and each calls its callback once', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const pause = doc.root.find('tb-pause');
  const buttons = pause.findAll('tb-btn');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Resume', 'Restart', 'Settings', 'Quit to title']);
  const shown = () => buttons.filter((b) => b.visible).map((b) => b.textContent);
  const calls = [];
  const all = { onResume: () => calls.push('resume'), onRestart: () => calls.push('restart'), onSettings: () => calls.push('settings'), onQuit: () => calls.push('quit') };
  ui.showPause(all);
  assert.deepEqual(shown(), ['Resume', 'Restart', 'Settings', 'Quit to title']);
  assert.equal(doc.focused, buttons[0]);
  ui.showPause({ onResume: all.onResume, onRestart: all.onRestart });
  assert.deepEqual(shown(), ['Resume', 'Restart']);
  buttons[2].click();
  buttons[3].click();
  assert.deepEqual(calls, [], 'hidden buttons do nothing');
  ui.showPause({ onSettings: all.onSettings, onQuit: all.onQuit });
  assert.deepEqual(shown(), ['Settings', 'Quit to title']);
  assert.equal(doc.focused, buttons[2], 'focus goes to the first button that is there');
  buttons[0].click();
  assert.deepEqual(calls, []);
  ui.showPause({});
  assert.deepEqual(shown(), []);
  buttons.forEach((b, i) => {
    ui.showPause(all);
    b.click();
    b.click();
    assert.equal(calls.length, i + 1, `${b.textContent}: once`);
  });
  assert.deepEqual(calls, ['resume', 'restart', 'settings', 'quit']);
  ui.dispose();
});

// ---------- gun HUD ----------
const gunView = (over = {}) => baseView({
  mag: 7, reserve: 24, reloading: 0, spread: WEAPON.SPREAD_HIP, aiming: false, onTarget: false,
  sentries: 6, kills: 2, stashed: 1200, difficultyLabel: 'Normal', markers: [], ...over
});
const px = (s) => { assert.match(s, /^\d+px$/); return parseInt(s, 10); };

await test('HUD: a view without any version 3 field does not throw and hides the new parts', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  ui.update(baseView());
  const hud = doc.root.find('tb-hud');
  for (const cls of ['tb-ammo', 'tb-cue', 'tb-foes', 'tb-badge', 'tb-strip', 'tb-stash']) assert.equal(hud.find(cls).visible, false, cls);
  assert.equal(hud.find('tb-value').visible, true);
  assert.ok(px(hud.find('tb-cross').style.props['--gap']) > 0, 'the crosshair still has a sensible gap');
  ui.update({ ...baseView(), mag: undefined, reserve: undefined, markers: null, stashed: null, spread: undefined });
  assert.equal(hud.find('tb-ammo').visible, false);
  ui.dispose();
});

await test('HUD: ammo shows mag and reserve, the infinity sign, the reload ring and the reload cue', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const hud = doc.root.find('tb-hud');
  const ammo = hud.find('tb-ammo');
  const cue = hud.find('tb-cue');
  ui.update(gunView());
  assert.equal(ammo.visible, true);
  assert.equal(ammo.find('tb-ammo-mag').textContent, '7');
  assert.equal(ammo.find('tb-ammo-reserve').textContent, '24');
  assert.equal(cue.visible, false);
  assert.equal(ammo.has('tb-low'), false);
  ui.update(gunView({ mag: 2 }));
  assert.equal(ammo.has('tb-low'), true, 'a nearly empty magazine is flagged');
  assert.equal(cue.visible, false);

  ui.update(gunView({ mag: 12, reserve: Infinity }));
  assert.equal(ammo.find('tb-ammo-reserve').textContent, '\u221e');
  assert.equal(ammo.find('tb-ammo-mag').textContent, '12');
  assert.equal(cue.visible, false);

  ui.update(gunView({ mag: 0, reserve: 24 }));
  assert.equal(cue.visible, true);
  assert.equal(cue.textContent, 'Press R to reload');
  assert.equal(cue.getAttribute('data-kind'), 'reload');
  assert.equal(ammo.has('tb-empty'), true);
  ui.update(gunView({ mag: 0, reserve: 24, touch: true }));
  assert.equal(cue.textContent, 'Tap RELOAD');
  ui.update(gunView({ mag: 0, reserve: 1 }));
  assert.equal(cue.textContent, 'Press R to reload');

  ui.update(gunView({ mag: 0, reserve: 24, reloading: 0.5 }));
  assert.equal(cue.visible, false, 'no cue while the reload is already running');
  assert.equal(ammo.has('tb-reloading'), true);
  assert.equal(ammo.find('tb-ammo-ring').style.props['--p'], '0.50');
  assert.equal(ammo.find('tb-ammo-label').textContent, 'RELOADING');
  ui.update(gunView({ mag: 12, reserve: 12, reloading: 0 }));
  assert.equal(ammo.has('tb-reloading'), false);
  assert.equal(ammo.find('tb-ammo-label').textContent, 'AMMO');
  assert.equal(cue.visible, false);

  ui.update(gunView({ mag: 0, reserve: 0 }));
  assert.equal(cue.visible, true);
  assert.equal(cue.textContent, 'No ammo');
  assert.equal(cue.getAttribute('data-kind'), 'empty');
  ui.update(gunView({ mag: 0, reserve: 0, touch: true }));
  assert.equal(cue.textContent, 'No ammo');
  ui.update(gunView({ mag: 3, reserve: 0 }));
  assert.equal(cue.visible, false, 'rounds in the magazine: no cue');
  ui.dispose();
});

await test('HUD: the crosshair gap follows spread, tightens when aiming, tints on target; hit markers show and clear', async () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const cross = doc.root.find('tb-cross');
  assert.equal(cross.findAll('tb-tick').length, 4);
  const gapFor = (over) => { ui.update(gunView(over)); return px(cross.style.props['--gap']); };
  const tight = gapFor({ spread: WEAPON.SPREAD_AIM });
  const hip = gapFor({ spread: WEAPON.SPREAD_HIP });
  const running = gapFor({ spread: WEAPON.SPREAD_HIP + WEAPON.SPREAD_MOVE });
  assert.ok(tight < hip && hip < running, `the gap grows with spread (${tight}, ${hip}, ${running})`);
  assert.ok(gapFor({ spread: 5 }) <= 44, 'clamped at the top');
  assert.ok(gapFor({ spread: 0 }) >= 2, 'and at the bottom');
  assert.equal(cross.has('tb-aiming'), false);
  const aimed = gapFor({ spread: WEAPON.SPREAD_HIP, aiming: true });
  assert.ok(aimed < hip, `aiming tightens it (${aimed} < ${hip})`);
  assert.equal(cross.has('tb-aiming'), true);
  assert.equal(cross.has('tb-on-target'), false);
  ui.update(gunView({ onTarget: true }));
  assert.equal(cross.has('tb-on-target'), true);
  ui.update(gunView());
  assert.equal(cross.has('tb-on-target'), false);

  assert.equal(typeof ui.hitmarker, 'function');
  const mark = cross.find('tb-hitmark');
  for (const kind of ['hit', 'weak', 'kill']) {
    ui.hitmarker(kind);
    assert.equal(mark.has('tb-go'), true, kind);
    assert.equal(mark.getAttribute('data-kind'), kind);
    await sleep(420);
    assert.equal(mark.has('tb-go'), false, `${kind} clears itself`);
  }
  ui.hitmarker('hit');
  ui.hitmarker('kill'); // a kill straight after a hit replaces it and still clears
  assert.equal(mark.getAttribute('data-kind'), 'kill');
  await sleep(200);
  assert.equal(mark.has('tb-go'), true, 'the earlier timer does not cut the kill marker short');
  await sleep(250);
  assert.equal(mark.has('tb-go'), false);
  ui.hitmarker('nonsense');
  ui.hitmarker('toString');
  ui.hitmarker();
  assert.equal(mark.has('tb-go'), false, 'unknown kinds are ignored');
  ui.dispose();
  ui.hitmarker('hit'); // safe after dispose
});

await test('HUD: sentries, kills, stashed beside carried, difficulty badge', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const hud = doc.root.find('tb-hud');
  ui.update(gunView());
  assert.equal(hud.find('tb-foes').visible, true);
  assert.equal(hud.find('tb-foes-alive').textContent, '6');
  assert.equal(hud.find('tb-foes-kills').textContent, '2');
  assert.match(hud.find('tb-foes').textContent, /SENTRIES/);
  assert.match(hud.find('tb-foes').textContent, /KILLS/);
  assert.equal(hud.find('tb-badge').visible, true);
  assert.equal(hud.find('tb-badge').textContent, 'Normal');
  assert.equal(hud.find('tb-value').textContent, '1,300');
  assert.equal(hud.find('tb-stash').visible, true);
  assert.equal(hud.find('tb-stash-value').textContent, '1,200');
  const loot = hud.find('tb-loot').textContent;
  assert.match(loot, /CARRIED/);
  assert.match(loot, /at risk/i);
  assert.match(loot, /STASHED/);
  assert.match(loot, /safe/i);
  ui.update(gunView({ stashed: { count: 4, value: 2500 }, sentries: 0, kills: 11, difficultyLabel: 'Nightmare' }));
  assert.equal(hud.find('tb-stash-value').textContent, '2,500', 'loot.stashed can be passed as it is');
  assert.deepEqual([hud.find('tb-foes-alive').textContent, hud.find('tb-foes-kills').textContent], ['0', '11']);
  assert.equal(hud.find('tb-badge').textContent, 'Nightmare');
  ui.dispose();
});

await test('HUD: the compass strip shows one reused element per marker, placed by bearing and faded by distance', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const strip = doc.root.find('tb-strip');
  const live = () => strip.findAll('tb-mark').filter((m) => m.visible);
  ui.update(gunView());
  assert.equal(strip.visible, false, 'hidden when there are no markers');
  assert.ok(doc.root.find('tb-compass').visible, 'the boat compass stays');

  const three = [
    { bearing: 0, distance: 10, kind: 'crate', tier: 2 },
    { bearing: 0.8, distance: 60, kind: 'ammo' },
    { bearing: -0.8, distance: 400, kind: 'med' }
  ];
  ui.update(gunView({ markers: three, bearing: 0.4 }));
  assert.equal(strip.visible, true);
  const first = live();
  assert.equal(first.length, 3);
  assert.deepEqual(first.map((m) => m.getAttribute('data-kind')), ['crate2', 'ammo', 'med']);
  const xs = first.map((m) => Number(m.style.props['--x']));
  assert.equal(xs[0], 50, 'dead ahead is the middle');
  assert.ok(xs[1] > 50 && xs[1] < 100 && xs[2] < 50 && xs[2] > 0, `right is right, left is left (${xs})`);
  assert.equal(xs[1] - 50, 50 - xs[2], 'symmetric');
  const os = first.map((m) => Number(m.style.props['--o']));
  assert.ok(os[0] > os[1] && os[1] > os[2] && os[2] > 0, `nearer is brighter and far ones never vanish (${os})`);
  const boat = strip.find('tb-strip-boat');
  assert.ok(Number(boat.style.props['--x']) > 50, 'the boat is on the strip at its bearing');

  // tiers, behind-the-player clamping, unknown kinds
  ui.update(gunView({ markers: [
    { bearing: Math.PI, distance: 20, kind: 'crate', tier: 3 },
    { bearing: -Math.PI + 0.1, distance: 20, kind: 'crate', tier: 1 },
    { bearing: 0.2 + Math.PI * 2, distance: 20, kind: 'mystery' }
  ] }));
  const second = live();
  assert.deepEqual(second, first, 'the same three elements are reused');
  assert.deepEqual(second.map((m) => m.getAttribute('data-kind')), ['crate3', 'crate1', 'other']);
  assert.deepEqual(second.map((m) => m.has('tb-edge')), [true, true, false], 'markers behind you pin to the ends');
  assert.deepEqual([second[0].style.props['--x'], second[1].style.props['--x']], ['100', '0']);
  assert.ok(Number(second[2].style.props['--x']) > 50 && Number(second[2].style.props['--x']) < 60, 'bearings wrap');

  const five = [...three, { bearing: 1.2, distance: 30, kind: 'crate', tier: 1 }, { bearing: -1.2, distance: 30, kind: 'ammo' }];
  ui.update(gunView({ markers: five }));
  const third = live();
  assert.equal(third.length, 5);
  assert.deepEqual(third.slice(0, 3), first);
  ui.update(gunView({ markers: five.slice(0, 2) }));
  assert.equal(live().length, 2);
  assert.equal(strip.findAll('tb-mark').length, 5, 'spare elements are kept, hidden');
  ui.update(gunView({ markers: five }));
  assert.deepEqual(live(), third, 'and reused when markers come back');
  assert.equal(strip.findAll('tb-mark').length, 5);

  let before = writes;
  ui.update(gunView({ markers: five.map((m) => ({ ...m })) }));
  assert.equal(writes - before, 0, 'equal markers in fresh objects write nothing');
  ui.update(gunView({ markers: five.map((m) => ({ ...m, bearing: m.bearing + 0.0005, distance: m.distance + 0.2 })) }));
  assert.equal(writes - before, 0, 'sub-step movement writes nothing');

  ui.update(gunView({ markers: [] }));
  assert.equal(strip.visible, false);
  assert.equal(live().length, 0);
  ui.dispose();
});

await test('update: an identical version 3 view performs zero DOM writes; one changed value is one write', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  ui.showHUD();
  const view = () => gunView({
    mag: 0, reserve: 18, onTarget: true, aiming: true, spread: 0.01,
    markers: [{ bearing: 0.3, distance: 40, kind: 'crate', tier: 3 }, { bearing: -1, distance: 90, kind: 'ammo' }]
  });
  ui.update(view());
  let before = writes;
  ui.update(view());
  assert.equal(writes - before, 0);
  for (let i = 0; i < 100; i++) ui.update(view());
  assert.equal(writes - before, 0);
  ui.update({ ...view(), kills: 3 });
  assert.equal(writes - before, 1, 'one changed value is one write');
  before = writes;
  ui.update({ ...view(), kills: 3, mag: 0, reserve: 17 });
  assert.equal(writes - before, 1);
  ui.dispose();
});

await test('result: shows the score breakdown, the difficulty, and what happened to unstashed loot', () => {
  const doc = makeDoc();
  const ui = createUI(doc.root);
  const result = doc.root.find('tb-result');
  const brk = result.find('tb-break');
  const vals = () => brk.findAll('tb-break-val').map((n) => n.textContent);
  const note = () => result.find('tb-result-note').textContent;
  const base = { count: 5, totalCount: 16, seconds: 200, best: 2175, isBest: false, onRestart() {} };

  ui.showResult({ ...base, outcome: 'extracted', value: 0, stashed: 1300, kills: 3, difficultyLabel: 'Normal', scoreMult: 1.5, score: 2175, isBest: true });
  assert.equal(brk.visible, true);
  assert.deepEqual(vals(), ['1,300', '+150', '\u00d71.5', '2,175'], 'loot banked, kills, multiplier, final score');
  assert.match(brk.textContent, /LOOT BANKED/);
  assert.match(brk.textContent, /KILLS/);
  assert.match(brk.textContent, /3/);
  assert.match(brk.textContent, /MULTIPLIER/);
  assert.match(brk.textContent, /FINAL SCORE/);
  assert.equal(result.find('tb-banked').textContent, '2,175', 'the headline number is the final score');
  assert.equal(result.find('tb-result-diff').visible, true);
  assert.match(result.find('tb-result-diff').textContent, /Normal/);
  assert.equal(result.find('tb-result-head').textContent, 'EXTRACTED');
  assert.doesNotMatch(note(), /lost/i);
  assert.match(note(), /5 of 16/);
  assert.equal(result.find('tb-newbest').visible, true);

  // caught while carrying, with half the stash kept
  ui.showResult({ ...base, outcome: 'caught', value: 400, stashed: 1000, kills: 2, difficultyLabel: 'Normal', scoreMult: 1.5, score: 900 });
  assert.deepEqual(vals(), ['500', '+100', '\u00d71.5', '900']);
  assert.match(note(), /lost/i, 'says plainly that carried loot was lost');
  assert.match(note(), /400/);
  assert.match(note(), /never stashed/);
  assert.match(note(), /500 of the 1,000/);
  assert.equal(result.find('tb-result-head').textContent, 'CAUGHT');

  // the boat left: on the hardest level the stash counts for nothing
  ui.showResult({ ...base, outcome: 'left', value: 0, stashed: 1000, kills: 2, difficultyLabel: 'Nightmare', scoreMult: 4, score: 400 });
  assert.deepEqual(vals(), ['0', '+100', '\u00d74', '400']);
  assert.match(note(), /1,000 stashed on it does not count/);
  assert.match(result.find('tb-result-diff').textContent, /Nightmare/);

  // drowned with everything kept, nothing carried
  ui.showResult({ ...base, outcome: 'drowned', value: 0, stashed: 600, kills: 0, scoreMult: 1, score: 600 });
  assert.match(note(), /600 stashed on the boat still counts/);
  assert.doesNotMatch(note(), /lost/i);
  ui.showResult({ ...base, outcome: 'drowned', value: 0, stashed: 0, kills: 0, scoreMult: 1, score: 0 });
  assert.match(note(), /Nothing stashed/);

  // no score given: it is worked out; `banked` and loot.stashed objects are accepted
  ui.showResult({ ...base, outcome: 'extracted', value: 0, stashed: { count: 3, value: 800 }, kills: 1, scoreMult: 2.5 });
  assert.deepEqual(vals(), ['800', '+50', '\u00d72.5', '2,125']);
  assert.equal(result.find('tb-banked').textContent, '2,125');
  assert.equal(result.find('tb-result-diff').visible, false, 'no label, no badge');
  ui.showResult({ ...base, outcome: 'caught', value: 0, stashed: 800, banked: 200, kills: 0, scoreMult: 2 });
  assert.deepEqual(vals(), ['200', '+0', '\u00d72', '400']);

  // version 2 callers: no breakdown, same numbers as before
  ui.showResult({ ...base, outcome: 'extracted', value: 1300 });
  assert.equal(brk.visible, false);
  assert.equal(result.find('tb-banked').textContent, '1,300');
  ui.dispose();
});

// ================= audio =================
const ANIMAL_NAMES = ['gulls', 'flutter', 'hooves', 'scuttle', 'splashSmall'];
const GUN_NAMES = ['shot', 'dry', 'reloadStart', 'reloadDone', 'hit', 'hitWeak', 'destroy', 'respawn', 'ammo', 'heal', 'stash', 'bolt'];
const NAMES = ['step', 'stepWater', 'jump', 'land', 'hurt', 'splash', 'open', 'pickup1', 'pickup2', 'pickup3', 'lost',
  'suspicious', 'spotted', 'zap', 'shorted', 'emp', 'extractStart', 'extractDone', 'win', 'lose', 'ui', 'tick', ...ANIMAL_NAMES, ...GUN_NAMES];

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

await test('audio: animal sounds are rate-limited per name and quieter than the player', () => {
  const audio = createAudio();
  audio.unlock();
  const ctx = FakeAudioContext.instances.at(-1);
  ctx.currentTime = 20;
  const endVoices = () => { for (const node of ctx.created) if (node.onended) { const f = node.onended; node.onended = null; f(); } };
  for (const name of ANIMAL_NAMES) {
    endVoices(); // so the voice cap is not what stops the repeats below
    let from = ctx.created.length;
    audio.play(name);
    const made = ctx.created.slice(from);
    assert.ok(made.length >= 3, `${name} plays`);
    const peak = Math.max(...made.filter((n) => n.kind === 'gain').flatMap((g) => g.gain.calls.filter((c) => c[0] === 'lin').map((c) => c[1])));
    assert.ok(peak <= 0.1, `${name} sits under the player's own sounds (${peak})`);
    from = ctx.created.length;
    for (let i = 0; i < 20; i++) audio.play(name);
    assert.equal(ctx.created.length, from, `${name} cannot stack`);
  }
  // one animal sound does not silence a different one, nor the footsteps
  let from = ctx.created.length;
  audio.play('step');
  assert.ok(ctx.created.length > from);
  ctx.currentTime += 3;
  for (const name of ANIMAL_NAMES) {
    endVoices();
    from = ctx.created.length;
    audio.play(name);
    assert.ok(ctx.created.length > from, `${name} plays again later`);
  }
  audio.dispose();
});

await test('audio: evening insects fade in past half tide, duck under water, silent when not running', () => {
  const audio = createAudio();
  audio.unlock();
  const { insects, mix } = audio.nodes;
  assert.equal(insects.gain.value, 0, 'the layer starts silent');
  assert.ok(insects.outputs.includes(mix), 'it goes through the same mix, muffle and limiter');
  audio.setAmbient({ alert: 0, tide: 0.2, swimming: false, running: true });
  assert.equal(insects.gain.target, 0);
  audio.setAmbient({ alert: 0, tide: 0.5, swimming: false, running: true });
  assert.equal(insects.gain.target, 0, 'nothing until the tide passes 0.5');
  audio.setAmbient({ alert: 0, tide: 0.65, swimming: false, running: true });
  const mid = insects.gain.target;
  audio.setAmbient({ alert: 0, tide: 0.8, swimming: false, running: true });
  const high = insects.gain.target;
  assert.ok(mid > 0 && high > mid, `it grows with the tide (${mid} -> ${high})`);
  audio.setAmbient({ alert: 0, tide: 1, swimming: false, running: true });
  assert.ok(insects.gain.target >= high && insects.gain.target <= 0.15, 'and stays soft at its loudest');
  audio.setAmbient({ alert: 0, tide: 0.8, swimming: true, running: true });
  assert.ok(insects.gain.target > 0 && insects.gain.target < high, 'ducked while swimming');
  assert.ok(audio.nodes.muffle.frequency.target < 1000, 'and muffled with everything else');
  audio.setAmbient({ alert: 0, tide: 0.8, swimming: false, running: false });
  assert.equal(insects.gain.target, 0, 'silent when not running');
  assert.ok(insects.gain.calls.every((c) => c[0] === 'target'), 'it only ever changes smoothly');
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

await test('audio: setVolume sets the master gain and works with mute', () => {
  const audio = createAudio();
  assert.equal(typeof audio.setVolume, 'function');
  audio.setVolume(0.5); // before unlock: remembered, nothing created
  assert.equal(audio.nodes, null);
  audio.unlock();
  const { master } = audio.nodes;
  assert.equal(master.gain.value, 0.5, 'a volume chosen before unlock is honoured');
  audio.setVolume(0.25);
  assert.equal(master.gain.target, 0.25);
  assert.equal(master.gain.calls.at(-1)[0], 'target', 'volume changes are smooth, so dragging the slider does not click');
  audio.setVolume(7);
  assert.equal(master.gain.target, 1, 'clamped to 1');
  audio.setVolume(-3);
  assert.equal(master.gain.target, 0, 'clamped to 0');
  audio.setVolume(0.6);
  audio.setVolume(NaN);
  audio.setVolume('loud');
  assert.equal(master.gain.target, 0.6, 'nonsense is ignored');
  assert.equal(audio.volume, 0.6);

  audio.setMuted(true);
  assert.equal(master.gain.target, 0);
  audio.setVolume(0.9);
  assert.equal(master.gain.target, 0, 'muted stays silent whatever the volume');
  audio.setMuted(false);
  assert.equal(master.gain.target, 0.9, 'unmuting returns to the set volume');
  audio.dispose();
  audio.setVolume(0.3); // safe after dispose

  const fresh = createAudio();
  fresh.unlock();
  const open = fresh.nodes.master.gain.value;
  fresh.setVolume(SETTINGS.volume.default);
  assert.equal(fresh.nodes.master.gain.target, open, 'the default volume setting is the level the game always had');
  fresh.dispose();

  const quiet = createAudio();
  quiet.setMuted(true);
  quiet.setVolume(0.7);
  quiet.unlock();
  assert.equal(quiet.nodes.master.gain.value, 0);
  quiet.setMuted(false);
  assert.equal(quiet.nodes.master.gain.target, 0.7);
  quiet.dispose();
});

await test('audio: gun sounds do nothing before unlock, and shot is rate-limited to the fire rate', () => {
  const instances = FakeAudioContext.instances.length;
  const audio = createAudio();
  for (const name of GUN_NAMES) audio.play(name);
  assert.equal(FakeAudioContext.instances.length, instances, 'no context before unlock');
  assert.equal(audio.nodes, null);
  audio.unlock();
  const ctx = FakeAudioContext.instances.at(-1);
  const endVoices = () => { for (const node of ctx.created) if (node.onended) { const f = node.onended; node.onended = null; f(); } };
  ctx.currentTime = 30;
  let from = ctx.created.length;
  audio.play('shot');
  const one = ctx.created.length - from;
  assert.ok(one >= 3, 'a shot plays');
  for (let i = 0; i < 30; i++) audio.play('shot');
  assert.equal(ctx.created.length - from, one, 'shots in the same instant do not stack');
  ctx.currentTime += WEAPON.FIRE_INTERVAL * 0.4;
  audio.play('shot');
  assert.equal(ctx.created.length - from, one, 'nor faster than the gun can fire');

  // a held trigger: one sound per real shot, even when frame times wobble
  let played = 0;
  for (let i = 0; i < 40; i++) {
    endVoices();
    ctx.currentTime += WEAPON.FIRE_INTERVAL * (i % 2 ? 0.92 : 1.08);
    from = ctx.created.length;
    audio.play('shot');
    if (ctx.created.length > from) played++;
  }
  assert.equal(played, 40, 'every shot at the fire rate is heard');

  // the limit is per sound: a hit, a reload or a kill in the same instant still plays
  endVoices();
  for (const name of GUN_NAMES.filter((x) => x !== 'shot')) {
    endVoices(); // so the voice cap is not what decides
    from = ctx.created.length;
    audio.play(name);
    assert.ok(ctx.created.length > from, `${name} plays alongside a shot`);
  }
  const tail = (name) => {
    endVoices();
    ctx.currentTime += 5;
    from = ctx.created.length;
    audio.play(name);
    return Math.max(...ctx.created.slice(from).filter((x) => x.kind !== 'gain' && x.kind !== 'filter').map((s) => s.stopAt)) - ctx.currentTime;
  };
  assert.ok(tail('shot') < 0.4, 'the report is tight');
  assert.ok(tail('hit') < tail('hitWeak'), 'an eye hit rings longer than a body hit');
  assert.ok(tail('dry') < 0.15, 'the empty click is tiny');
  assert.ok(tail('respawn') > 0.8, 'the arrival whine is long and distant');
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
