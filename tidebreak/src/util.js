// Small shared helpers. No DOM, no three.js: safe to import anywhere, including Node tests.

/** Deterministic random numbers in [0, 1). Same seed, same island. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (lo, hi) => lo + (hi - lo) * rng();
  rng.int = (lo, hi) => Math.floor(rng.range(lo, hi + 1));
  rng.pick = (list) => list[Math.floor(rng() * list.length)];
  return rng;
}

/** Tiny event bus. bus.on(name, fn) returns an unsubscribe function. */
export function createBus() {
  const handlers = new Map();
  return {
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(fn);
      return () => handlers.get(name).delete(fn);
    },
    emit(name, data = {}) {
      const set = handlers.get(name);
      if (set) for (const fn of [...set]) fn(data);
    },
    clear() { handlers.clear(); }
  };
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (lo, hi, v) => { const t = clamp((v - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };
/** Frame-rate independent smoothing factor: lerp(current, target, damp(rate, dt)). */
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
/** Shortest signed difference between two angles, in (-PI, PI]. */
export const angleDelta = (from, to) => { let d = (to - from) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d <= -Math.PI) d += Math.PI * 2; return d; };
export const dist2 = (ax, az, bx, bz) => { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; };

/** Push a circle (x, z, r) out of circular obstacles [{x, z, r}]. Returns {x, z}. */
export function resolveCircles(x, z, r, obstacles) {
  for (const o of obstacles) {
    const dx = x - o.x, dz = z - o.z, min = r + o.r, d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-8) { const d = Math.sqrt(d2), push = (min - d) / d; x += dx * push; z += dz * push; }
  }
  return { x, z };
}
