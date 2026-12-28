// Tidebreak audio: every sound is synthesised with the Web Audio API. No files.
// Importing in Node is safe; every method is a no-op until unlock() succeeds.

import { WEAPON } from './config.js';
import { clamp } from './util.js';

const MASTER_LEVEL = 0.8;     // master gain until setVolume says otherwise
const SMOOTH = 0.35;          // seconds, ambient parameter smoothing
const MUTE_SMOOTH = 0.03;
const STEP_GAP = 0.12;        // seconds between footsteps, so they cannot stack
// Minimum seconds between two plays of the same animal sound, so a startled flock cannot stack.
const ANIMAL_GAP = { gulls: 2.5, flutter: 0.6, hooves: 0.8, scuttle: 0.35, splashSmall: 0.25 };
// Minimum seconds between two plays of the same gun sound. A held trigger can never stack shots,
// and the margin under the fire interval keeps frame-time jitter from swallowing a real one.
const GUN_GAP = { shot: WEAPON.FIRE_INTERVAL * 0.8, dry: 0.1, hit: 0.03, hitWeak: 0.03 };
const MAX_VOICES = 28;
const INSECT_FROM = 0.5;      // tide at which the evening insects start to fade in
const INSECT_SPAN = 0.35;     // ...and how much further until they are at full level
const INSECT_LEVEL = 0.12;    // narrow-band, so this is far quieter than it reads
const OPEN_HZ = 18000;        // muffle filter when not swimming
const SWIM_HZ = 520;

export function createAudio() {
  let ctx = null;
  let disposed = false;
  let muted = false;
  let volume = MASTER_LEVEL;
  let voices = 0;
  let lastStep = -1;
  const lastAnimal = Object.create(null);
  const lastGun = Object.create(null);
  let noiseBuf = null;
  let n = null;               // long-lived nodes
  const loops = [];           // sources to stop on dispose
  let amb = { key: '' };

  const nowT = () => ctx.currentTime;

  function makeNoise() {
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function gainNode(value) { const g = ctx.createGain(); g.gain.value = value; return g; }
  function filterNode(type, freq, q) {
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; if (q != null) f.Q.value = q;
    return f;
  }
  function loopOsc(type, freq) {
    const o = ctx.createOscillator();
    o.type = type; o.frequency.value = freq; o.start();
    loops.push(o);
    return o;
  }
  function loopNoise() {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf; s.loop = true; s.start();
    loops.push(s);
    return s;
  }

  function build() {
    noiseBuf = makeNoise();

    // mix -> muffle (swimming) -> limiter -> master -> speakers
    const master = gainNode(muted ? 0 : volume);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12; limiter.knee.value = 6; limiter.ratio.value = 14;
    limiter.attack.value = 0.003; limiter.release.value = 0.2;
    const muffle = filterNode('lowpass', OPEN_HZ, 0.3);
    const mix = gainNode(1);
    mix.connect(muffle); muffle.connect(limiter); limiter.connect(master); master.connect(ctx.destination);

    // sea: low rumbling noise with a slow swell
    const sea = gainNode(0);
    const seaFilter = filterNode('lowpass', 420, 0.4);
    loopNoise().connect(seaFilter); seaFilter.connect(sea); sea.connect(mix);
    const swell = gainNode(0);
    loopOsc('sine', 0.13).connect(swell); swell.connect(sea.gain);

    // wind: band-passed noise whose pitch wanders
    const wind = gainNode(0);
    const windFilter = filterNode('bandpass', 850, 0.7);
    loopNoise().connect(windFilter); windFilter.connect(wind); wind.connect(mix);
    const gust = gainNode(260);
    loopOsc('sine', 0.07).connect(gust); gust.connect(windFilter.frequency);

    // tension drone: two detuned voices through a low-pass, with a tremolo that quickens
    const drone = gainNode(0);
    const droneFilter = filterNode('lowpass', 160, 1.2);
    const droneA = loopOsc('sawtooth', 55);
    const droneB = loopOsc('triangle', 82.5);
    droneB.detune.value = 9;
    const droneBGain = gainNode(0.6);
    droneA.connect(droneFilter); droneB.connect(droneBGain); droneBGain.connect(droneFilter);
    droneFilter.connect(drone); drone.connect(mix);
    const tremolo = gainNode(0);
    const tremoloOsc = loopOsc('sine', 2);
    tremoloOsc.connect(tremolo); tremolo.connect(drone.gain);

    // evening insects: a narrow band of hiss plus a faint high tone, chopped into chirps that
    // come and go in slow phrases
    const insects = gainNode(0);
    const chirp = gainNode(0.5);
    const chirpDepth = gainNode(0.5);
    loopOsc('sine', 17).connect(chirpDepth); chirpDepth.connect(chirp.gain);
    const phrase = gainNode(0.6);
    const phraseDepth = gainNode(0.4);
    loopOsc('sine', 0.45).connect(phraseDepth); phraseDepth.connect(phrase.gain);
    const insectFilter = filterNode('bandpass', 4600, 9);
    loopNoise().connect(insectFilter); insectFilter.connect(chirp);
    const insectTone = gainNode(0.1);
    loopOsc('sine', 4150).connect(insectTone); insectTone.connect(chirp);
    chirp.connect(phrase); phrase.connect(insects); insects.connect(mix);

    n = { master, limiter, muffle, mix, sea, swell, wind, drone, droneFilter, droneA, droneB, tremolo, tremoloOsc, insects };
    amb = { key: '' };
  }

  function unlock() {
    if (disposed) return;
    if (!ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (typeof AC !== 'function') return;
      try {
        ctx = new AC();
        build();
      } catch {
        try { if (ctx && ctx.close) ctx.close(); } catch { /* nothing to close */ }
        ctx = null; n = null;
        return;
      }
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch { /* stays suspended until the next gesture */ }
    }
  }

  // ---------- one-shot building blocks ----------
  function envelope(g, t, dur, vol, attack) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }
  function finish(src, t, dur, tail) {
    voices++;
    src.onended = () => { voices--; try { tail.disconnect(); } catch { /* already gone */ } };
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  /** Oscillator voice. f2 glides the pitch; lp adds a low-pass. */
  function tone(out, t, { type = 'sine', f, f2, dur, vol, attack = 0.005, lp, detune = 0 }) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    if (detune) o.detune.value = detune;
    const g = ctx.createGain();
    envelope(g, t, dur, vol, attack);
    if (lp) { const fl = filterNode('lowpass', lp, 0.7); o.connect(fl); fl.connect(g); } else o.connect(g);
    g.connect(out);
    finish(o, t, dur, g);
  }

  /** Filtered noise burst. f2 sweeps the filter. */
  function noise(out, t, { type = 'lowpass', f, f2, q = 0.7, dur, vol, attack = 0.004 }) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    const fl = filterNode(type, f, q);
    fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = ctx.createGain();
    envelope(g, t, dur, vol, attack);
    s.connect(fl); fl.connect(g); g.connect(out);
    finish(s, t, dur, g);
  }

  const jitter = (amount) => 1 + (Math.random() * 2 - 1) * amount;

  /** Rising three-note chime; `rich` 1..3 adds harmonics, shimmer and tail. */
  function chime(out, t, notes, rich) {
    const gap = 0.075;
    notes.forEach((f, i) => {
      const at = t + i * gap;
      const dur = 0.22 + rich * 0.12 + (i === notes.length - 1 ? 0.15 * rich : 0);
      tone(out, at, { type: rich === 1 ? 'sine' : 'triangle', f, dur, vol: 0.13 });
      if (rich >= 2) tone(out, at, { type: 'sine', f: f * 2, dur: dur * 0.9, vol: 0.05 });
      if (rich >= 3) {
        tone(out, at, { type: 'sine', f: f * 1.5, dur, vol: 0.05 });
        tone(out, at, { type: 'triangle', f: f * 0.5, dur: dur * 1.1, vol: 0.07 });
      }
    });
    if (rich >= 3) {
      const at = t + notes.length * gap;
      tone(out, at, { type: 'sine', f: notes[0] * 4, dur: 0.7, vol: 0.05 });
      tone(out, at + 0.05, { type: 'sine', f: notes[2] * 2, dur: 0.8, vol: 0.04 });
      noise(out, at, { type: 'highpass', f: 6000, dur: 0.35, vol: 0.02 });
    }
  }

  const SOUNDS = {
    step(out, t) {
      noise(out, t, { f: 380 * jitter(0.15), dur: 0.09, vol: 0.09 });
      tone(out, t, { f: 95 * jitter(0.1), f2: 60, dur: 0.07, vol: 0.07 });
    },
    stepWater(out, t) {
      noise(out, t, { type: 'bandpass', f: 1700 * jitter(0.2), f2: 600, q: 0.9, dur: 0.2, vol: 0.1, attack: 0.012 });
      noise(out, t + 0.03, { f: 520, dur: 0.16, vol: 0.06, attack: 0.02 });
    },
    jump(out, t) {
      tone(out, t, { f: 210, f2: 430, dur: 0.14, vol: 0.07 });
      noise(out, t, { type: 'bandpass', f: 900, dur: 0.1, vol: 0.03 });
    },
    land(out, t) {
      tone(out, t, { f: 120, f2: 48, dur: 0.17, vol: 0.16 });
      noise(out, t, { f: 260, dur: 0.11, vol: 0.09 });
    },
    hurt(out, t) {
      tone(out, t, { type: 'sawtooth', f: 240, f2: 85, dur: 0.26, vol: 0.14, lp: 1100 });
      noise(out, t, { type: 'bandpass', f: 1400, dur: 0.12, vol: 0.09 });
    },
    splash(out, t) {
      noise(out, t, { type: 'bandpass', f: 2600, f2: 420, q: 0.6, dur: 0.55, vol: 0.15, attack: 0.01 });
      noise(out, t, { f: 300, dur: 0.4, vol: 0.1, attack: 0.02 });
    },
    open(out, t) {
      tone(out, t, { type: 'square', f: 310, dur: 0.045, vol: 0.04, lp: 1800 });
      tone(out, t + 0.07, { type: 'square', f: 465, dur: 0.06, vol: 0.04, lp: 1800 });
      noise(out, t, { type: 'bandpass', f: 2200, dur: 0.05, vol: 0.03 });
    },
    pickup1(out, t) { chime(out, t, [523.25, 659.25, 783.99], 1); },
    pickup2(out, t) { chime(out, t, [587.33, 739.99, 880.0], 2); },
    pickup3(out, t) { chime(out, t, [659.25, 830.61, 987.77], 3); },
    lost(out, t) {
      tone(out, t, { f: 330, f2: 110, dur: 0.42, vol: 0.1 });
      noise(out, t + 0.05, { type: 'bandpass', f: 700, f2: 250, dur: 0.4, vol: 0.05, attack: 0.03 });
    },
    suspicious(out, t) {
      tone(out, t, { type: 'triangle', f: 500, f2: 680, dur: 0.2, vol: 0.09, attack: 0.02 });
    },
    spotted(out, t) {
      tone(out, t, { type: 'square', f: 880, dur: 0.1, vol: 0.09, lp: 3200, attack: 0.002 });
      tone(out, t + 0.1, { type: 'square', f: 1244.5, dur: 0.26, vol: 0.1, lp: 3600, attack: 0.002 });
      tone(out, t + 0.1, { type: 'sawtooth', f: 622.25, dur: 0.22, vol: 0.05, lp: 2400 });
    },
    zap(out, t) {
      tone(out, t, { type: 'sawtooth', f: 138, dur: 0.3, vol: 0.13, attack: 0.002 });
      tone(out, t, { type: 'square', f: 147, dur: 0.3, vol: 0.08, attack: 0.002 });
      noise(out, t, { type: 'highpass', f: 3200, dur: 0.22, vol: 0.08, attack: 0.002 });
    },
    shorted(out, t) {
      for (let i = 0; i < 4; i++) noise(out, t + i * 0.09 * jitter(0.3), { type: 'highpass', f: 4200, dur: 0.06, vol: 0.09, attack: 0.002 });
      tone(out, t, { type: 'sawtooth', f: 620, f2: 55, dur: 0.7, vol: 0.09, lp: 1600 });
    },
    emp(out, t) {
      noise(out, t, { f: 140, f2: 1500, dur: 0.35, vol: 0.2, attack: 0.05 });
      noise(out, t + 0.3, { f: 1500, f2: 90, dur: 0.7, vol: 0.16, attack: 0.02 });
      tone(out, t, { f: 90, f2: 32, dur: 0.9, vol: 0.2, attack: 0.03 });
    },
    extractStart(out, t) {
      tone(out, t, { type: 'triangle', f: 330, f2: 660, dur: 0.5, vol: 0.07, attack: 0.08 });
    },
    extractDone(out, t) {
      tone(out, t, { type: 'triangle', f: 783.99, dur: 0.25, vol: 0.1 });
      tone(out, t + 0.12, { type: 'triangle', f: 1046.5, dur: 0.5, vol: 0.11 });
      tone(out, t + 0.12, { f: 2093, dur: 0.4, vol: 0.03 });
    },
    win(out, t) {
      // C major add 9, gently rolled
      [130.81, 261.63, 329.63, 392.0, 587.33].forEach((f, i) => {
        tone(out, t + i * 0.07, { type: 'triangle', f, dur: 2.0, vol: 0.075, attack: 0.06 });
        tone(out, t + i * 0.07, { f: f * 2, dur: 1.6, vol: 0.02, attack: 0.08, detune: 5 });
      });
    },
    lose(out, t) {
      tone(out, t, { type: 'sawtooth', f: 392, f2: 98, dur: 1.2, vol: 0.1, lp: 900, attack: 0.02 });
      tone(out, t, { type: 'triangle', f: 329.63, f2: 82.4, dur: 1.2, vol: 0.08, attack: 0.02 });
    },
    ui(out, t) {
      tone(out, t, { f: 660, dur: 0.06, vol: 0.06, attack: 0.002 });
    },
    tick(out, t) {
      tone(out, t, { f: 1000, dur: 0.04, vol: 0.045, attack: 0.001 });
    },
    // ---- animals ----
    gulls(out, t) {
      // two or three overlapping cries, each a quick rise and a longer falling wail
      const cries = Math.random() < 0.5 ? 2 : 3;
      for (let i = 0; i < cries; i++) {
        const at = t + i * 0.24 * jitter(0.25);
        const top = 1500 * jitter(0.12);
        const vol = 0.05 * (1 - i * 0.22);
        tone(out, at, { type: 'sawtooth', f: top * 0.62, f2: top, dur: 0.09, vol: vol * 0.8, lp: 3200, attack: 0.02 });
        tone(out, at + 0.08, { type: 'sawtooth', f: top, f2: top * 0.58, dur: 0.34, vol, lp: 3000, attack: 0.02 });
      }
    },
    flutter(out, t) {
      // a burst of wing beats that speeds up and thins out as the bird gets away
      let at = t;
      for (let i = 0; i < 7; i++) {
        noise(out, at, { type: 'bandpass', f: 1500 * jitter(0.2), f2: 700, q: 0.8, dur: 0.05, vol: 0.07 * (1 - i / 9), attack: 0.006 });
        at += 0.075 - i * 0.005;
      }
    },
    hooves(out, t) {
      // a short canter (paired thuds) fading into the distance
      for (let i = 0; i < 6; i++) {
        const at = t + Math.floor(i / 2) * 0.3 + (i % 2) * 0.11;
        const fade = 1 - i / 7;
        tone(out, at, { f: 105 * jitter(0.08), f2: 52, dur: 0.1, vol: 0.085 * fade, attack: 0.004 });
        if (i % 2 === 0) noise(out, at, { f: 300, dur: 0.07, vol: 0.04 * fade });
      }
    },
    scuttle(out, t) {
      // tiny rapid clicks: claws on rock
      for (let i = 0; i < 8; i++) {
        noise(out, t + i * 0.034 * jitter(0.3), { type: 'bandpass', f: 4300 * jitter(0.15), q: 2.5, dur: 0.018, vol: 0.04, attack: 0.001 });
      }
    },
    splashSmall(out, t) {
      tone(out, t, { f: 480, f2: 900, dur: 0.06, vol: 0.035, attack: 0.003 });
      noise(out, t + 0.01, { type: 'bandpass', f: 3200, f2: 900, q: 0.7, dur: 0.22, vol: 0.07, attack: 0.008 });
    },
    // ---- the pulse pistol ----
    shot(out, t) {
      // a falling pulse, a crack and a low thump, then a short soft tail; low-passed so rapid fire is not harsh
      const p = jitter(0.05);
      tone(out, t, { type: 'square', f: 900 * p, f2: 150, dur: 0.085, vol: 0.085, lp: 2600, attack: 0.001 });
      noise(out, t, { type: 'bandpass', f: 1900, f2: 520, q: 0.8, dur: 0.065, vol: 0.085, attack: 0.001 });
      tone(out, t, { f: 155 * p, f2: 55, dur: 0.12, vol: 0.12, attack: 0.002 });
      noise(out, t + 0.03, { f: 900, f2: 300, dur: 0.2, vol: 0.022, attack: 0.02 });
    },
    dry(out, t) {
      noise(out, t, { type: 'bandpass', f: 3200, q: 3, dur: 0.025, vol: 0.06, attack: 0.001 });
      tone(out, t, { type: 'square', f: 190, dur: 0.03, vol: 0.03, lp: 1200, attack: 0.001 });
    },
    reloadStart(out, t) {
      // catch click, then the spent cell sliding out
      noise(out, t, { type: 'highpass', f: 2500, dur: 0.035, vol: 0.06, attack: 0.001 });
      tone(out, t + 0.03, { type: 'triangle', f: 520, f2: 250, dur: 0.13, vol: 0.05, attack: 0.01 });
      noise(out, t + 0.03, { type: 'bandpass', f: 950, f2: 400, q: 1.2, dur: 0.14, vol: 0.04, attack: 0.015 });
    },
    reloadDone(out, t) {
      // two-part clack: the cell seats, the slide locks, and the charge comes up
      noise(out, t, { type: 'bandpass', f: 1500, q: 1.5, dur: 0.045, vol: 0.1, attack: 0.001 });
      tone(out, t, { f: 170, f2: 105, dur: 0.05, vol: 0.08, attack: 0.001 });
      noise(out, t + 0.09, { type: 'bandpass', f: 2700, q: 1.5, dur: 0.04, vol: 0.11, attack: 0.001 });
      tone(out, t + 0.09, { type: 'square', f: 245, f2: 180, dur: 0.05, vol: 0.05, lp: 2000, attack: 0.001 });
      tone(out, t + 0.11, { f: 620, f2: 1240, dur: 0.14, vol: 0.035, attack: 0.02 });
    },
    hit(out, t) {
      tone(out, t, { type: 'triangle', f: 1400, dur: 0.035, vol: 0.06, attack: 0.001 });
      noise(out, t, { type: 'highpass', f: 5000, dur: 0.02, vol: 0.03, attack: 0.001 });
    },
    hitWeak(out, t) {
      tone(out, t, { f: 2100, dur: 0.12, vol: 0.075, attack: 0.001 });
      tone(out, t, { f: 3150, dur: 0.09, vol: 0.035, attack: 0.001 });
      noise(out, t, { type: 'highpass', f: 6000, dur: 0.025, vol: 0.03, attack: 0.001 });
    },
    destroy(out, t) {
      // a crunchy burst falling in pitch, with a few sparks after it
      noise(out, t, { f: 3200, f2: 180, dur: 0.5, vol: 0.17, attack: 0.002 });
      tone(out, t, { type: 'sawtooth', f: 420, f2: 45, dur: 0.55, vol: 0.11, lp: 1400, attack: 0.002 });
      tone(out, t, { type: 'square', f: 95, f2: 38, dur: 0.4, vol: 0.1, lp: 600, attack: 0.002 });
      for (let i = 0; i < 3; i++) noise(out, t + 0.12 + i * 0.1 * jitter(0.3), { type: 'highpass', f: 4500, dur: 0.045, vol: 0.06, attack: 0.002 });
    },
    respawn(out, t) {
      // a distant descending whine: something arriving out of sight
      tone(out, t, { type: 'sawtooth', f: 1300, f2: 260, dur: 1.1, vol: 0.035, lp: 1500, attack: 0.15 });
      tone(out, t, { f: 1950, f2: 390, dur: 1.1, vol: 0.02, attack: 0.2 });
      noise(out, t, { type: 'bandpass', f: 2400, f2: 600, q: 1.5, dur: 1.0, vol: 0.015, attack: 0.2 });
    },
    ammo(out, t) {
      tone(out, t, { type: 'triangle', f: 1250, dur: 0.05, vol: 0.06, attack: 0.001 });
      tone(out, t + 0.06, { type: 'triangle', f: 1660, dur: 0.07, vol: 0.06, attack: 0.001 });
      noise(out, t, { type: 'bandpass', f: 3800, q: 2, dur: 0.04, vol: 0.04, attack: 0.001 });
    },
    heal(out, t) {
      tone(out, t, { f: 392, f2: 523.25, dur: 0.3, vol: 0.07, attack: 0.04 });
      tone(out, t + 0.12, { f: 659.25, dur: 0.4, vol: 0.06, attack: 0.04 });
      tone(out, t, { type: 'triangle', f: 196, dur: 0.45, vol: 0.04, attack: 0.06 });
    },
    stash(out, t) {
      // coins dropping into the hold over a warm chord
      [1318.5, 1568, 2093, 1760].forEach((f, i) => tone(out, t + i * 0.05, { f: f * jitter(0.01), dur: 0.12, vol: 0.05, attack: 0.001 }));
      tone(out, t, { type: 'triangle', f: 392, dur: 0.5, vol: 0.07, attack: 0.02 });
      tone(out, t + 0.1, { type: 'triangle', f: 523.25, dur: 0.5, vol: 0.06, attack: 0.02 });
    },
    bolt(out, t) {
      // an incoming energy whoosh that swells as it arrives
      noise(out, t, { type: 'bandpass', f: 400, f2: 2600, q: 1.2, dur: 0.38, vol: 0.09, attack: 0.22 });
      tone(out, t, { type: 'sawtooth', f: 180, f2: 520, dur: 0.38, vol: 0.05, lp: 1800, attack: 0.24 });
    }
  };

  function play(name, opts) {
    if (!ctx || disposed) return;
    if (!Object.prototype.hasOwnProperty.call(SOUNDS, name)) return;
    if (voices >= MAX_VOICES) return;
    const t = nowT();
    if (name === 'step' || name === 'stepWater') {
      if (lastStep >= 0 && t - lastStep < STEP_GAP) return;
      lastStep = t;
    } else if (Object.prototype.hasOwnProperty.call(ANIMAL_GAP, name)) {
      if (lastAnimal[name] != null && t - lastAnimal[name] < ANIMAL_GAP[name]) return;
      lastAnimal[name] = t;
    } else if (Object.prototype.hasOwnProperty.call(GUN_GAP, name)) {
      if (lastGun[name] != null && t - lastGun[name] < GUN_GAP[name]) return;
      lastGun[name] = t;
    }
    const volume = clamp(opts && typeof opts.volume === 'number' ? opts.volume : 1, 0, 2);
    if (volume <= 0) return;
    try {
      const out = ctx.createGain();
      out.gain.value = volume;
      out.connect(n.mix);
      SOUNDS[name](out, t + 0.005);
    } catch { /* a failed sound must never break the game loop */ }
  }

  function setAmbient({ alert = 0, tide = 0, swimming = false, running = false } = {}) {
    if (!ctx || disposed) return;
    const a = Math.round(clamp(alert, 0, 1) * 50) / 50;
    const td = Math.round(clamp(tide, 0, 1) * 100) / 100;
    const key = `${running ? 1 : 0}|${swimming ? 1 : 0}|${a}|${td}`;
    if (key === amb.key) return;
    amb = { key };
    const t = nowT();
    const to = (param, value, tc = SMOOTH) => param.setTargetAtTime(value, t, tc);

    const seaLevel = running ? 0.05 + 0.13 * td : 0;
    const droneLevel = running && a > 0.04 ? 0.02 + 0.1 * a : 0;
    to(n.sea.gain, seaLevel);
    to(n.swell.gain, seaLevel * 0.35);
    to(n.wind.gain, running ? 0.015 + 0.05 * td : 0);
    to(n.drone.gain, droneLevel);
    to(n.tremolo.gain, droneLevel * 0.45 * a);
    to(n.droneA.frequency, 55 * (1 + 0.34 * a));
    to(n.droneB.frequency, 82.5 * (1 + 0.34 * a));
    to(n.droneFilter.frequency, 160 + 420 * a);
    to(n.tremoloOsc.frequency, 2 + 5 * a);
    const dusk = clamp((td - INSECT_FROM) / INSECT_SPAN, 0, 1);
    to(n.insects.gain, running ? INSECT_LEVEL * dusk * dusk * (swimming ? 0.25 : 1) : 0, SMOOTH * 2);
    to(n.muffle.frequency, swimming ? SWIM_HZ : OPEN_HZ, 0.12);
  }

  function setMuted(on) {
    muted = !!on;
    if (!ctx || disposed) return;
    n.master.gain.setTargetAtTime(muted ? 0 : volume, nowT(), MUTE_SMOOTH);
  }

  /** Master volume, 0..1. While muted it is remembered and applied on unmute. */
  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    volume = clamp(value, 0, 1);
    if (!ctx || disposed) return;
    n.master.gain.setTargetAtTime(muted ? 0 : volume, nowT(), MUTE_SMOOTH);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (!ctx) return;
    for (const src of loops) { try { src.stop(); } catch { /* never started */ } }
    loops.length = 0;
    try { const p = ctx.close(); if (p && p.catch) p.catch(() => {}); } catch { /* already closed */ }
    ctx = null;
    n = null;
  }

  return {
    unlock, play, setAmbient, setMuted, setVolume, dispose,
    get muted() { return muted; },
    get volume() { return volume; },
    /** The long-lived nodes (master, sea, wind, drone...) or null before unlock. For tests and debugging. */
    get nodes() { return n; }
  };
}
