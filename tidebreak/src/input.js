// Keyboard, mouse and touch input. Browser-only, but importing it in Node is safe: the DOM is
// touched only inside createInput and the functions it returns.
import { CSS } from './config.js';

const MOUSE_SENS = 0.0022;        // radians per pixel of mouse travel
const TOUCH_SENS = 0.0052;        // radians per pixel of finger travel
const MAX_MOUSE_JUMP = 250;       // pixels; browsers sometimes report one huge bogus delta
const STICK_RADIUS = 56;          // pixels of thumb travel for full speed
const STICK_DEADZONE = 0.14;
const PAUSE_DEBOUNCE_MS = 300;    // Escape can arrive as a key and as a pointer-lock loss

const KEY_FORWARD = ['KeyW', 'ArrowUp'];
const KEY_BACK = ['KeyS', 'ArrowDown'];
const KEY_LEFT = ['KeyA', 'ArrowLeft'];
const KEY_RIGHT = ['KeyD', 'ArrowRight'];
const KEY_SPRINT = ['ShiftLeft', 'ShiftRight'];
const KEY_CROUCH = ['KeyC']; // not Ctrl: Ctrl+W closes the tab mid-run
const GAME_KEYS = new Set([
  ...KEY_FORWARD, ...KEY_BACK, ...KEY_LEFT, ...KEY_RIGHT, ...KEY_SPRINT, ...KEY_CROUCH,
  'Space', 'KeyE', 'KeyQ', 'KeyP', 'KeyM', 'KeyR', 'KeyF'
]);
const SENS_MIN = 0.05, SENS_MAX = 5;

// Touch buttons: a cluster in the bottom-right corner, clear of the screen centre. FIRE is the
// large one nearest the resting right thumb; a drag that starts on it also turns the camera.
const BUTTON_SIZE = 64;
const BUTTONS = [
  { id: 'jump', label: 'JUMP', right: 16, bottom: 24 },
  { id: 'crouch', label: 'CROUCH', right: 92, bottom: 24 },
  { id: 'interact', label: 'USE', right: 16, bottom: 100 },
  { id: 'sprint', label: 'RUN', right: 92, bottom: 100 },
  { id: 'emp', label: 'EMP', right: 16, bottom: 176 },
  { id: 'reload', label: 'RELOAD', right: 92, bottom: 176, size: 60 },
  { id: 'fire', label: 'FIRE', right: 164, bottom: 56, size: 84 },
  { id: 'aim', label: 'AIM', right: 164, bottom: 152, size: 60 },
  { id: 'enter', label: 'DRIVE', right: 16, bottom: 252, size: 60 }
];

export function createInput(domElement) {
  const doc = document;
  const win = window;
  const parent = domElement.parentElement || doc.body;

  const keys = new Set();
  const listeners = [];
  const moveOut = { x: 0, z: 0 };
  const state = {
    enabled: true, isTouch: false,
    lookDX: 0, lookDY: 0,
    jump: false, emp: false, pause: false, mute: false,
    stickId: null, stickX: 0, stickY: 0, originX: 0, originY: 0,
    lookId: null, lookX: 0, lookY: 0,
    touchInteract: false, touchSprint: false, touchCrouch: false,
    expectUnlock: false, lastPause: -1e9,
    mouseFire: false, touchFire: false, firePress: false, reload: false,
    mouseAim: false, aimLatch: false, touchAim: false,
    enterPress: false, touchEnter: false, touchJump: false,
    sensitivity: 1, invertY: false, aimToggle: false
  };
  const addLook = (dx, dy) => {
    state.lookDX += dx * state.sensitivity;
    state.lookDY += dy * state.sensitivity * (state.invertY ? -1 : 1);
  };

  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    listeners.push({ target, type, fn, opts });
  };
  const anyDown = (codes) => { for (const c of codes) if (keys.has(c)) return true; return false; };
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  // data-assume-lock is set only by automated play-tests (?nolock=1), which cannot capture the pointer.
  const pointerLocked = () => doc.pointerLockElement === domElement || Boolean(domElement.dataset && domElement.dataset.assumeLock === '1');

  function pressPause() {
    const t = now();
    if (t - state.lastPause < PAUSE_DEBOUNCE_MS) return;
    state.lastPause = t;
    state.pause = true;
  }

  // ---------- touch interface (built lazily on the first touch) ----------
  let overlay = null, stickBase = null, stickKnob = null;
  const buttonEls = {};
  const prevTouchAction = domElement.style ? domElement.style.touchAction : '';

  function paintButton(id, active) {
    const el = buttonEls[id];
    if (!el) return;
    el.style.background = active ? CSS.accent : CSS.panel;
    el.style.color = active ? '#0c1422' : CSS.ink;
  }

  function placeStick(active) {
    if (!stickBase) return;
    if (active) {
      stickBase.style.left = `${state.originX - STICK_RADIUS}px`;
      stickBase.style.top = `${state.originY - STICK_RADIUS}px`;
      stickBase.style.bottom = 'auto';
      stickBase.style.opacity = '1';
    } else {
      stickBase.style.left = 'calc(28px + env(safe-area-inset-left, 0px))';
      stickBase.style.top = 'auto';
      stickBase.style.bottom = 'calc(36px + env(safe-area-inset-bottom, 0px))';
      stickBase.style.opacity = '0.35';
    }
    stickKnob.style.transform =
      `translate(${state.stickX * STICK_RADIUS}px, ${state.stickY * STICK_RADIUS}px)`;
  }

  function buildOverlay() {
    overlay = doc.createElement('div');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:30;display:none;' +
      'user-select:none;-webkit-user-select:none;touch-action:none;';

    stickBase = doc.createElement('div');
    stickBase.style.cssText = `position:absolute;width:${STICK_RADIUS * 2}px;height:${STICK_RADIUS * 2}px;` +
      `border-radius:50%;border:2px solid ${CSS.line};background:rgba(12,20,34,0.28);box-sizing:border-box;`;
    stickKnob = doc.createElement('div');
    stickKnob.style.cssText = 'position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px 0 0 -26px;' +
      `border-radius:50%;background:${CSS.dim};`;
    stickBase.appendChild(stickKnob);
    overlay.appendChild(stickBase);

    for (const b of BUTTONS) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'button');
      el.textContent = b.label;
      const size = b.size || BUTTON_SIZE;
      el.style.cssText = `position:absolute;width:${size}px;height:${size}px;` +
        `right:calc(${b.right}px + env(safe-area-inset-right, 0px));` +
        `bottom:calc(${b.bottom}px + env(safe-area-inset-bottom, 0px));` +
        `border-radius:50%;border:2px solid ${CSS.line};background:${CSS.panel};color:${CSS.ink};` +
        `font:700 11px/1 ${CSS.font};letter-spacing:0.04em;display:flex;align-items:center;` +
        'justify-content:center;pointer-events:auto;touch-action:none;box-sizing:border-box;' +
        '-webkit-tap-highlight-color:transparent;';
      on(el, 'touchstart', (e) => { e.preventDefault(); buttonDown(b.id, e); }, { passive: false });
      const up = (e) => { e.preventDefault(); buttonUp(b.id); };
      on(el, 'touchend', up, { passive: false });
      on(el, 'touchcancel', up, { passive: false });
      buttonEls[b.id] = el;
      overlay.appendChild(el);
    }
    parent.appendChild(overlay);
    placeStick(false);
  }

  function refreshOverlay() {
    if (overlay) overlay.style.display = state.isTouch && state.enabled ? 'block' : 'none';
  }

  function sawTouch() {
    if (state.isTouch) return;
    state.isTouch = true;
    if (domElement.style) domElement.style.touchAction = 'none';
    buildOverlay();
    refreshOverlay();
  }

  function buttonDown(id, e) {
    if (!state.enabled) return;
    if (id === 'fire') {
      state.touchFire = true; state.firePress = true; paintButton('fire', true);
      // The firing thumb keeps steering: its drag is the look drag unless another finger has it.
      const t = e && e.changedTouches && e.changedTouches[0];
      if (t && state.lookId === null) { state.lookId = t.identifier; state.lookX = t.clientX; state.lookY = t.clientY; }
    } else if (id === 'aim') { state.touchAim = !state.touchAim; paintButton('aim', state.touchAim); }
    else if (id === 'reload') { state.reload = true; paintButton('reload', true); }
    else if (id === 'jump') { state.jump = true; state.touchJump = true; paintButton('jump', true); }
    else if (id === 'enter') { state.enterPress = true; state.touchEnter = true; paintButton('enter', true); }
    else if (id === 'emp') { state.emp = true; paintButton('emp', true); }
    else if (id === 'interact') { state.touchInteract = true; paintButton('interact', true); }
    else if (id === 'sprint') { state.touchSprint = !state.touchSprint; paintButton('sprint', state.touchSprint); }
    else if (id === 'crouch') {
      state.touchCrouch = !state.touchCrouch;
      paintButton('crouch', state.touchCrouch);
      if (state.touchCrouch && state.touchSprint) { state.touchSprint = false; paintButton('sprint', false); }
    }
  }

  function buttonUp(id) {
    if (id === 'interact') { state.touchInteract = false; paintButton('interact', false); }
    else if (id === 'fire') { state.touchFire = false; paintButton('fire', false); }
    else if (id === 'jump') { state.touchJump = false; paintButton('jump', false); }
    else if (id === 'enter') { state.touchEnter = false; paintButton('enter', false); }
    else if (id === 'emp' || id === 'reload') paintButton(id, false);
  }

  function releaseStick() {
    state.stickId = null; state.stickX = 0; state.stickY = 0;
    if (state.touchSprint) { state.touchSprint = false; paintButton('sprint', false); }
    placeStick(false);
  }

  function isInterface(target) {
    return !!(target && typeof target.closest === 'function' &&
      target.closest('button, a, input, select, textarea, label, [role="button"]'));
  }

  function onTouchStart(e) {
    sawTouch();
    if (!state.enabled) return;
    let claimed = false;
    for (const t of e.changedTouches) {
      if (isInterface(t.target)) continue;
      if (t.clientX < win.innerWidth / 2 && state.stickId === null) {
        state.stickId = t.identifier;
        state.originX = t.clientX; state.originY = t.clientY;
        state.stickX = 0; state.stickY = 0;
        placeStick(true);
        claimed = true;
      } else if (state.lookId === null) {
        state.lookId = t.identifier;
        state.lookX = t.clientX; state.lookY = t.clientY;
        claimed = true;
      }
    }
    if (claimed && e.cancelable) e.preventDefault();
  }

  function onTouchMove(e) {
    let ours = false;
    for (const t of e.changedTouches) {
      if (t.identifier === state.stickId) {
        ours = true;
        let dx = t.clientX - state.originX, dy = t.clientY - state.originY;
        const d = Math.hypot(dx, dy);
        if (d > STICK_RADIUS) {
          // The base follows a thumb that drags past the rim, so reversing is immediate.
          const k = (d - STICK_RADIUS) / d;
          state.originX += dx * k; state.originY += dy * k;
          dx = t.clientX - state.originX; dy = t.clientY - state.originY;
        }
        state.stickX = dx / STICK_RADIUS; state.stickY = dy / STICK_RADIUS;
        placeStick(true);
      } else if (t.identifier === state.lookId) {
        ours = true;
        if (state.enabled) {
          addLook((t.clientX - state.lookX) * TOUCH_SENS, (t.clientY - state.lookY) * TOUCH_SENS);
        }
        state.lookX = t.clientX; state.lookY = t.clientY;
      }
    }
    if (ours && e.cancelable) e.preventDefault();
  }

  function onTouchEnd(e) {
    for (const t of e.changedTouches) {
      if (t.identifier === state.stickId) releaseStick();
      else if (t.identifier === state.lookId) state.lookId = null;
    }
  }

  // ---------- keyboard and mouse ----------
  function isTyping(target) {
    const tag = target && target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(target && target.isContentEditable);
  }

  function onKeyDown(e) {
    if (!state.enabled || isTyping(e.target)) return;
    const code = e.code;
    if (code === 'Escape') { if (!e.repeat) pressPause(); return; }
    if (!GAME_KEYS.has(code)) return;
    if (e.cancelable) e.preventDefault();
    if (e.repeat) return;
    keys.add(code);
    if (code === 'Space') state.jump = true;
    else if (code === 'KeyQ') state.emp = true;
    else if (code === 'KeyP') pressPause();
    else if (code === 'KeyM') state.mute = true;
    else if (code === 'KeyR') state.reload = true;
    else if (code === 'KeyF') state.enterPress = true;
  }

  function onKeyUp(e) {
    keys.delete(e.code);
    // A released OS or command key often swallows the key-up events of other keys.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight' || e.code === 'OSLeft' || e.code === 'OSRight') keys.clear();
  }

  function onMouseMove(e) {
    if (!state.enabled || !pointerLocked()) return;
    const mx = e.movementX || 0, my = e.movementY || 0;
    if (Math.abs(mx) > MAX_MOUSE_JUMP || Math.abs(my) > MAX_MOUSE_JUMP) return;
    addLook(mx * MOUSE_SENS, my * MOUSE_SENS);
  }

  function onMouseDown(e) {
    // Without pointer lock this is the click that captures the pointer (or a click on a menu): not a shot.
    if (!state.enabled || state.isTouch || !pointerLocked()) return;
    if (e.button === 0) { state.mouseFire = true; state.firePress = true; }
    else if (e.button === 2) {
      if (state.aimToggle) state.aimLatch = !state.aimLatch; else state.mouseAim = true;
      if (e.cancelable) e.preventDefault();
    }
  }

  function onMouseUp(e) {
    if (e.button === 0) state.mouseFire = false;
    else if (e.button === 2) state.mouseAim = false;
  }

  function onContextMenu(e) { if (e.cancelable) e.preventDefault(); }

  function releaseTriggers() {
    state.mouseFire = false; state.touchFire = false; state.firePress = false; state.reload = false;
    state.mouseAim = false; state.aimLatch = false; state.touchAim = false;
    paintButton('fire', false); paintButton('aim', false); paintButton('reload', false);
  }

  function onLockChange() {
    if (pointerLocked()) { state.expectUnlock = false; return; }
    // Escape leaves pointer lock without delivering a key event, so a lost lock is a pause press.
    if (!state.expectUnlock && state.enabled && !state.isTouch) pressPause();
    state.expectUnlock = false;
    keys.clear();
    releaseTriggers();
  }

  function clearHeld() {
    keys.clear();
    state.lookDX = 0; state.lookDY = 0;
    state.lookId = null;
    state.touchInteract = false; paintButton('interact', false);
    state.touchCrouch = false; paintButton('crouch', false);
    state.touchJump = false; paintButton('jump', false);
    state.touchEnter = false; state.enterPress = false; paintButton('enter', false);
    releaseTriggers();
    releaseStick();
  }

  function onBlur() { clearHeld(); }
  function onVisibility() { if (doc.hidden) clearHeld(); }
  function onClick() { if (state.enabled && !state.isTouch && !pointerLocked()) api.requestLock(); }

  on(win, 'keydown', onKeyDown);
  on(win, 'keyup', onKeyUp);
  on(win, 'blur', onBlur);
  on(doc, 'visibilitychange', onVisibility);
  on(doc, 'mousemove', onMouseMove);
  on(doc, 'pointerlockchange', onLockChange);
  on(doc, 'mousedown', onMouseDown);
  on(doc, 'mouseup', onMouseUp);
  on(domElement, 'click', onClick);
  on(domElement, 'contextmenu', onContextMenu);
  on(win, 'touchstart', onTouchStart, { passive: false });
  on(win, 'touchmove', onTouchMove, { passive: false });
  on(win, 'touchend', onTouchEnd);
  on(win, 'touchcancel', onTouchEnd);

  const api = {
    get move() {
      let x = 0, z = 0;
      if (state.enabled) {
        if (anyDown(KEY_RIGHT)) x += 1;
        if (anyDown(KEY_LEFT)) x -= 1;
        if (anyDown(KEY_FORWARD)) z += 1;
        if (anyDown(KEY_BACK)) z -= 1;
        if (state.stickId !== null) {
          const len = Math.hypot(state.stickX, state.stickY);
          if (len > STICK_DEADZONE) {
            const k = Math.min(1, (len - STICK_DEADZONE) / (1 - STICK_DEADZONE)) / len;
            x += state.stickX * k; z -= state.stickY * k;
          }
        }
        const len = Math.hypot(x, z);
        if (len > 1) { x /= len; z /= len; }
      }
      moveOut.x = x; moveOut.z = z;
      return moveOut;
    },
    get lookDX() { return state.enabled ? state.lookDX : 0; },
    get lookDY() { return state.enabled ? state.lookDY : 0; },
    get sprint() { return state.enabled && (anyDown(KEY_SPRINT) || state.touchSprint); },
    get crouch() { return state.enabled && (anyDown(KEY_CROUCH) || state.touchCrouch); },
    get interact() { return state.enabled && (keys.has('KeyE') || state.touchInteract); },
    get jumpPressed() { return state.enabled && state.jump; },
    /** Held: Space or the touch JUMP button (the handbrake while driving). */
    get jump() { return state.enabled && (keys.has('Space') || state.touchJump); },
    /** Enter or leave a vehicle: F or the touch DRIVE button. `enterPressed` is true for one frame. */
    get enter() { return state.enabled && (keys.has('KeyF') || state.touchEnter); },
    get enterPressed() { return state.enabled && state.enterPress; },
    get empPressed() { return state.enabled && state.emp; },
    get pausePressed() { return state.enabled && state.pause; },
    get mutePressed() { return state.enabled && state.mute; },
    get fire() { return state.enabled && (state.mouseFire || state.touchFire); },
    get firePressed() { return state.enabled && state.firePress; },
    get aim() { return state.enabled && (state.mouseAim || state.aimLatch || state.touchAim); },
    get reloadPressed() { return state.enabled && state.reload; },
    get locked() { return state.isTouch || pointerLocked(); },
    get isTouch() { return state.isTouch; },

    requestLock() {
      if (state.isTouch || pointerLocked() || typeof domElement.requestPointerLock !== 'function') return;
      try {
        const result = domElement.requestPointerLock();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch (err) { /* the browser refused (no user gesture); the next click asks again */ }
    },
    releaseLock() {
      if (!pointerLocked() || typeof doc.exitPointerLock !== 'function') return;
      state.expectUnlock = true;
      doc.exitPointerLock();
    },
    /** Live player options: look speed multiplier, inverted vertical look, aim as a toggle. */
    setOptions(options) {
      const o = options || {};
      if (Number.isFinite(o.sensitivity)) state.sensitivity = Math.min(SENS_MAX, Math.max(SENS_MIN, o.sensitivity));
      if (typeof o.invertY === 'boolean') state.invertY = o.invertY;
      if (typeof o.aimToggle === 'boolean' && o.aimToggle !== state.aimToggle) {
        state.aimToggle = o.aimToggle;
        state.aimLatch = false; state.mouseAim = false;
      }
    },
    endFrame() {
      state.lookDX = 0; state.lookDY = 0;
      state.jump = false; state.emp = false; state.pause = false; state.mute = false;
      state.firePress = false; state.reload = false; state.enterPress = false;
    },
    setEnabled(flag) {
      const enabled = !!flag;
      if (enabled === state.enabled) return;
      state.enabled = enabled;
      clearHeld();
      state.jump = false; state.emp = false; state.pause = false; state.mute = false;
      refreshOverlay();
    },
    dispose() {
      for (const l of listeners) l.target.removeEventListener(l.type, l.fn, l.opts);
      listeners.length = 0;
      if (overlay) { overlay.remove(); overlay = null; stickBase = null; stickKnob = null; }
      for (const id of Object.keys(buttonEls)) delete buttonEls[id];
      if (state.isTouch && domElement.style) domElement.style.touchAction = prevTouchAction;
      keys.clear();
      state.enabled = false;
    }
  };
  return api;
}
