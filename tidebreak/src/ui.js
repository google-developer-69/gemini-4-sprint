// Tidebreak interface: title, customise, settings, HUD, pause and result screens, flashes and toasts.
// Browser-only, but importing it in Node is safe: the DOM is only touched inside createUI.

import {
  CFG, PALETTE, CSS, LOOKS, normaliseLook,
  WEAPON, DIFFICULTIES, difficultyById, SETTINGS, normaliseSettings
} from './config.js';
import { clamp } from './util.js';

const URGENT_SECONDS = 30;       // the clock turns urgent from here down
const RESULT_INPUT_DELAY = 500;  // ms before the result screen accepts input (stops a held Space skipping it)
const FIRE_DEBOUNCE = 250;       // ms between two activations of the same screen
const TOAST_MS = 2400;
const TOAST_FADE_MS = 350;
const MAX_TOASTS = 3;
const FLASH_MS = { hurt: 600, pickup: 600, spotted: 1400, emp: 800, lost: 900 };
const HIT_MS = { hit: 160, weak: 220, kill: 340 };
const ALERT_TEXT = ['CALM', 'SUSPICIOUS', 'HUNTED'];
const KILL_SCORE = 50;           // points per sentry destroyed (the coordinator's score formula)
const LOW_MAG = 3;               // rounds left at which the ammo counter turns to a warning
const STRIP_HALF = 100 * Math.PI / 180; // bearing shown at the ends of the compass strip
const MARK_FADE = 150;           // metres over which a marker fades to its dimmest
const GAP_MIN = 4, GAP_MIN_AIM = 2, GAP_MAX = 44; // crosshair gap limits, px
const AIM_TIGHTEN = 0.75;
const DEFAULT_VIEW_HEIGHT = 800;

const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const now = () => Date.now();
const whole = (x) => Math.max(0, Math.round(Number(x) || 0));
const own = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);

/** 125 -> "2:05". Rounds up so the clock reads 0:00 only when time is really out. */
export function formatClock(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 1300 -> "1,300". */
export function formatValue(n) {
  return String(Math.max(0, Math.round(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 0 calm, 1 suspicious, 2 hunted. */
export function alertLevel(alert) {
  return alert >= 0.75 ? 2 : alert >= 0.2 ? 1 : 0;
}

/** A difficulty's aimAssist (0..1) in a word. */
export function aimAssistWord(a) {
  return a >= 0.75 ? 'Strong' : a >= 0.3 ? 'Light' : a > 0 ? 'Minimal' : 'None';
}

/** 1.5 -> "×1.5", 4 -> "×4". */
export function formatMult(m) {
  return `\u00d7${Number((Number(m) || 0).toFixed(2))}`;
}

/** What a difficulty means in numbers, as short phrases taken from its config entry. */
export function difficultyFacts(d) {
  return [
    `${formatClock(d.runSeconds)} clock`,
    `${d.sentries} sentries`,
    d.infiniteAmmo ? 'unlimited ammo' : 'find ammo',
    `aim assist: ${aimAssistWord(d.aimAssist)}`,
    `score ${formatMult(d.scoreMult)}`
  ];
}

const SETTING_FORMAT = {
  sensitivity: (v) => `${v.toFixed(2)}x`,
  fov: (v) => `${Math.round(v)}\u00b0`,
  volume: (v) => `${Math.round(v * 100)}%`
};
const decimalsOf = (step) => { const s = String(step || 1); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };

/** The value of a slider setting as shown beside it: "1.00x", "62°", "80%". */
export function formatSetting(key, value) {
  const v = Number(value) || 0;
  if (own(SETTING_FORMAT, key)) return SETTING_FORMAT[key](v);
  return v.toFixed(decimalsOf(SETTINGS[key] && SETTINGS[key].step));
}

/** Crosshair gap in pixels for a spread in radians. */
export function crosshairGap(spread, aiming, pxPerRad) {
  const px = (Number(spread) || 0) * pxPerRad * (aiming ? AIM_TIGHTEN : 1);
  return Math.round(clamp(px, aiming ? GAP_MIN_AIM : GAP_MIN, GAP_MAX));
}

const OUTCOMES = {
  extracted: { head: 'EXTRACTED', sub: 'You beat the tide and got the haul off the island.' },
  caught: { head: 'CAUGHT', sub: 'The sentries ran you down.' },
  drowned: { head: 'DROWNED', sub: 'The sea closed over you.' },
  left: { head: 'LEFT BEHIND', sub: 'The clock ran out and the boat left without you.' }
};

const SVG = (body) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
const ICONS = {
  // a crate above a boat hull
  extract: SVG('<rect x="8" y="3" width="8" height="7" rx="1"/><path d="M8 6.5h8"/><path d="M3 14h18l-2.5 5h-13z"/>'),
  // a sentry eye casting a view cone
  cone: SVG('<circle cx="5" cy="12" r="2.4"/><path d="M8.5 10.5 21 5v14L8.5 13.5"/>'),
  // waves with a rising arrow
  tide: SVG('<path d="M2 16c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 21c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M12 11V3"/><path d="m8.5 6.5 3.5-3.5 3.5 3.5"/>'),
  arrow: '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="M12 2.5 18.5 19 12 15.2 5.500 19z" fill="currentColor"/></svg>',
  eye: SVG('<path d="M2 12s3.6-6.5 10-6.500S22 12 22 12s-3.600 6.500-10 6.500S2 12 2 12z"/><circle cx="12" cy="12" r="2.600"/>')
};

// Laid out as a tight four-column key grid on wide screens, so neighbours read as pairs.
const KEY_ROWS = [
  [['WASD'], 'Move'],
  [['Mouse'], 'Look'],
  [['Left mouse'], 'Fire'],
  [['Right mouse'], 'Aim'],
  [['R'], 'Reload'],
  [['Space'], 'Jump'],
  [['Shift'], 'Sprint (loud)'],
  [['C'], 'Crouch (quiet)'],
  [['E'], 'Hold: open, stash, leave'],
  [['Q'], `EMP stun (${CFG.EMP.CHARGES} charges)`],
  [['Esc'], 'Pause'],
  [['M'], 'Mute']
];

const TOUCH_ROWS = [
  ['Left stick', 'Move'],
  ['Drag right side', 'Look'],
  ['Fire', 'Shoot'],
  ['Aim', 'Steadier shots'],
  ['Reload', 'Refill the magazine'],
  ['Jump', 'Hop gaps and rocks'],
  ['Sprint', 'Toggle (loud)'],
  ['Crouch', 'Sneak (quiet)'],
  ['Grab', 'Hold: open, stash, leave'],
  ['EMP', `Stun (${CFG.EMP.CHARGES} charges)`]
];

// Customise screen: plain-word headings per LOOKS key (an unknown key falls back to its own name).
const LOOK_HEADINGS = { style: 'Style', body: 'Body', skin: 'Skin', hair: 'Hair', hairColor: 'Hair colour', outfit: 'Outfit', outfitColor: 'Outfit colour' };

// Small hints for the labelled tiles. Purely decorative: a tile whose id has no glyph is a clean text tile.
const HEAD = '<circle cx="12" cy="13.5" r="5"/>';
const FILL = 'fill="currentColor" stroke="none"';
const TEE = '<path d="M9 4 4 7l2 3.5 2-1V20h8V9.5l2 1L20 7l-5-3c-.5 1.6-5.5 1.6-6 0z"/>';
const LOOK_GLYPHS = {
  hair: {
    short: SVG(`${HEAD}<path ${FILL} d="M6.4 13a5.6 5.6 0 0 1 11.2 0c-1.4-1.9-3.2-2.7-5.6-2.7S7.8 11.100 6.400 13z"/>`),
    buzz: SVG(`${HEAD}<path d="M6.800 12a5.3 5.3 0 0 1 10.400 0" stroke-width="2.6" stroke-dasharray="0.6 1.500" stroke-linecap="butt"/>`),
    curly: SVG(`${HEAD}<g ${FILL}><circle cx="7" cy="11.5" r="2.100"/><circle cx="8.600" cy="8.500" r="2.200"/><circle cx="12" cy="7.200" r="2.300"/><circle cx="15.400" cy="8.500" r="2.200"/><circle cx="17" cy="11.5" r="2.100"/></g>`),
    bob: SVG(`${HEAD}<path ${FILL} d="M5.500 18.500V12.500a6.500 6.500 0 0 1 13 0v6h-2.800v-6.300c-2.200 0-4.200-.8-5.300-2.200-.5 1.200-1.300 2-2.100 2.200v6.300z"/>`),
    long: SVG(`${HEAD}<path ${FILL} d="M5.500 22.500V12.500a6.500 6.500 0 0 1 13 0v10h-2.800V12.200c-2.200 0-4.200-.8-5.300-2.200-.5 1.200-1.300 2-2.100 2.200v10.300z"/>`),
    ponytail: SVG(`${HEAD}<path ${FILL} d="M6.4 13a5.600 5.600 0 0 1 11.200 0c-1.400-1.900-3.200-2.700-5.600-2.700S7.800 11.100 6.400 13z"/><path d="M17 9.500c3 .4 4.200 3.500 3.200 8.500" stroke-width="2.800"/>`),
    bun: SVG(`${HEAD}<path ${FILL} d="M6.4 13a5.600 5.600 0 0 1 11.200 0c-1.400-1.900-3.200-2.700-5.600-2.700S7.800 11.100 6.400 13z"/><circle ${FILL} cx="12" cy="5" r="2.700"/>`),
    mohawk: SVG(`${HEAD}<path ${FILL} d="M10.300 9.800 10.900 2.500h2.200l.6 7.300z"/>`),
    bald: SVG(`${HEAD}<path d="M9.300 11.200a3.200 3.200 0 0 1 2.200-1.600" stroke-width="1.200"/>`)
  },
  outfit: {
    explorer: SVG(`${TEE}<path d="m10.500 5.200 1.500 2 1.500-2"/><path d="M9.500 11h2v2h-2zM12.500 11h2v2h-2z" stroke-width="1.200"/>`),
    islander: SVG(`${TEE}<path d="M9.500 14c.9-1 1.700-1 2.500 0s1.700 1 2.500 0" stroke-width="1.300"/>`),
    diver: SVG('<path d="M10 3.500h4l3 2.500v6l-1.800-.5V21H8.800v-9.500L7 12V6z"/><path d="M12 3.500V14"/><path d="M8.800 16h6.400" stroke-width="1.200"/>'),
    street: SVG(`${TEE}<path d="M9.200 4.300c.4 3 5.200 3 5.600 0"/><path d="M11.200 7v3M12.800 7v3" stroke-width="1.200"/><path d="M9.800 16.500h4.400V20" stroke-width="1.200"/>`),
    tactical: SVG('<path d="M9 4 7 6v14h10V6l-2-2-1.500 2.500h-3z"/><path d="M7 10.500h10M7 14.500h10"/><path d="M9.500 16.500h2v2h-2z" stroke-width="1.200"/>'),
    drifter: SVG('<path d="M9 3 4.500 6.500l1.800 3L8 8.700V22h3V8l1-2.500L13 8v14h3V8.700l1.700.8 1.800-3L15 3l-3 2.500z"/>')
  }
};

export function createUI(rootElement) {
  const doc = (rootElement && rootElement.ownerDocument) || globalThis.document;
  const win = (doc && doc.defaultView) || globalThis.window || null;

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const add = (parent, ...kids) => { for (const k of kids) parent.appendChild(k); return parent; };
  const icon = (name, cls) => { const n = el('span', cls || 'tb-icon'); n.setAttribute('aria-hidden', 'true'); n.innerHTML = ICONS[name]; return n; };
  const key = (label) => el('kbd', 'tb-key', label);
  const button = (label, cls) => { const b = el('button', cls, label); b.setAttribute('type', 'button'); return b; };

  let dead = false;
  let mode = 'none';
  let shownAt = 0;
  let lastFire = 0;
  const cb = {
    start: null, customize: null, settings: null, difficulty: null,
    resume: null, restart: null, pauseSettings: null, quit: null,
    again: null, change: null, done: null, setChange: null, setDone: null
  };
  const down = new Set();  // activation keys physically held right now
  const held = new Set();  // keys that were already held when the current screen appeared
  const listeners = [];
  const timers = new Set();
  const flashTimers = Object.create(null);
  const liveToasts = [];

  const listen = (target, type, fn) => { if (!target) return; target.addEventListener(type, fn); listeners.push([target, type, fn]); };
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms); timers.add(id); return id; };

  // ---- cached writers: the DOM is only touched when a value actually changes ----
  const cache = Object.create(null);
  const setText = (k, node, s) => { if (cache[k] !== s) { cache[k] = s; node.textContent = s; } };
  const setClass = (k, node, name, on) => { if (cache[k] !== on) { cache[k] = on; node.classList.toggle(name, on); } };
  const setProp = (k, node, name, val) => { if (cache[k] !== val) { cache[k] = val; node.style.setProperty(name, val); } };
  const setAttr = (k, node, name, val) => { if (cache[k] !== val) { cache[k] = val; node.setAttribute(name, val); } };

  // ---- root wrapper carries the palette as CSS variables so ui.css hard-codes no colour ----
  const wrap = el('div', 'tb');
  const vars = {
    '--tb-ink': CSS.ink, '--tb-dim': CSS.dim, '--tb-panel': CSS.panel, '--tb-line': CSS.line,
    '--tb-accent': CSS.accent, '--tb-warn': CSS.warn, '--tb-danger': CSS.danger, '--tb-gold': CSS.gold,
    '--tb-font': CSS.font, '--tb-mono': CSS.mono,
    '--tb-cyan': hex(PALETTE.sentryEye), '--tb-sea': hex(PALETTE.sea), '--tb-deep': hex(PALETTE.seaDeep),
    '--tb-horizon': hex(PALETTE.skyHorizon), '--tb-sun': hex(PALETTE.sun), '--tb-sky': hex(PALETTE.skyTop),
    '--tb-foam': hex(PALETTE.foam), '--tb-boat': hex(PALETTE.boat),
    '--tb-loot1': hex(PALETTE.loot1), '--tb-loot2': hex(PALETTE.loot2), '--tb-loot3': hex(PALETTE.loot3)
  };
  for (const name in vars) wrap.style.setProperty(name, vars[name]);

  // A radio group's arrow keys: move and select, wrapping; Home and End jump.
  const radioKeys = (e, i, count) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return -1;
    const last = count - 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return i === last ? 0 : i + 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return i === 0 ? last : i - 1;
    if (e.key === 'Home') return 0;
    if (e.key === 'End') return last;
    return -1;
  };

  // ================= HUD =================
  const hud = el('div', 'tb-hud tb-hide');

  // left column: alert + tide + sentries on top, health + stamina below
  const alertBox = el('div', 'tb-chip tb-alert');
  alertBox.setAttribute('data-level', '0');
  const alertText = el('span', 'tb-alert-text', ALERT_TEXT[0]);
  const alertMeter = el('span', 'tb-alert-meter');
  const alertFill = el('span', 'tb-fill');
  add(alertMeter, alertFill);
  add(alertBox, icon('eye', 'tb-icon tb-alert-icon'), add(el('span', 'tb-alert-body'), alertText, alertMeter));

  const tide = el('div', 'tb-chip tb-tide');
  const tideNum = el('span', 'tb-num', '0%');
  const tideBar = el('span', 'tb-bar tb-tide-bar');
  const tideFill = el('span', 'tb-fill');
  add(tideBar, tideFill);
  add(tide, add(el('span', 'tb-row'), el('span', 'tb-label', 'TIDE'), tideNum), tideBar);

  const foes = el('div', 'tb-chip tb-foes tb-hide');
  const foesAlive = el('span', 'tb-num tb-foes-alive', '0');
  const foesKills = el('span', 'tb-num tb-foes-kills', '0');
  add(foes,
    add(el('span', 'tb-row'), el('span', 'tb-label', 'SENTRIES'), foesAlive),
    add(el('span', 'tb-row'), el('span', 'tb-label', 'KILLS'), foesKills));

  const vitals = el('div', 'tb-chip tb-vitals');
  const hpRow = el('div', 'tb-meter tb-hp');
  const hpNum = el('span', 'tb-num', '');
  const hpFill = el('span', 'tb-fill');
  add(hpRow, add(el('span', 'tb-row'), el('span', 'tb-label', 'HEALTH'), hpNum), add(el('span', 'tb-bar'), hpFill));
  const stRow = el('div', 'tb-meter tb-stamina');
  const stFill = el('span', 'tb-fill');
  add(stRow, add(el('span', 'tb-row'), el('span', 'tb-label', 'STAMINA')), add(el('span', 'tb-bar tb-bar-thin'), stFill));
  add(vitals, hpRow, stRow);

  const left = add(el('div', 'tb-col tb-left'), add(el('div', 'tb-group'), alertBox, tide, foes), add(el('div', 'tb-group'), vitals));

  // middle: clock, difficulty badge, compass strip
  const clock = el('div', 'tb-clock', formatClock(CFG.RUN_SECONDS));
  clock.setAttribute('role', 'timer');
  const badge = el('div', 'tb-badge tb-hide', '');
  const strip = el('div', 'tb-strip tb-hide');
  strip.setAttribute('aria-hidden', 'true');
  const track = el('span', 'tb-strip-track');
  const stripBoat = el('span', 'tb-strip-boat');
  add(strip, add(track, stripBoat));
  const marks = [];  // pooled marker elements, reused between frames
  const mid = add(el('div', 'tb-mid'), clock, badge, strip);

  // right column: compass on top, ammo + loot + pack + EMP below
  const compass = el('div', 'tb-chip tb-compass');
  const dial = el('span', 'tb-dial');
  const needle = icon('arrow', 'tb-needle');
  add(dial, needle);
  const distText = el('span', 'tb-num tb-dist', '');
  add(compass, dial, add(el('span', 'tb-compass-body'), el('span', 'tb-label', 'BOAT'), distText));

  const ammo = el('div', 'tb-chip tb-ammo tb-hide');
  const ammoRing = el('span', 'tb-ring tb-ammo-ring');
  ammoRing.setAttribute('aria-hidden', 'true');
  const ammoKey = key('R'); ammoKey.className = 'tb-key tb-ring-key tb-kbd-hint';
  const ammoLabel = el('span', 'tb-label tb-ammo-label', 'AMMO');
  const ammoMag = el('span', 'tb-ammo-mag', '0');
  const ammoRes = el('span', 'tb-ammo-reserve', '0');
  add(ammo,
    add(el('span', 'tb-ring-wrap tb-ammo-ringwrap'), ammoRing, ammoKey),
    add(el('span', 'tb-ammo-body'), ammoLabel, add(el('span', 'tb-ammo-nums'), ammoMag, el('span', 'tb-ammo-sep', '/'), ammoRes)));

  const loot = el('div', 'tb-chip tb-loot');
  const valueText = el('span', 'tb-value', '0');
  const countText = el('span', 'tb-count', '0 crates');
  const stashRow = el('div', 'tb-row tb-stash tb-hide');
  const stashText = el('span', 'tb-stash-value', '0');
  add(stashRow, add(el('span', 'tb-loot-tag'), el('span', 'tb-label', 'STASHED'), el('span', 'tb-safe', 'safe on boat')), stashText);
  const packNum = el('span', 'tb-num', '0%');
  const packFill = el('span', 'tb-fill');
  const pack = add(el('div', 'tb-meter tb-pack'),
    add(el('span', 'tb-row'), el('span', 'tb-label', 'PACK WEIGHT'), packNum), add(el('span', 'tb-bar tb-bar-thin'), packFill));
  const emp = el('div', 'tb-emp');
  const pips = [];
  const pipBox = el('span', 'tb-pips');
  for (let i = 0; i < CFG.EMP.CHARGES; i++) { const p = el('span', 'tb-pip'); pips.push(p); pipBox.appendChild(p); }
  const empKey = key('Q'); empKey.className = 'tb-key tb-kbd-hint';
  add(emp, el('span', 'tb-label', 'EMP'), pipBox, empKey);
  add(loot,
    add(el('div', 'tb-row tb-loot-top'), add(el('span', 'tb-loot-tag'), el('span', 'tb-label', 'CARRIED'), el('span', 'tb-risk', 'at risk')), countText),
    valueText, stashRow, pack, emp);

  const right = add(el('div', 'tb-col tb-right'), add(el('div', 'tb-group'), compass), add(el('div', 'tb-group'), ammo, loot));

  // crosshair: four ticks whose gap follows the weapon's spread, plus the hit marker
  const cross = el('div', 'tb-cross');
  cross.setAttribute('aria-hidden', 'true');
  const hitmark = el('span', 'tb-hitmark');
  add(cross, el('span', 'tb-tick tb-tick-t'), el('span', 'tb-tick tb-tick-b'), el('span', 'tb-tick tb-tick-l'), el('span', 'tb-tick tb-tick-r'),
    el('span', 'tb-cross-dot'), hitmark);
  let hitTimer = 0;

  const cue = el('div', 'tb-cue tb-hide');
  cue.setAttribute('role', 'status');
  cue.setAttribute('aria-live', 'polite');

  const warn = el('div', 'tb-warning tb-hide');
  warn.setAttribute('role', 'status');
  warn.setAttribute('aria-live', 'polite');

  const prompt = el('div', 'tb-prompt tb-hide');
  prompt.setAttribute('role', 'status');
  prompt.setAttribute('aria-live', 'polite');
  const ring = el('span', 'tb-ring');
  ring.setAttribute('aria-hidden', 'true');
  const ringKey = key('E'); ringKey.className = 'tb-key tb-ring-key tb-kbd-hint';
  const promptText = el('span', 'tb-prompt-text', '');
  add(prompt, add(el('span', 'tb-ring-wrap'), ring, ringKey), promptText);

  const hints = el('div', 'tb-hints tb-kbd-hint');
  hints.setAttribute('aria-hidden', 'true');
  add(hints, key('Esc'), el('span', null, 'pause'), key('M'), el('span', null, 'mute'));

  add(hud, left, mid, right, cross, cue, warn, prompt, hints);

  // ================= flashes, toasts, mute badge =================
  const flashes = Object.create(null);
  const flashLayer = el('div', 'tb-flashes');
  flashLayer.setAttribute('aria-hidden', 'true');
  for (const kind of Object.keys(FLASH_MS)) {
    const f = el('div', `tb-flash tb-flash-${kind}`);
    if (kind === 'spotted') f.appendChild(el('span', 'tb-spotted-word', 'SPOTTED'));
    flashes[kind] = f;
    flashLayer.appendChild(f);
  }

  const toasts = el('div', 'tb-toasts');
  toasts.setAttribute('role', 'status');
  toasts.setAttribute('aria-live', 'polite');

  const mutedBadge = el('div', 'tb-muted tb-hide', 'SOUND OFF');

  // ================= title =================
  const title = el('div', 'tb-screen tb-title tb-hide');
  const logo = el('h1', 'tb-logo', 'TIDEBREAK');
  const tagline = el('p', 'tb-tagline', 'AN ISLAND EXTRACTION RUN');
  const pitch = el('p', 'tb-pitch', 'Raid a sinking island, outwit or outgun the sentries, and be on the boat when the sea wins.');

  // difficulty picker, built from DIFFICULTIES
  const bestLine = el('p', 'tb-best tb-hide');
  const bestLabel = el('span', 'tb-label', 'BEST');
  const bestNum = el('strong', 'tb-best-num', '');
  add(bestLine, bestLabel, bestNum);
  const picker = el('section', 'tb-diff');
  picker.setAttribute('aria-label', 'Difficulty');
  const pickList = el('div', 'tb-diff-list');
  pickList.setAttribute('role', 'radiogroup');
  pickList.setAttribute('aria-label', 'Difficulty');
  const diffOpts = [];
  let curDiff = difficultyById().id;
  let choosing = false;  // true while onDifficulty runs, so a re-shown title keeps focus on the picker
  DIFFICULTIES.forEach((d, i) => {
    const b = button(null, 'tb-dopt');
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('tabindex', '-1');
    b.setAttribute('data-id', d.id);
    add(b, el('span', 'tb-dname', d.label), el('span', 'tb-dblurb', d.blurb), el('span', 'tb-dfacts', difficultyFacts(d).join(' \u00b7 ')));
    listen(b, 'click', () => { if (mode === 'title') chooseDifficulty(d.id); });
    listen(b, 'keydown', (e) => {
      if (mode !== 'title') return;
      const to = radioKeys(e, i, DIFFICULTIES.length);
      if (to < 0) return;
      if (e.preventDefault) e.preventDefault();
      chooseDifficulty(DIFFICULTIES[to].id);
      focus(diffOpts[to]);
    });
    diffOpts.push(b);
    pickList.appendChild(b);
  });
  add(picker, add(el('div', 'tb-diff-head'), el('h2', 'tb-label', 'DIFFICULTY'), bestLine), pickList);

  const how = el('section', 'tb-how');
  how.setAttribute('aria-label', 'How to play');
  const goal = el('p', 'tb-goal');
  const goalText = el('span', 'tb-goal-text', '');
  add(goal, el('span', 'tb-label tb-goal-tag', 'GOAL'), goalText);
  const rules = el('ul', 'tb-rules');
  const rule = (ic, strong, rest) => add(el('li', 'tb-rule'), icon(ic, 'tb-icon tb-rule-icon'), add(el('span', 'tb-rule-text'), el('strong', null, strong), el('span', null, rest)));
  add(rules,
    rule('extract', 'Loot only counts if you extract.', ' Stash it at the boat over several trips, then leave.'),
    rule('cone', 'Sentries see in cones and hear sprinting.', ' Crouch to sneak. Gunfire draws them to you.'),
    rule('tide', 'The tide rises and floods the lowlands first.', ' Loot low ground early.'));

  const controls = el('div', 'tb-controls');
  const keysList = el('dl', 'tb-keys tb-for-keys');
  for (const [caps, label] of KEY_ROWS) {
    const dt = el('dt', 'tb-caps');
    for (const c of caps) dt.appendChild(key(c));
    add(keysList, dt, el('dd', 'tb-key-label', label));
  }
  const touchList = el('dl', 'tb-keys tb-for-touch');
  for (const [cap, label] of TOUCH_ROWS) {
    add(touchList, add(el('dt', 'tb-caps'), el('span', 'tb-pad', cap)), el('dd', 'tb-key-label', label));
  }
  add(controls, el('h2', 'tb-label tb-controls-head', 'CONTROLS'), keysList, touchList);
  add(how, goal, rules, controls);

  const startBtn = button('Start run', 'tb-btn tb-btn-primary');
  const startHint = el('span', 'tb-btn-hint tb-kbd-hint');
  add(startHint, el('span', null, 'or press'), key('Enter'));
  const customBtn = button('Customise', 'tb-btn tb-btn-secondary tb-hide');
  const settingsBtn = button('Settings', 'tb-btn tb-btn-secondary tb-btn-settings tb-hide');
  const startBar = add(el('div', 'tb-startbar'), startBtn, customBtn, settingsBtn, startHint);
  add(title, add(el('div', 'tb-title-inner'), add(el('header', 'tb-masthead'), logo, tagline, pitch), picker, how, startBar));

  // ================= pause =================
  const pause = el('div', 'tb-screen tb-pause tb-hide');
  pause.setAttribute('role', 'dialog');
  pause.setAttribute('aria-label', 'Paused');
  const resumeBtn = button('Resume', 'tb-btn tb-btn-primary');
  const restartBtn = button('Restart', 'tb-btn');
  const pauseSettingsBtn = button('Settings', 'tb-btn tb-hide');
  const quitBtn = button('Quit to title', 'tb-btn tb-hide');
  add(pause, add(el('div', 'tb-panel'),
    el('h2', 'tb-panel-head', 'PAUSED'),
    el('p', 'tb-panel-sub', 'The tide is holding. Loot only counts if you extract.'),
    add(el('div', 'tb-btn-row tb-pause-btns'), resumeBtn, restartBtn, pauseSettingsBtn, quitBtn)));

  // ================= result =================
  const result = el('div', 'tb-screen tb-result tb-hide');
  result.setAttribute('role', 'dialog');
  result.setAttribute('aria-label', 'Run result');
  const resHead = el('h2', 'tb-result-head', '');
  const resSub = el('p', 'tb-result-sub', '');
  const resDiff = el('p', 'tb-result-diff tb-hide', '');
  const resBanked = el('div', 'tb-banked', '0');
  const resNote = el('p', 'tb-result-note', '');
  const brkLoot = el('dd', 'tb-break-val', '');
  const brkKills = el('dd', 'tb-break-val', '');
  const brkMult = el('dd', 'tb-break-val', '');
  const brkScore = el('dd', 'tb-break-val', '');
  const brkKillsLabel = el('dt', 'tb-label', 'KILLS');
  const brkMultLabel = el('dt', 'tb-label', 'MULTIPLIER');
  const breakdown = el('dl', 'tb-break tb-hide');
  add(breakdown,
    add(el('div', 'tb-break-row'), el('dt', 'tb-label', 'LOOT BANKED'), brkLoot),
    add(el('div', 'tb-break-row'), brkKillsLabel, brkKills),
    add(el('div', 'tb-break-row'), brkMultLabel, brkMult),
    add(el('div', 'tb-break-row tb-break-total'), el('dt', 'tb-label', 'FINAL SCORE'), brkScore));
  const resCrates = el('dd', 'tb-stat-val', '');
  const resTime = el('dd', 'tb-stat-val', '');
  const resBest = el('dd', 'tb-stat-val', '');
  const newBest = el('span', 'tb-newbest tb-hide', 'NEW BEST');
  const stats = el('dl', 'tb-stats');
  add(stats,
    add(el('div', 'tb-stat'), el('dt', 'tb-label', 'CRATES'), resCrates),
    add(el('div', 'tb-stat'), el('dt', 'tb-label', 'TIME'), resTime),
    add(el('div', 'tb-stat'), el('dt', 'tb-label', 'BEST'), resBest));
  const againBtn = button('Play again', 'tb-btn tb-btn-primary');
  const againHint = el('span', 'tb-btn-hint tb-kbd-hint');
  add(againHint, el('span', null, 'or press'), key('Enter'));
  add(result, add(el('div', 'tb-panel tb-result-panel'),
    resHead, resSub, resDiff,
    add(el('div', 'tb-banked-box'), el('span', 'tb-label', 'SCORE'), resBanked, newBest),
    breakdown, resNote, stats,
    add(el('div', 'tb-btn-row'), againBtn, againHint)));

  // ================= customise =================
  // Not a .tb-screen: it has no backdrop, and only the panel takes pointer input, so the live
  // 3D character stays visible and untouched in the rest of the window.
  const custom = el('div', 'tb-custom tb-hide');
  const cPanel = el('section', 'tb-custom-panel');
  cPanel.setAttribute('role', 'dialog');
  cPanel.setAttribute('aria-label', 'Customise your runner');
  const cBody = el('div', 'tb-custom-body');
  const groups = [];
  let look = normaliseLook(null);
  for (const lookKey of Object.keys(LOOKS)) {
    const list = LOOKS[lookKey];
    if (!Array.isArray(list) || list.length === 0) continue;
    const kind = list[0].primary != null ? 'duo' : list[0].color != null ? 'swatch' : list.length === 2 ? 'seg' : 'tile';
    const heading = LOOK_HEADINGS[lookKey] || lookKey;
    const groupEl = el('div', 'tb-cgroup');
    groupEl.setAttribute('role', 'radiogroup');
    groupEl.setAttribute('aria-label', heading);
    groupEl.setAttribute('data-key', lookKey);
    const current = el('span', 'tb-cval', '');
    const opts = el('div', `tb-copts tb-copts-${kind}`);
    const group = { key: lookKey, list, current, buttons: [], el: groupEl };
    list.forEach((entry, i) => {
      const b = button(null, `tb-copt tb-copt-${kind}`);
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', 'false');
      b.setAttribute('tabindex', '-1');
      b.setAttribute('data-id', entry.id);
      b.setAttribute('title', entry.label);
      if (kind === 'swatch' || kind === 'duo') {
        b.setAttribute('aria-label', entry.label);
        b.style.setProperty('--sw', hex(kind === 'duo' ? entry.primary : entry.color));
        if (kind === 'duo') b.style.setProperty('--sw2', hex(entry.secondary));
      } else {
        const glyph = LOOK_GLYPHS[lookKey] && LOOK_GLYPHS[lookKey][entry.id];
        if (glyph) { const g = el('span', 'tb-cglyph'); g.setAttribute('aria-hidden', 'true'); g.innerHTML = glyph; b.appendChild(g); }
        b.appendChild(el('span', 'tb-copt-label', entry.label));
      }
      listen(b, 'click', () => { if (mode === 'customize') choose(lookKey, entry.id); });
      listen(b, 'keydown', (e) => {
        if (mode !== 'customize') return;
        const to = radioKeys(e, i, list.length);
        if (to < 0) return;
        if (e.preventDefault) e.preventDefault();
        choose(lookKey, list[to].id);
        try { group.buttons[to].focus(); } catch { /* focus is a nicety */ }
      });
      group.buttons.push(b);
      opts.appendChild(b);
    });
    groups.push(group);
    add(cBody, add(groupEl, add(el('div', 'tb-chead'), el('span', 'tb-label', heading), current), opts));
  }
  const randomBtn = button('Randomise', 'tb-btn');
  const doneBtn = button('Done', 'tb-btn tb-btn-primary');
  add(cPanel,
    add(el('header', 'tb-custom-top'), el('h2', 'tb-custom-head', 'CUSTOMISE'), el('p', 'tb-custom-sub', 'Changes show on your runner straight away.')),
    cBody,
    add(el('div', 'tb-custom-foot'), randomBtn, doneBtn));
  const cCaption = el('div', 'tb-custom-caption', 'YOUR RUNNER');
  cCaption.setAttribute('aria-hidden', 'true');
  add(custom, cPanel, cCaption);

  // ================= settings =================
  // One control per key of SETTINGS: a slider for min/max, a switch for booleans, a segmented
  // control for options. It replaces whichever screen was showing (title or pause).
  const settingsScreen = el('div', 'tb-screen tb-settings tb-hide');
  const sPanel = el('section', 'tb-settings-panel');
  sPanel.setAttribute('role', 'dialog');
  sPanel.setAttribute('aria-label', 'Settings');
  const sBody = el('div', 'tb-settings-body');
  const setControls = [];  // { key, focusEl, render() }
  let settings = normaliseSettings(null);
  for (const [sKey, spec] of Object.entries(SETTINGS)) {
    const kind = spec.options ? 'options' : typeof spec.default === 'boolean' ? 'switch' : 'slider';
    const row = el('div', `tb-set tb-set-${kind}`);
    row.setAttribute('data-key', sKey);
    row.setAttribute('data-kind', kind);
    const id = `tb-set-${sKey}`;
    if (kind === 'slider') {
      const label = el('label', 'tb-set-label', spec.label);
      label.setAttribute('for', id);
      const out = el('output', 'tb-set-val', '');
      out.setAttribute('for', id);
      const input = el('input', 'tb-range');
      input.setAttribute('type', 'range');
      input.setAttribute('id', id);
      input.setAttribute('min', String(spec.min));
      input.setAttribute('max', String(spec.max));
      input.setAttribute('step', String(spec.step || 'any'));
      const onSlide = () => {
        if (mode !== 'settings') return;
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const stepped = spec.step ? spec.min + Math.round((raw - spec.min) / spec.step) * spec.step : raw;
        changeSetting(sKey, Number(stepped.toFixed(6)));
      };
      listen(input, 'input', onSlide);   // live while dragging
      listen(input, 'change', onSlide);
      add(row, add(el('div', 'tb-set-head'), label, out), input);
      setControls.push({
        key: sKey, focusEl: input,
        render() {
          const v = settings[sKey];
          if (Number(input.value) !== v || input.value === '' || input.value == null) input.value = String(v);
          const shown = formatSetting(sKey, v);
          setText(`s:${sKey}`, out, shown);
          setAttr(`sa:${sKey}`, input, 'aria-valuetext', shown);
        }
      });
    } else if (kind === 'switch') {
      const b = button(null, 'tb-switch');
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', 'false');
      b.setAttribute('id', id);
      const state = el('span', 'tb-switch-state', 'Off');
      const trackEl = add(el('span', 'tb-switch-track'), el('span', 'tb-switch-thumb'));
      trackEl.setAttribute('aria-hidden', 'true');
      add(b, el('span', 'tb-set-label', spec.label), add(el('span', 'tb-switch-side'), state, trackEl));
      listen(b, 'click', () => { if (mode === 'settings') changeSetting(sKey, !settings[sKey]); });
      row.appendChild(b);
      setControls.push({
        key: sKey, focusEl: b,
        render() {
          const on = settings[sKey] === true;
          setAttr(`s:${sKey}`, b, 'aria-checked', on ? 'true' : 'false');
          setText(`st:${sKey}`, state, on ? 'On' : 'Off');
        }
      });
    } else {
      const seg = el('div', 'tb-seg');
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', spec.label);
      const buttons = spec.options.map((o, i) => {
        const b = button(o.label, 'tb-seg-opt');
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', 'false');
        b.setAttribute('tabindex', '-1');
        b.setAttribute('data-id', o.id);
        listen(b, 'click', () => { if (mode === 'settings') changeSetting(sKey, o.id); });
        listen(b, 'keydown', (e) => {
          if (mode !== 'settings') return;
          const to = radioKeys(e, i, spec.options.length);
          if (to < 0) return;
          if (e.preventDefault) e.preventDefault();
          changeSetting(sKey, spec.options[to].id);
          focus(buttons[to]);
        });
        seg.appendChild(b);
        return b;
      });
      add(row, add(el('div', 'tb-set-head'), el('span', 'tb-set-label', spec.label)), seg);
      setControls.push({
        key: sKey, focusEl: buttons[0],
        render() {
          spec.options.forEach((o, i) => {
            const on = o.id === settings[sKey];
            setAttr(`s:${sKey}:${i}`, buttons[i], 'aria-checked', on ? 'true' : 'false');
            setAttr(`sx:${sKey}:${i}`, buttons[i], 'tabindex', on ? '0' : '-1');
          });
        }
      });
    }
    sBody.appendChild(row);
  }
  const resetBtn = button('Reset to defaults', 'tb-btn');
  const setDoneBtn = button('Done', 'tb-btn tb-btn-primary');
  add(sPanel,
    add(el('header', 'tb-settings-top'), el('h2', 'tb-settings-head', 'SETTINGS'), el('p', 'tb-settings-sub', 'Changes apply straight away.')),
    sBody,
    add(el('div', 'tb-settings-foot'), resetBtn, setDoneBtn));
  settingsScreen.appendChild(sPanel);

  add(wrap, hud, flashLayer, toasts, mutedBadge, title, custom, settingsScreen, pause, result);
  rootElement.appendChild(wrap);

  // ================= behaviour =================
  function fire(fn) {
    if (dead || typeof fn !== 'function') return;
    const t = now();
    if (t - lastFire < FIRE_DEBOUNCE) return;
    lastFire = t;
    fn();
  }
  const resultReady = () => now() - shownAt >= RESULT_INPUT_DELAY;

  function setMode(next) {
    mode = next;
    shownAt = now();
    lastFire = 0;
    held.clear();
    for (const k of down) held.add(k);
    setClass('m:title', title, 'tb-hide', next !== 'title');
    setClass('m:custom', custom, 'tb-hide', next !== 'customize');
    setClass('m:settings', settingsScreen, 'tb-hide', next !== 'settings');
    setClass('m:hud', hud, 'tb-hide', next !== 'hud' && next !== 'pause');
    setClass('m:dim', hud, 'tb-dimmed', next === 'pause');
    setClass('m:pause', pause, 'tb-hide', next !== 'pause');
    setClass('m:result', result, 'tb-hide', next !== 'result');
  }
  const setTouch = (on) => setClass('touch', wrap, 'tb-touch', !!on);
  function focus(node) { try { node.focus({ preventScroll: true }); } catch { /* focus is a nicety */ } }

  // ---- difficulty behaviour ----
  function renderDifficulty() {
    const d = difficultyById(curDiff);
    DIFFICULTIES.forEach((entry, i) => {
      const on = entry.id === d.id;
      setAttr(`d:${i}`, diffOpts[i], 'aria-checked', on ? 'true' : 'false');
      setAttr(`dt:${i}`, diffOpts[i], 'tabindex', on ? '0' : '-1');
    });
    setText('t:goal', goalText, `Stash loot on the boat and leave before the tide and the ${formatClock(d.runSeconds)} clock run out.`);
    setText('t:bestOn', bestLabel, `Best on ${d.label}`);
  }
  function chooseDifficulty(id) {
    if (dead || id === curDiff || !DIFFICULTIES.some((d) => d.id === id)) return;
    curDiff = id;
    renderDifficulty();
    setClass('t:best', bestLine, 'tb-hide', true); // the old best belongs to another difficulty
    if (typeof cb.difficulty !== 'function') return;
    choosing = true;
    try { cb.difficulty(id); } finally { choosing = false; }
  }

  // ---- customise behaviour ----
  function renderLook() {
    // The realistic body comes as it is: the rows that shape the built-in one stay usable (they
    // are kept for the Custom style) but are dimmed while they change nothing on screen.
    const fixed = look.style === 'realistic';
    for (const g of groups) {
      if (g.key !== 'style') setAttr(`cd:${g.key}`, g.el, 'data-idle', fixed ? 'true' : 'false');
      let label = '';
      g.list.forEach((entry, i) => {
        const on = entry.id === look[g.key];
        if (on) label = entry.label;
        setAttr(`c:${g.key}:${i}`, g.buttons[i], 'aria-checked', on ? 'true' : 'false');
        setAttr(`ct:${g.key}:${i}`, g.buttons[i], 'tabindex', on ? '0' : '-1');
      });
      setText(`cv:${g.key}`, g.current, label);
    }
  }
  function changed(next) {
    look = next;
    renderLook();
    if (typeof cb.change === 'function') cb.change({ ...look });
  }
  function choose(lookKey, id) {
    if (dead || look[lookKey] === id) return;
    const next = normaliseLook({ ...look, [lookKey]: id });
    if (next[lookKey] === id) changed(next);
  }
  function randomise() {
    if (dead) return;
    const pick = (g) => g.list[Math.floor(Math.random() * g.list.length) % g.list.length].id;
    const next = { ...look };
    for (const g of groups) next[g.key] = pick(g);
    if (LOOKS.style) next.style = 'custom';              // a random look is a look for the built-in body
    if (groups.every((g) => next[g.key] === look[g.key])) {
      const g = groups.find((x) => x.list.length > 1 && x.key !== 'style');
      if (g) next[g.key] = g.list[(g.list.findIndex((o) => o.id === look[g.key]) + 1) % g.list.length].id;
    }
    changed(normaliseLook(next));
  }
  const finish = () => fire(() => { if (typeof cb.done === 'function') cb.done({ ...look }); });

  // ---- settings behaviour ----
  function renderSettings() { for (const c of setControls) c.render(); }
  function changeSetting(sKey, value) {
    if (dead) return;
    const next = normaliseSettings({ ...settings, [sKey]: value });
    const same = next[sKey] === settings[sKey];
    settings = next;
    renderSettings(); // also snaps a slider back when its value was clamped
    if (!same && typeof cb.setChange === 'function') cb.setChange({ ...settings });
  }
  function resetSettings() {
    if (dead) return;
    settings = normaliseSettings(null);
    renderSettings();
    if (typeof cb.setChange === 'function') cb.setChange({ ...settings });
  }
  const finishSettings = () => fire(() => { if (typeof cb.setDone === 'function') cb.setDone({ ...settings }); });

  // A key held since the previous screen makes the browser click the newly focused button over
  // and over (Enter auto-repeat). Those clicks carry detail 0; a pointer click never does.
  const carried = (e) => held.size > 0 && !!e && e.detail === 0;
  const keyId = (e) => (e.key === 'Enter' ? 'enter' : e.key === ' ' || e.code === 'Space' ? 'space' : e.key === 'Escape' || e.key === 'Esc' ? 'esc' : '');

  listen(startBtn, 'click', (e) => { if (mode === 'title' && !carried(e)) fire(cb.start); });
  listen(customBtn, 'click', (e) => { if (mode === 'title' && !carried(e)) fire(cb.customize); });
  listen(settingsBtn, 'click', (e) => { if (mode === 'title' && !carried(e)) fire(cb.settings); });
  listen(resumeBtn, 'click', (e) => { if (mode === 'pause' && !carried(e)) fire(cb.resume); });
  listen(restartBtn, 'click', (e) => { if (mode === 'pause' && !carried(e)) fire(cb.restart); });
  listen(pauseSettingsBtn, 'click', (e) => { if (mode === 'pause' && !carried(e)) fire(cb.pauseSettings); });
  listen(quitBtn, 'click', (e) => { if (mode === 'pause' && !carried(e)) fire(cb.quit); });
  listen(againBtn, 'click', (e) => { if (mode === 'result' && !carried(e) && resultReady()) fire(cb.again); });
  listen(randomBtn, 'click', (e) => { if (mode === 'customize' && !carried(e)) randomise(); });
  listen(doneBtn, 'click', (e) => { if (mode === 'customize' && !carried(e)) finish(); });
  listen(resetBtn, 'click', (e) => { if (mode === 'settings' && !carried(e)) resetSettings(); });
  listen(setDoneBtn, 'click', (e) => { if (mode === 'settings' && !carried(e)) finishSettings(); });
  listen(win, 'keyup', (e) => { const id = keyId(e); if (id) { down.delete(id); held.delete(id); } });
  listen(win, 'blur', () => { down.clear(); held.clear(); });
  listen(win, 'keydown', (e) => {
    if (dead) return;
    const id = keyId(e);
    if (!id) return;
    down.add(id);
    if (e.repeat) return;
    held.delete(id); // a fresh press: the earlier one has ended even if its keyup never arrived
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (id === 'esc') {
      if (mode === 'customize') { if (e.preventDefault) e.preventDefault(); finish(); }
      else if (mode === 'settings') { if (e.preventDefault) e.preventDefault(); finishSettings(); }
      return;
    }
    if (mode === 'title') {
      // these buttons' own clicks open their screens; everywhere else Enter and Space start the run
      if (e.target && (e.target === customBtn || e.target === settingsBtn)) return;
      if (e.preventDefault) e.preventDefault();
      fire(cb.start);
    } else if (mode === 'result') {
      if (e.preventDefault) e.preventDefault();
      if (resultReady()) fire(cb.again);
    }
  });

  function showTitle({ best = 0, difficulty, onStart, onCustomize, onSettings, onDifficulty } = {}) {
    if (dead) return;
    cb.start = onStart;
    cb.customize = typeof onCustomize === 'function' ? onCustomize : null;
    cb.settings = typeof onSettings === 'function' ? onSettings : null;
    cb.difficulty = typeof onDifficulty === 'function' ? onDifficulty : null;
    setClass('t:custom', customBtn, 'tb-hide', !cb.customize);
    setClass('t:settings', settingsBtn, 'tb-hide', !cb.settings);
    const coarse = !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches);
    setTouch(coarse || cache.touch === true);
    curDiff = difficultyById(typeof difficulty === 'string' ? difficulty : difficulty && difficulty.id).id;
    renderDifficulty();
    const hasBest = best > 0;
    setClass('t:best', bestLine, 'tb-hide', !hasBest);
    if (hasBest) setText('t:bestNum', bestNum, formatValue(best));
    setMode('title');
    // re-shown from inside onDifficulty: the player is in the picker, so focus stays there
    focus(choosing ? diffOpts[DIFFICULTIES.findIndex((d) => d.id === curDiff)] || startBtn : startBtn);
  }

  function showCustomize({ look: initial, onChange, onDone } = {}) {
    if (dead) return;
    cb.change = onChange;
    cb.done = onDone;
    look = normaliseLook(initial);
    renderLook();
    setMode('customize');
    cBody.scrollTop = 0;
    const first = groups[0] && groups[0].buttons[groups[0].list.findIndex((o) => o.id === look[groups[0].key])];
    focus(first || doneBtn);
  }

  function showSettings({ settings: initial, onChange, onDone } = {}) {
    if (dead) return;
    cb.setChange = onChange;
    cb.setDone = onDone;
    settings = normaliseSettings(initial);
    renderSettings();
    setMode('settings');
    sBody.scrollTop = 0;
    focus((setControls[0] && setControls[0].focusEl) || setDoneBtn);
  }

  function showHUD() {
    if (dead) return;
    setMode('hud');
  }

  function showPause({ onResume, onRestart, onSettings, onQuit } = {}) {
    if (dead) return;
    cb.resume = typeof onResume === 'function' ? onResume : null;
    cb.restart = typeof onRestart === 'function' ? onRestart : null;
    cb.pauseSettings = typeof onSettings === 'function' ? onSettings : null;
    cb.quit = typeof onQuit === 'function' ? onQuit : null;
    setClass('p:resume', resumeBtn, 'tb-hide', !cb.resume);
    setClass('p:restart', restartBtn, 'tb-hide', !cb.restart);
    setClass('p:settings', pauseSettingsBtn, 'tb-hide', !cb.pauseSettings);
    setClass('p:quit', quitBtn, 'tb-hide', !cb.quit);
    setMode('pause');
    focus(cb.resume ? resumeBtn : cb.restart ? restartBtn : cb.pauseSettings ? pauseSettingsBtn : quitBtn);
  }

  // Version 3 callers pass `stashed` (loot on the boat), with `value` the loot still carried.
  // Version 2 callers pass only `value`, which then is the whole haul.
  function showResult({
    outcome, value = 0, count = 0, totalCount = 0, seconds = 0, best = 0, isBest = false, onRestart,
    kills, stashed, banked, difficultyLabel, scoreMult, score
  } = {}) {
    if (dead) return;
    cb.again = onRestart;
    const kind = own(OUTCOMES, outcome) ? outcome : 'left';
    const o = OUTCOMES[kind];
    const won = kind === 'extracted';
    const detailed = kills != null || stashed != null || scoreMult != null || score != null;
    const carriedVal = whole(value);
    const stashedVal = stashed == null ? null : whole(typeof stashed === 'object' ? stashed.value : stashed);
    const mult = Number.isFinite(scoreMult) && scoreMult > 0 ? scoreMult : 1;
    const k = whole(kills);
    let lootBanked;
    if (Number.isFinite(banked)) lootBanked = whole(banked);
    else if (stashedVal == null) lootBanked = won ? carriedVal : 0;
    else if (won) lootBanked = stashedVal;
    else if (Number.isFinite(score)) lootBanked = clamp(Math.round(score / mult) - k * KILL_SCORE, 0, stashedVal);
    else lootBanked = 0;
    const finalScore = Number.isFinite(score) ? whole(score) : whole((lootBanked + k * KILL_SCORE) * mult);

    setAttr('r:kind', result, 'data-outcome', kind);
    setText('r:head', resHead, o.head);
    setText('r:sub', resSub, o.sub);
    setClass('r:diffHide', resDiff, 'tb-hide', !difficultyLabel);
    if (difficultyLabel) setText('r:diff', resDiff, `${difficultyLabel} \u00b7 score ${formatMult(mult)}`);
    setText('r:banked', resBanked, formatValue(finalScore));

    setClass('r:brkHide', breakdown, 'tb-hide', !detailed);
    if (detailed) {
      setText('r:brkLoot', brkLoot, formatValue(lootBanked));
      setText('r:brkKillsLabel', brkKillsLabel, `KILLS \u00b7 ${k} \u00d7 ${KILL_SCORE}`);
      setText('r:brkKills', brkKills, `+${formatValue(k * KILL_SCORE)}`);
      setText('r:brkMultLabel', brkMultLabel, difficultyLabel ? `${difficultyLabel} MULTIPLIER` : 'MULTIPLIER');
      setText('r:brkMult', brkMult, formatMult(mult));
      setText('r:brkScore', brkScore, formatValue(finalScore));
    }

    let note;
    if (stashedVal == null) {
      if (won) note = lootBanked > 0 ? `${count} of ${totalCount} crates made it onto the boat.` : 'You got out, but with empty hands.';
      else if (carriedVal > 0) note = `Loot lost: ${formatValue(carriedVal)} went down with you. It only counts if you extract.`;
      else note = 'Nothing banked. You were carrying no loot.';
    } else {
      const parts = [];
      if (won) parts.push(lootBanked > 0 ? `${count} of ${totalCount} crates left the island with you.` : 'You got out, but with an empty boat.');
      if (carriedVal > 0) parts.push(`Loot lost: the ${formatValue(carriedVal)} you were still carrying was never stashed, so it does not count.`);
      if (!won) {
        if (stashedVal > 0 && lootBanked >= stashedVal) parts.push(`The ${formatValue(stashedVal)} stashed on the boat still counts.`);
        else if (stashedVal > 0 && lootBanked > 0) parts.push(`You missed the boat, so only ${formatValue(lootBanked)} of the ${formatValue(stashedVal)} stashed on it counts.`);
        else if (stashedVal > 0) parts.push(`You missed the boat, so the ${formatValue(stashedVal)} stashed on it does not count.`);
        else if (carriedVal === 0) parts.push('Nothing stashed and nothing carried.');
      }
      note = parts.join(' ');
    }
    setText('r:note', resNote, note);
    setText('r:crates', resCrates, `${count} / ${totalCount}`);
    setText('r:time', resTime, formatClock(Math.round(seconds)));
    setText('r:best', resBest, formatValue(best));
    setClass('r:new', newBest, 'tb-hide', !isBest);
    setMode('result');
    focus(againBtn);
  }

  const stripX = (bearing) => {
    let b = (Number(bearing) || 0) % (Math.PI * 2);
    if (b > Math.PI) b -= Math.PI * 2; else if (b < -Math.PI) b += Math.PI * 2;
    return b;
  };

  function update(v) {
    if (dead || !v) return;

    const secs = Math.max(0, Math.ceil(v.timeLeft));
    setText('clock', clock, formatClock(secs));
    setClass('urgent', clock, 'tb-urgent', secs <= URGENT_SECONDS);

    const tidePct = Math.round(clamp(v.t01, 0, 1) * 100);
    setProp('tide', tideFill, '--v', (tidePct / 100).toFixed(2));
    setText('tideNum', tideNum, `${tidePct}%`);

    const hpPct = Math.round(clamp(v.hp / (v.maxHp || 1), 0, 1) * 100);
    setProp('hp', hpFill, '--v', (hpPct / 100).toFixed(2));
    setText('hpNum', hpNum, String(v.hp > 0 ? Math.max(1, Math.round(v.hp)) : 0));
    setClass('hpLow', hpRow, 'tb-low', hpPct <= 30);

    const stPct = Math.round(clamp(v.stamina, 0, 1) * 100);
    setProp('st', stFill, '--v', (stPct / 100).toFixed(2));
    setClass('stLow', stRow, 'tb-low', stPct <= 15);

    setText('value', valueText, formatValue(v.value));
    setText('count', countText, `${v.count} ${v.count === 1 ? 'crate' : 'crates'}`);

    const hasStash = v.stashed != null;
    setClass('stashHide', stashRow, 'tb-hide', !hasStash);
    if (hasStash) setText('stash', stashText, formatValue(typeof v.stashed === 'object' ? v.stashed.value : v.stashed));

    const packPct = Math.round(clamp(v.weight, 0, 1) * 100);
    setProp('pack', packFill, '--v', (packPct / 100).toFixed(2));
    setText('packNum', packNum, `${packPct}%`);
    setClass('packHeavy', pack, 'tb-low', packPct >= 70);

    const charges = Math.round(v.empCharges) || 0;
    for (let i = 0; i < pips.length; i++) setClass('pip' + i, pips[i], 'tb-on', i < charges);
    setClass('empOut', emp, 'tb-spent', charges <= 0);

    const a = clamp(v.alert, 0, 1);
    const level = alertLevel(a);
    setAttr('alertLevel', alertBox, 'data-level', String(level));
    setText('alertText', alertText, ALERT_TEXT[level]);
    setProp('alertFill', alertFill, '--v', (Math.round(a * 20) / 20).toFixed(2));

    const hasFoes = v.sentries != null || v.kills != null;
    setClass('foesHide', foes, 'tb-hide', !hasFoes);
    if (hasFoes) {
      setText('foesAlive', foesAlive, String(whole(v.sentries)));
      setText('foesKills', foesKills, String(whole(v.kills)));
    }

    const diffLabel = v.difficultyLabel ? String(v.difficultyLabel) : '';
    setClass('badgeHide', badge, 'tb-hide', !diffLabel);
    if (diffLabel) setText('badge', badge, diffLabel);

    let deg = Math.round((v.bearing * 180 / Math.PI) / 3) * 3 % 360;
    if (deg > 180) deg -= 360; else if (deg <= -180) deg += 360;
    setProp('rot', needle, '--rot', `${deg}deg`);
    const here = v.distance <= CFG.EXTRACT.RADIUS;
    setText('dist', distText, here ? 'HERE' : `${Math.round(v.distance)} m`);
    setClass('here', compass, 'tb-here', here);

    // compass strip: the boat plus one pooled element per marker
    const list = Array.isArray(v.markers) ? v.markers : null;
    const shown = list ? list.length : 0;
    setClass('stripHide', strip, 'tb-hide', shown === 0);
    if (shown > 0) {
      const bb = stripX(v.bearing);
      setProp('boatX', stripBoat, '--x', (Math.round((50 + clamp(bb / STRIP_HALF, -1, 1) * 50) * 2) / 2).toString());
      setClass('boatEdge', stripBoat, 'tb-edge', Math.abs(bb) > STRIP_HALF);
      for (let i = 0; i < shown; i++) {
        let node = marks[i];
        if (!node) {
          node = el('span', 'tb-mark');
          marks[i] = node;
          track.appendChild(node);
          cache['mkHide' + i] = false;
        }
        const m = list[i] || {};
        const b = stripX(m.bearing);
        const tier = m.tier >= 1 && m.tier <= 3 ? Math.round(m.tier) : 1;
        const kind = m.kind === 'crate' ? 'crate' + tier : m.kind === 'ammo' || m.kind === 'med' ? m.kind : 'other';
        setClass('mkHide' + i, node, 'tb-hide', false);
        setAttr('mkKind' + i, node, 'data-kind', kind);
        setProp('mkX' + i, node, '--x', (Math.round((50 + clamp(b / STRIP_HALF, -1, 1) * 50) * 2) / 2).toString());
        setProp('mkO' + i, node, '--o', clamp(1 - (Number(m.distance) || 0) / MARK_FADE, 0.3, 1).toFixed(1));
        setClass('mkEdge' + i, node, 'tb-edge', Math.abs(b) > STRIP_HALF);
      }
    }
    for (let i = shown; i < marks.length; i++) setClass('mkHide' + i, marks[i], 'tb-hide', true);

    const touch = !!v.touch;
    setTouch(touch);

    // ammo, reload ring and the empty-magazine cue
    const hasGun = v.mag != null;
    setClass('ammoHide', ammo, 'tb-hide', !hasGun);
    let cueKind = 'none';
    if (hasGun) {
      const mag = whole(v.mag);
      const endless = v.reserve === Infinity;
      const reserve = endless ? Infinity : whole(v.reserve);
      const reload = clamp(Number(v.reloading) || 0, 0, 1);
      setText('mag', ammoMag, String(mag));
      setText('reserve', ammoRes, endless ? '\u221e' : String(reserve));
      setClass('reloading', ammo, 'tb-reloading', reload > 0);
      setProp('reloadP', ammoRing, '--p', (Math.round(reload * 50) / 50).toFixed(2));
      setText('ammoLabel', ammoLabel, reload > 0 ? 'RELOADING' : 'AMMO');
      setClass('ammoLow', ammo, 'tb-low', mag > 0 && mag <= LOW_MAG && reload === 0);
      setClass('ammoEmpty', ammo, 'tb-empty', mag === 0 && reload === 0);
      if (mag === 0 && reload === 0) cueKind = reserve > 0 ? 'reload' : 'empty';
    }
    setClass('cueHide', cue, 'tb-hide', cueKind === 'none');
    if (cueKind !== 'none') {
      setAttr('cueKind', cue, 'data-kind', cueKind);
      setText('cueText', cue, cueKind === 'empty' ? 'No ammo' : touch ? 'Tap RELOAD' : 'Press R to reload');
    }

    // crosshair
    const aiming = !!v.aiming;
    const fov = Number.isFinite(v.fov) ? clamp(v.fov, 20, 120) : SETTINGS.fov.default;
    const pxPerRad = ((win && win.innerHeight) || DEFAULT_VIEW_HEIGHT) / 2 / Math.tan(fov * Math.PI / 360);
    setProp('gap', cross, '--gap', `${crosshairGap(v.spread == null ? WEAPON.SPREAD_HIP : v.spread, aiming, pxPerRad)}px`);
    setClass('aiming', cross, 'tb-aiming', aiming);
    setClass('onTarget', cross, 'tb-on-target', !!v.onTarget);

    const p = v.prompt;
    const ex = clamp(v.extractProgress || 0, 0, 1);
    const showPrompt = !!p || ex > 0;
    setClass('promptHide', prompt, 'tb-hide', !showPrompt);
    if (showPrompt) {
      let txt = p ? String(p.text == null ? '' : p.text) : 'Extracting';
      const keyMatch = /^(?:Hold|Press|Tap)\s+([A-Z])\b/.exec(txt);
      setText('promptKey', ringKey, keyMatch ? keyMatch[1] : 'E'); // vehicles use F
      if (touch) txt = txt.replace(/^(Hold|Press|Tap)\s+[A-Z]\b/, '$1');
      const prog = Math.round(clamp(Math.max(p ? Number(p.progress) || 0 : 0, ex), 0, 1) * 100);
      setText('promptText', promptText, txt);
      setProp('promptProg', ring, '--p', (prog / 100).toFixed(2));
      setClass('promptEx', prompt, 'tb-extract', ex > 0);
    }

    const water = v.waterDepth > CFG.DROWN_DEPTH ? 'drown' : v.swimming ? 'swim' : 'none';
    if (cache.water !== water) {
      cache.water = water;
      warn.classList.toggle('tb-hide', water === 'none');
      if (water !== 'none') {
        warn.setAttribute('data-kind', water);
        warn.textContent = water === 'drown' ? 'DROWNING: get to higher ground' : 'SWIMMING: slow and noisy';
      }
    }
  }

  function flash(kind) {
    if (dead) return;
    const node = flashes[kind];
    if (!node) return;
    node.classList.remove('tb-go');
    void node.offsetWidth; // restart the CSS animation
    node.classList.add('tb-go');
    if (flashTimers[kind]) { clearTimeout(flashTimers[kind]); timers.delete(flashTimers[kind]); }
    flashTimers[kind] = later(() => { flashTimers[kind] = 0; node.classList.remove('tb-go'); }, FLASH_MS[kind]);
  }

  /** Crosshair feedback for a shot that landed: 'hit', 'weak' (the eye) or 'kill'. */
  function hitmarker(kind) {
    if (dead || !own(HIT_MS, kind)) return;
    hitmark.classList.remove('tb-go');
    hitmark.setAttribute('data-kind', kind);
    void hitmark.offsetWidth; // restart the CSS animation
    hitmark.classList.add('tb-go');
    if (hitTimer) { clearTimeout(hitTimer); timers.delete(hitTimer); }
    hitTimer = later(() => { hitTimer = 0; hitmark.classList.remove('tb-go'); }, HIT_MS[kind]);
  }

  function removeToast(node) {
    const i = liveToasts.indexOf(node);
    if (i >= 0) liveToasts.splice(i, 1);
    node.remove();
  }

  function toast(text) {
    if (dead || text == null || text === '') return;
    const node = el('div', 'tb-toast', String(text));
    toasts.appendChild(node);
    liveToasts.push(node);
    while (liveToasts.length > MAX_TOASTS) removeToast(liveToasts[0]);
    later(() => {
      node.classList.add('tb-out');
      later(() => removeToast(node), TOAST_FADE_MS);
    }, TOAST_MS);
  }

  function setMuted(on) {
    if (dead) return;
    setClass('muted', mutedBadge, 'tb-hide', !on);
  }

  function dispose() {
    if (dead) return;
    dead = true;
    for (const [target, type, fn] of listeners) target.removeEventListener(type, fn);
    listeners.length = 0;
    for (const id of timers) clearTimeout(id);
    timers.clear();
    liveToasts.length = 0;
    for (const k of Object.keys(cb)) cb[k] = null;
    down.clear();
    held.clear();
    wrap.remove();
  }

  return { showTitle, showCustomize, showSettings, showHUD, showPause, showResult, update, flash, hitmarker, toast, setMuted, dispose };
}
