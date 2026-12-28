// Browser entry: renderer, the title / playing / paused / result states, and the wiring from
// game events to sound and interface.
import * as THREE from 'three';
import { CFG, normaliseLook } from './config.js';
import { createRun } from './run.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';
import { createCharacter } from './character.js';

const BEST_KEY = 'tidebreak.best';
const LOOK_KEY = 'tidebreak.look';
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// The world's light levels are tuned for no tone mapping.
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 900);
const input = createInput(canvas);
const ui = createUI(document.getElementById('ui'));
const audio = createAudio();

// A new island every day; ?seed=123 pins one.
const params = new URLSearchParams(location.search);
const today = new Date();
const dailySeed = today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate();
const seed = Number(params.get('seed')) || dailySeed;
// ?nolock=1 keeps the run going without pointer lock (automated play-tests cannot grant it).
const needLock = params.get('nolock') !== '1';

// Stand-in "player" far out at sea so sentries patrol peacefully behind the menus.
const nobody = {
  position: new THREE.Vector3(0, -50, 9999), velocity: new THREE.Vector3(), yaw: 0,
  hp: 1, alive: true, stamina: 1, crouching: true, grounded: true, swimming: false,
  waterDepth: 0, noise: 0, carryWeight: 0, damage() {}
};

let state = 'boot'; // title | customize | playing | paused | result
let look = readLook();
let runLook = null;   // the look the current run's player was built with
let preview = null;   // the character shown on the customise screen
let run = null;
let orbit = 0;
let lockGrace = 0;
let lastTick = -1;
let muted = false;

function readLook() {
  try { return normaliseLook(JSON.parse(localStorage.getItem(LOOK_KEY) || 'null')); } catch (e) { return normaliseLook(null); }
}
function writeLook(value) { try { localStorage.setItem(LOOK_KEY, JSON.stringify(value)); } catch (e) { /* private mode */ } }
function readBest() { try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch (e) { return 0; } }
function writeBest(value) { try { localStorage.setItem(BEST_KEY, String(value)); } catch (e) { /* private mode */ } }

function wire(bus) {
  const tierName = (tier) => CFG.LOOT.TIERS[tier].name;
  bus.on('step', (e) => audio.play(e.water ? 'stepWater' : 'step'));
  bus.on('jump', () => audio.play('jump'));
  bus.on('land', () => audio.play('land'));
  bus.on('splash', () => audio.play('splash'));
  bus.on('hurt', () => { audio.play('hurt'); ui.flash('hurt'); });
  bus.on('suspicious', () => audio.play('suspicious'));
  bus.on('spotted', () => { audio.play('spotted'); ui.flash('spotted'); });
  bus.on('zap', () => audio.play('zap'));
  bus.on('sentry-shorted', () => { audio.play('shorted'); ui.toast('A sentry shorted out in the tide'); });
  bus.on('open-start', () => audio.play('open'));
  bus.on('pickup', (e) => { audio.play('pickup' + e.tier); ui.flash('pickup'); ui.toast(`${tierName(e.tier)} +${e.value}`); });
  bus.on('crate-lost', (e) => { audio.play('lost'); ui.flash('lost'); ui.toast(`${tierName(e.tier)} lost to the tide`); });
  bus.on('extract-start', () => audio.play('extractStart'));
  bus.on('extract-done', () => audio.play('extractDone'));
  const animalSound = { gull: 'gulls', gulls: 'gulls', deer: 'hooves', rabbit: 'scuttle', crab: 'scuttle', fish: 'splashSmall' };
  bus.on('animal-startle', (e) => {
    if (state !== 'playing') return;
    if (animalSound[e.kind]) audio.play(animalSound[e.kind], { volume: 0.7 });
    if (e.kind === 'gull' || e.kind === 'gulls') audio.play('flutter', { volume: 0.6 });
  });
  bus.on('emp', (e) => {
    audio.play('emp'); ui.flash('emp');
    ui.toast(e.count ? `EMP: ${e.count} ${e.count === 1 ? 'sentry' : 'sentries'} stunned` : 'EMP: nothing in range');
  });
}

function newRun() {
  if (run) run.dispose();
  run = createRun({ scene, camera, input, seed, look });
  runLook = look;
  wire(run.bus);
  lastTick = -1;
}

function showTitle() {
  state = 'title';
  input.setEnabled(false);
  input.releaseLock();
  camera.clearViewOffset();
  camera.fov = 62; // the player reads its base field of view when a run is built
  camera.updateProjectionMatrix();
  if (!run || run.elapsed > 0 || runLook !== look) newRun();
  ui.showTitle({ best: readBest(), onStart: startRun, onCustomize: showCustomize });
}

// The customise screen: the chosen character stands on the pontoon with open sea behind, turning
// slowly, while the panel takes the left side (wide screens) or the bottom (narrow ones).
function showCustomize() {
  if (state !== 'title') return;
  state = 'customize';
  audio.unlock();
  audio.play('ui');
  // On the dock just ahead of the spawn, clear of the boat's signal beam. The run's own player
  // body stands at the spawn, so it is hidden while the preview is up.
  const spot = previewSpot();
  if (run.player.character) run.player.character.group.visible = false;
  preview = createCharacter(look);
  preview.group.position.set(spot.x, run.world.heightAt(spot.x, spot.z), spot.z);
  preview.group.rotation.y = Math.PI / 2 + 0.5;
  scene.add(preview.group);
  frameCustomize();
  ui.showCustomize({
    look,
    onChange(next) { look = normaliseLook(next); preview.setLook(look); writeLook(look); audio.play('ui', { volume: 0.5 }); },
    onDone(next) {
      look = normaliseLook(next);
      writeLook(look);
      scene.remove(preview.group);
      preview.dispose();
      preview = null;
      if (run.player.character) run.player.character.group.visible = true;
      audio.play('ui');
      showTitle();
    }
  });
}

function previewSpot() { return { x: run.world.spawn.x, z: run.world.spawn.z - 7 }; }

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

function startRun() {
  audio.unlock();
  audio.play('ui');
  camera.clearViewOffset();
  camera.fov = 62;
  camera.updateProjectionMatrix();
  if (state !== 'title' || run.elapsed > 0 || runLook !== look) newRun();
  state = 'playing';
  input.setEnabled(true);
  input.requestLock();
  lockGrace = 1.0;
  ui.showHUD();
}

function pause() {
  if (state !== 'playing') return;
  state = 'paused';
  input.setEnabled(false);
  input.releaseLock();
  ui.showPause({ onResume: resume, onRestart: startRun });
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
  const banked = run.banked;
  const previous = readBest();
  const isBest = banked > previous;
  if (isBest) writeBest(banked);
  audio.play(outcome === 'extracted' ? 'win' : 'lose');
  // The interface takes the value carried at the end and shows it as lost unless extracted.
  ui.showResult({
    outcome, value: run.loot.carried.value, count: run.loot.carried.count, totalCount: run.loot.total.count,
    seconds: run.elapsed, best: Math.max(previous, banked), isBest, onRestart: startRun
  });
}

function toggleMute() { muted = !muted; audio.setMuted(muted); ui.setMuted(muted); }

// Input reads as idle while a menu is open, so the menu keys are handled here.
window.addEventListener('keydown', (event) => {
  if (state === 'playing' || event.repeat) return;
  if (event.code === 'KeyM') toggleMute();
  else if (state === 'paused' && (event.code === 'KeyP' || event.code === 'Escape')) resume();
});

function orbitCamera(dt, radius, height, speed) {
  orbit += dt * speed;
  const cx = Math.sin(orbit) * radius, cz = Math.cos(orbit) * radius;
  const ground = Math.max(run.world.heightAt(cx, cz), run.world.seaLevel);
  camera.position.set(cx, ground + height, cz);
  camera.lookAt(0, CFG.PEAK_HEIGHT * 0.35, 0);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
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
      ui.update(view);
      const second = Math.ceil(view.timeLeft);
      if (second <= 10 && second !== lastTick && second > 0) { lastTick = second; audio.play('tick'); }
      audio.setAmbient({ alert: view.alert, tide: view.t01, swimming: view.swimming, running: true });
      if (outcome) finish(outcome);
    }
  } else if (state === 'paused') {
    audio.setAmbient({ alert: 0, tide: run.t01, swimming: false, running: false });
  } else if (state === 'title') {
    // Living backdrop: the island at the start of a run, sentries on patrol, camera circling.
    run.world.update(dt, 0.04);
    run.enemies.update(dt, nobody, 0.04);
    run.animals.update(dt, nobody, 0.04);
    orbitCamera(dt, CFG.ISLAND_RADIUS * 1.05, 34, 0.05);
    audio.setAmbient({ alert: 0, tide: 0.04, swimming: false, running: true });
  } else if (state === 'customize') {
    run.world.update(dt, 0.04);
    run.enemies.update(dt, nobody, 0.04);
    run.animals.update(dt, nobody, 0.04);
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

  renderer.render(scene, camera);
  input.endFrame();
  requestAnimationFrame(frame);
}

window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
window.addEventListener('pointerdown', () => audio.unlock(), { once: true });
window.addEventListener('keydown', () => audio.unlock(), { once: true });

resize();
showTitle();
window.__tidebreak = { booted: true, get state() { return state; }, get run() { return run; }, get look() { return look; }, get preview() { return preview; }, input, renderer, camera, scene, startRun, pause, resume };
requestAnimationFrame((now) => { last = now; requestAnimationFrame(frame); });
