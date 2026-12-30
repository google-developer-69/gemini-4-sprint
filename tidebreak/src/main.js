// Browser entry: renderer, the menu and play states, saved choices, and the wiring from game
// events to sound and interface.
import * as THREE from 'three';
import { CFG, normaliseLook, normaliseSettings, difficultyById, DEFAULT_DIFFICULTY } from './config.js';
import { createRun } from './run.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';
import { createCharacter } from './character.js';
import { createRadio } from './radio.js';
import { createPost } from './post.js';
import { useAvatar, loadAvatar, avatarState } from './avatar.js';

const KEY = { best: 'tidebreak.best', look: 'tidebreak.look', settings: 'tidebreak.settings', difficulty: 'tidebreak.difficulty' };
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ } }
};

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// Tone mapping is set by post.js (a curve that leaves ordinary colours as they are).
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 900);
const input = createInput(canvas);
const ui = createUI(document.getElementById('ui'));
const audio = createAudio();
// Owns tone mapping and the screen passes; 'low' is a plain render.
const post = createPost({ renderer, scene, camera, quality: 'high' });
const radio = createRadio();

// The Gemini radio operator's debrief sits in the result panel, above the buttons.
const radioBox = document.createElement('div');
radioBox.className = 'tb-radio tb-hide';
radioBox.setAttribute('aria-live', 'polite');
const radioLabel = document.createElement('span');
radioLabel.className = 'tb-label tb-radio-label';
const radioText = document.createElement('p');
radioText.className = 'tb-radio-text';
radioBox.append(radioLabel, radioText);
{
  const panel = document.querySelector('#ui .tb-result-panel');
  const buttons = panel && panel.querySelector('.tb-btn-row');
  if (panel) panel.insertBefore(radioBox, buttons || null);
}
let radioAsk = 0; // only the newest request may write into the box

// A new island every day; ?seed=123 pins one.
const params = new URLSearchParams(location.search);
const today = new Date();
const dailySeed = today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate();
const seed = Number(params.get('seed')) || dailySeed;
// ?nolock=1 keeps the run going without pointer lock (automated play-tests cannot grant it).
const needLock = params.get('nolock') !== '1';
if (!needLock) canvas.dataset.assumeLock = '1';

// Stand-in "player" far out at sea so sentries and animals carry on peacefully behind the menus.
const nobody = {
  position: new THREE.Vector3(0, -50, 9999), velocity: new THREE.Vector3(), yaw: 0, camYaw: 0,
  hp: 1, alive: true, stamina: 1, crouching: true, grounded: true, swimming: false,
  waterDepth: 0, noise: 0, carryWeight: 0, damage() {}
};

let state = 'boot'; // title | customize | settings | playing | paused | result
let look = normaliseLook(store.get(KEY.look, null));
let settings = normaliseSettings(store.get(KEY.settings, null));
let difficulty = difficultyById(store.get(KEY.difficulty, DEFAULT_DIFFICULTY));
// The realistic body is a download; a character wears the built-in one until it arrives.
const realistic = () => look.style === 'realistic';
if (realistic()) loadAvatar();
let built = { look: null, difficulty: null }; // what the current run was built with
let preview = null;     // the character shown on the customise screen
let settingsFrom = 'title';
let run = null;
let orbit = 0;
let lockGrace = 0;
let lastTick = -1;
let muted = false;
let pausedAt = 0;      // so the Escape that closes Settings does not also resume the run

const bestKey = (id) => `${KEY.best}.${id}`;
function readBest(id) {
  const value = Number(store.get(bestKey(id), 0)) || 0;
  // Scores from before difficulty levels existed belong to Normal.
  if (!value && id === DEFAULT_DIFFICULTY) return Number(store.get(KEY.best, 0)) || 0;
  return value;
}

/* ---------- settings ---------- */
function applySettings() {
  input.setOptions({ sensitivity: settings.sensitivity, invertY: settings.invertY, aimToggle: settings.aimToggle });
  if (audio.setVolume) audio.setVolume(settings.volume);
  const dpr = window.devicePixelRatio || 1;
  const cap = { low: 0.75, medium: 1.25, high: 1.75 }[settings.quality];
  renderer.setPixelRatio(settings.quality === 'low' ? Math.min(dpr, 1) * cap : Math.min(dpr, cap));
  // Low quality drops the shadow pass, the single most expensive thing on integrated graphics.
  post.setQuality(settings.quality);
  const shadows = settings.quality !== 'low';
  scene.traverse((o) => { if (o.isDirectionalLight && o.shadow && o.shadow.mapSize.x >= 1024) o.castShadow = shadows; });
  if (state !== 'customize' && state !== 'playing' && state !== 'paused') { camera.fov = settings.fov; camera.updateProjectionMatrix(); }
  if (run) run.applySettings(settings);
  resize();
}

/* ---------- game events to sound and interface ---------- */
function wire(bus) {
  const tierName = (tier) => CFG.LOOT.TIERS[tier].name;
  const live = () => state === 'playing';
  bus.on('step', (e) => audio.play(e.water ? 'stepWater' : 'step'));
  bus.on('jump', () => audio.play('jump'));
  bus.on('land', () => audio.play('land'));
  bus.on('splash', () => audio.play('splash'));
  bus.on('hurt', () => { audio.play('hurt'); ui.flash('hurt'); });
  bus.on('heal', () => audio.play('heal'));
  bus.on('suspicious', () => { if (live()) audio.play('suspicious'); });
  bus.on('spotted', () => { if (live()) { audio.play('spotted'); ui.flash('spotted'); } });
  bus.on('zap', () => audio.play('zap'));
  bus.on('bolt', () => { if (live()) audio.play('bolt'); });
  bus.on('sentry-shorted', () => { if (live()) { audio.play('shorted'); ui.toast('A sentry shorted out in the tide'); } });
  bus.on('sentry-destroyed', (e) => { audio.play('destroy'); ui.toast(e.heavy ? 'Heavy sentry destroyed' : 'Sentry destroyed'); });
  bus.on('sentry-respawn', () => { if (live()) { audio.play('respawn', { volume: 0.6 }); ui.toast('Another sentry has arrived'); } });
  bus.on('shot', () => audio.play('shot'));
  bus.on('shot-hit', (e) => {
    audio.play(e.weak ? 'hitWeak' : 'hit');
    if (ui.hitmarker) ui.hitmarker(e.killed ? 'kill' : e.weak ? 'weak' : 'hit');
  });
  bus.on('dry', () => audio.play('dry'));
  bus.on('reload-start', () => audio.play('reloadStart'));
  bus.on('reload-done', () => audio.play('reloadDone'));
  bus.on('vehicle-enter', (e) => { audio.play('ui'); ui.toast(e.kind === 'car' ? 'Driving the buggy: fast, but loud' : 'In the boat'); });
  bus.on('vehicle-stall', (e) => { if (live()) ui.toast(e.kind === 'car' ? 'The buggy is flooded and will not start' : 'The boat has stalled'); });
  bus.on('vehicle-ram', (e) => { ui.flash('hurt'); ui.toast(e.killed ? 'Sentry run down' : 'Sentry rammed'); });
  bus.on('ammo-pickup', (e) => { audio.play('ammo'); ui.toast(`+${e.rounds} rounds`); });
  bus.on('med-pickup', (e) => { ui.toast(`Medkit +${e.hp} health`); });
  bus.on('open-start', () => audio.play('open'));
  bus.on('pickup', (e) => { audio.play('pickup' + e.tier); ui.flash('pickup'); ui.toast(`${tierName(e.tier)} +${e.value}`); });
  bus.on('crate-lost', (e) => { audio.play('lost'); ui.flash('lost'); ui.toast(`${tierName(e.tier)} lost to the tide`); });
  bus.on('stash', (e) => { audio.play('stash'); ui.flash('pickup'); ui.toast(`Stashed ${e.value} on the boat`); });
  bus.on('extract-start', () => audio.play('extractStart'));
  bus.on('extract-done', () => audio.play('extractDone'));
  const animalSound = { gull: 'gulls', deer: 'hooves', rabbit: 'scuttle', crab: 'scuttle' };
  bus.on('animal-startle', (e) => {
    if (!live()) return;
    if (animalSound[e.kind]) audio.play(animalSound[e.kind], { volume: 0.7 });
    if (e.kind === 'gull') audio.play('flutter', { volume: 0.6 });
  });
  bus.on('emp', (e) => {
    audio.play('emp'); ui.flash('emp');
    ui.toast(e.count ? `EMP: ${e.count} ${e.count === 1 ? 'sentry' : 'sentries'} stunned` : 'EMP: nothing in range');
  });
}

/* ---------- runs ---------- */
function newRun() {
  if (run) run.dispose();
  camera.clearViewOffset();
  camera.fov = settings.fov; // the player reads its base field of view when a run is built
  camera.updateProjectionMatrix();
  run = createRun({ scene, camera, input, seed, look, difficulty, settings });
  built = { look, difficulty };
  useAvatar(run.player.character, realistic());
  wire(run.bus);
  applySettings();
  lastTick = -1;
}
const runIsFresh = () => run && run.elapsed === 0 && built.look === look && built.difficulty === difficulty;

function showTitle() {
  state = 'title';
  input.setEnabled(false);
  input.releaseLock();
  camera.clearViewOffset();
  camera.fov = settings.fov;
  camera.updateProjectionMatrix();
  if (!runIsFresh()) newRun();
  radio.prepareBriefing({ seed, difficulty, crates: run.loot.total.count });
  ui.showTitle({
    best: readBest(difficulty.id), difficulty: difficulty.id,
    onStart: startRun, onCustomize: showCustomize, onSettings: () => showSettings('title'),
    onDifficulty(id) {
      difficulty = difficultyById(id);
      store.set(KEY.difficulty, difficulty.id);
      audio.unlock();
      audio.play('ui', { volume: 0.5 });
      showTitle();
    }
  });
}

function startRun() {
  audio.unlock();
  audio.play('ui');
  if (!runIsFresh()) newRun();
  state = 'playing';
  input.setEnabled(true);
  input.requestLock();
  lockGrace = 1.0;
  ui.showHUD();
  const brief = radio.briefing(seed, difficulty);
  if (brief) ui.toast(`Radio: ${brief.text}`);
}

function showPauseMenu() {
  ui.showPause({ onResume: resume, onRestart: startRun, onSettings: () => showSettings('paused'), onQuit: showTitle });
}

function pause() {
  if (state !== 'playing') return;
  state = 'paused';
  input.setEnabled(false);
  input.releaseLock();
  showPauseMenu();
}

function resume() {
  if (state !== 'paused') return;
  audio.play('ui');
  state = 'playing';
  input.setEnabled(true);
  input.requestLock();
  lockGrace = 1.0;
  ui.showHUD();
}

function finish(outcome) {
  state = 'result';
  input.setEnabled(false);
  input.releaseLock();
  const score = run.score;
  const previous = readBest(difficulty.id);
  const isBest = score > previous;
  if (isBest) store.set(bestKey(difficulty.id), score);
  audio.play(outcome === 'extracted' ? 'win' : 'lose');
  ui.showResult({
    outcome,
    value: run.loot.carried.value,             // still in the pack at the end: never counts
    stashed: run.loot.stashed ? run.loot.stashed.value : 0, // put on the boat
    banked: run.banked,                        // the part of the stash that counted
    count: run.loot.stashed ? run.loot.stashed.count : 0,
    totalCount: run.loot.total.count,
    kills: run.enemies.kills,
    seconds: run.elapsed,
    difficultyLabel: difficulty.label, scoreMult: difficulty.scoreMult, score,
    best: Math.max(previous, score), isBest, onRestart: startRun
  });
  showDebrief({
    outcome, difficulty: difficulty.id, sentries: difficulty.sentries, clock: difficulty.runSeconds,
    crates: run.loot.total.count, stashedCrates: run.loot.stashed ? run.loot.stashed.count : 0,
    score, banked: run.banked, lost: run.loot.carried.value, kills: run.enemies.kills,
    seconds: Math.round(run.elapsed), health: Math.round(Math.max(0, run.player.hp)), best: isBest
  });
}

function showDebrief(stats) {
  const mine = ++radioAsk;
  radioBox.classList.toggle('tb-hide', radio.available === false);
  radioBox.classList.add('tb-radio-wait');
  radioLabel.textContent = 'RADIO';
  radioText.textContent = 'Waiting for the boat to call in\u2026';
  radio.debrief(stats).then((reply) => {
    if (mine !== radioAsk) return;
    radioBox.classList.remove('tb-radio-wait');
    radioBox.classList.toggle('tb-hide', !reply);
    if (!reply) return;
    radioLabel.textContent = 'RADIO DEBRIEF \u00b7 written by Gemini';
    radioText.textContent = reply.text;
  });
}

/* ---------- settings screen ---------- */
function showSettings(from) {
  settingsFrom = from;
  state = 'settings';
  audio.unlock();
  audio.play('ui');
  ui.showSettings({
    settings,
    onChange(next) { settings = normaliseSettings(next); store.set(KEY.settings, settings); applySettings(); },
    onDone(next) {
      settings = normaliseSettings(next);
      store.set(KEY.settings, settings);
      applySettings();
      audio.play('ui');
      if (settingsFrom === 'paused') { state = 'paused'; pausedAt = performance.now(); showPauseMenu(); } else showTitle();
    }
  });
}

/* ---------- customise screen ---------- */
// The chosen character stands on the dock just ahead of the spawn, turning slowly, while the
// panel takes the left side (wide screens) or the bottom (narrow ones).
function previewSpot() { return { x: run.world.spawn.x, z: run.world.spawn.z - 7 }; }

function showCustomize() {
  if (state !== 'title') return;
  state = 'customize';
  audio.unlock();
  audio.play('ui');
  const spot = previewSpot();
  // The run's own player body stands at the spawn, so it is hidden while the preview is up.
  if (run.player.character) run.player.character.group.visible = false;
  preview = createCharacter(look);
  useAvatar(preview, realistic());
  preview.group.position.set(spot.x, run.world.heightAt(spot.x, spot.z), spot.z);
  preview.group.rotation.y = Math.PI / 2 + 0.5;
  scene.add(preview.group);
  frameCustomize();
  ui.showCustomize({
    look,
    onChange(next) { look = normaliseLook(next); preview.setLook(look); useAvatar(preview, realistic()); store.set(KEY.look, look); audio.play('ui', { volume: 0.5 }); },
    onDone(next) {
      look = normaliseLook(next);
      store.set(KEY.look, look);
      scene.remove(preview.group);
      preview.dispose();
      preview = null;
      if (run.player.character) run.player.character.group.visible = true;
      audio.play('ui');
      showTitle();
    }
  });
}

function frameCustomize() {
  const w = window.innerWidth, h = window.innerHeight;
  const wide = w >= 760;
  const g = preview.group.position;
  const distance = wide ? 3.6 : 5.4;
  camera.fov = 42;
  camera.position.set(g.x - distance, g.y + 1.25, g.z + 0.4);
  camera.lookAt(g.x, g.y + 0.95, g.z);
  // Slide the view so the character sits in the area the panel leaves clear.
  if (wide) camera.setViewOffset(w, h, -Math.min(420, w * 0.45) / 2, 0, w, h);
  else camera.setViewOffset(w, h, 0, h * 0.25, w, h);
  camera.updateProjectionMatrix();
}

/* ---------- frame loop ---------- */
function toggleMute() { muted = !muted; audio.setMuted(muted); ui.setMuted(muted); }

// Input reads as idle while a menu is open, so the menu keys are handled here.
window.addEventListener('keydown', (event) => {
  if (state === 'playing' || event.repeat) return;
  if (event.code === 'KeyM') toggleMute();
  else if (state === 'paused' && (event.code === 'KeyP' || event.code === 'Escape') && performance.now() - pausedAt > 300) resume();
});

function orbitCamera(dt, radius, height, speed) {
  orbit += dt * speed;
  const cx = Math.sin(orbit) * radius, cz = Math.cos(orbit) * radius;
  const ground = Math.max(run.world.heightAt(cx, cz), run.world.seaLevel);
  camera.position.set(cx, ground + height, cz);
  camera.lookAt(0, CFG.PEAK_HEIGHT * 0.35, 0);
}

function backdrop(dt) {
  run.world.update(dt, 0.04);
  run.enemies.update(dt, nobody, 0.04);
  run.animals.update(dt, nobody, 0.04);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  post.setSize(w, h, renderer.getPixelRatio());
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  if (state === 'customize' && preview) frameCustomize();
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;

  if (input.mutePressed) toggleMute();

  if (state === 'playing') {
    lockGrace = Math.max(0, lockGrace - dt);
    const lostLock = needLock && !input.isTouch && !input.locked && lockGrace === 0;
    if (input.pausePressed || lostLock) {
      pause();
    } else {
      const outcome = run.step(dt);
      const view = run.view(input.isTouch);
      view.fov = camera.fov; // lets the crosshair gap match the real spread on screen
      ui.update(view);
      const second = Math.ceil(view.timeLeft);
      if (second <= 10 && second !== lastTick && second > 0) { lastTick = second; audio.play('tick'); }
      audio.setAmbient({ alert: view.alert, tide: view.t01, swimming: view.swimming, running: true });
      if (outcome) finish(outcome);
    }
  } else if (state === 'paused' || (state === 'settings' && settingsFrom === 'paused')) {
    audio.setAmbient({ alert: 0, tide: run.t01, swimming: false, running: false });
  } else if (state === 'title' || state === 'settings') {
    // Living backdrop: the island at the start of a run, sentries on patrol, camera circling.
    backdrop(dt);
    orbitCamera(dt, CFG.ISLAND_RADIUS * 1.05, 34, 0.05);
    audio.setAmbient({ alert: 0, tide: 0.04, swimming: false, running: true });
  } else if (state === 'customize') {
    backdrop(dt);
    const spot = previewSpot();
    preview.group.position.y = run.world.heightAt(spot.x, spot.z);
    preview.group.rotation.y += dt * 0.45;
    preview.update(dt, {});
    audio.setAmbient({ alert: 0, tide: 0.04, swimming: false, running: true });
  } else if (state === 'result') {
    run.world.update(dt, run.t01);
    orbitCamera(dt, CFG.ISLAND_RADIUS * 0.9, 40, 0.035);
    audio.setAmbient({ alert: 0, tide: run.t01, swimming: false, running: true });
  }

  post.render(dt);
  input.endFrame();
  requestAnimationFrame(frame);
}

window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
window.addEventListener('pointerdown', () => audio.unlock(), { once: true });
window.addEventListener('keydown', () => audio.unlock(), { once: true });

showTitle();
window.__tidebreak = {
  booted: true,
  get state() { return state; }, get run() { return run; }, get look() { return look; },
  get settings() { return settings; }, get difficulty() { return difficulty; }, get preview() { return preview; },
  input, renderer, camera, scene, post, startRun, pause, resume, avatar: avatarState
};
requestAnimationFrame((now) => { last = now; requestAnimationFrame(frame); });
