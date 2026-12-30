// Shared numbers and colours. Every module reads from here so the game stays coherent.
// Units are metres and seconds. Y is up. The island is centred on the origin.

export const CFG = {
  ISLAND_RADIUS: 120,        // land ends roughly here; open sea beyond
  WORLD_RADIUS: 150,         // hard limit for the player
  PEAK_HEIGHT: 34,           // highest ground (the ruins)
  RUN_SECONDS: 210,          // length of one run
  SEA_START: 0,              // sea level at t01 = 0
  SEA_END: 11,               // sea level at t01 = 1 (most lowland is under water)
  SWIM_DEPTH: 1.1,           // water deeper than this over the ground = swimming
  DROWN_DEPTH: 2.4,          // deeper than this drains health
  DROWN_DPS: 14,

  PLAYER: {
    WALK: 6.0, SPRINT: 9.6, CROUCH: 3.0, SWIM: 3.2,
    JUMP: 7.0, GRAVITY: 24, RADIUS: 0.45, HEIGHT: 1.8,
    MAX_HP: 100,
    STAMINA_DRAIN: 0.22,     // per second while sprinting (stamina is 0..1)
    STAMINA_REGEN: 0.16,
    MAX_CARRY_SLOW: 0.38,    // speed lost at carryWeight = 1
    MAX_SLOPE: 1.25          // rise/run the player cannot walk up
  },

  SENTRY: {
    COUNT: 8,
    PATROL_SPEED: 2.6, CHASE_SPEED: 7.4,
    VIEW_RANGE: 24, VIEW_HALF_ANGLE: 0.62,   // radians (about 35 degrees each side)
    CROUCH_RANGE_FACTOR: 0.55,
    HEAR_RANGE: 15,                          // scaled by player.noise
    DETECT_SECONDS: 1.1,                     // time in view before a chase starts
    LOSE_SECONDS: 5,
    ZAP_RANGE: 2.2, ZAP_DAMAGE: 25, ZAP_COOLDOWN: 1.3,
    SHORT_DEPTH: 0.9                         // water this deep disables a sentry for good
  },

  LOOT: {
    // tier: value, weight (adds to carryWeight), seconds of holding E to open
    TIERS: {
      1: { value: 100, weight: 0.07, open: 0.6, name: 'Supply crate' },
      2: { value: 300, weight: 0.14, open: 1.2, name: 'Tech case' },
      3: { value: 900, weight: 0.28, open: 2.4, name: 'Relic' }
    },
    REACH: 2.4,              // how close the player must be
    SINK_DEPTH: 1.2          // a crate this far under water is lost
  },

  EXTRACT: { RADIUS: 5, HOLD_SECONDS: 3 },
  EMP: { CHARGES: 2, RADIUS: 13, STUN_SECONDS: 5 }
};

// One palette for world, characters and interface: dusk over a warm sea.
export const PALETTE = {
  skyTop: 0x1b2a4a, skyHorizon: 0xf2a65a, sun: 0xffd9a0, fog: 0xd99a72,
  sea: 0x1f7f96, seaDeep: 0x0e3b52, foam: 0xe8f6f4,
  sand: 0xe8d2a0, grass: 0x5f9e5a, grassDark: 0x3f7a48, rock: 0x7c7f8a, cliff: 0x5b5d68,
  trunk: 0x6b4a32, leaf: 0x3f8a5a, leafWarm: 0x8fae4a, ruin: 0xb9b2a3,
  wood: 0x8a6a45, boat: 0xd9603b,
  loot1: 0xffcf4a, loot2: 0x4ad6ff, loot3: 0xb06cff,
  sentry: 0xd8dde6, sentryDark: 0x3a4150, sentryEye: 0x39d0ff, alert: 0xff4d3d, suspicious: 0xffb020,
  beacon: 0x5cffb0, player: 0xf4efe6, playerAccent: 0xd9603b
};

export const CSS = {
  ink: '#f4efe6', dim: 'rgba(244,239,230,0.66)', panel: 'rgba(12,20,34,0.72)', line: 'rgba(244,239,230,0.22)',
  accent: '#5cffb0', warn: '#ffb020', danger: '#ff4d3d', gold: '#ffcf4a',
  font: "'Segoe UI', system-ui, -apple-system, Roboto, sans-serif",
  mono: "ui-monospace, 'Cascadia Mono', Consolas, monospace"
};

// ---------------------------------------------------------------------------------------------
// Character looks. The customise screen lists these; character.js builds from them.
// A "look" is { style, body, skin, hair, hairColor, outfit, outfitColor }, each an id from below.
// `style` picks the body that is drawn: 'realistic' is the sculpted, motion-captured model in
// vendor/models (avatar.js, browser only), 'custom' is the built-in character made from the rest.
export const LOOKS = {
  style: [
    { id: 'realistic', label: 'Realistic' },
    { id: 'custom', label: 'Custom' }
  ],
  body: [
    { id: 'male', label: 'Male' },
    { id: 'female', label: 'Female' }
  ],
  skin: [
    { id: 'porcelain', label: 'Porcelain', color: 0xf3d6c4 },
    { id: 'sand', label: 'Sand', color: 0xe2b48f },
    { id: 'honey', label: 'Honey', color: 0xc98f62 },
    { id: 'bronze', label: 'Bronze', color: 0xa66f45 },
    { id: 'umber', label: 'Umber', color: 0x7a4a2c },
    { id: 'ebony', label: 'Ebony', color: 0x4a2c1c }
  ],
  hair: [
    { id: 'short', label: 'Short' },
    { id: 'buzz', label: 'Buzz cut' },
    { id: 'curly', label: 'Curly' },
    { id: 'bob', label: 'Bob' },
    { id: 'long', label: 'Long' },
    { id: 'ponytail', label: 'Ponytail' },
    { id: 'high-ponytail', label: 'High ponytail' },   // tied high on the crown, swept fringe, loose strands
    { id: 'bun', label: 'Top bun' },
    { id: 'mohawk', label: 'Mohawk' },
    { id: 'bald', label: 'Bald' }
  ],
  hairColor: [
    { id: 'black', label: 'Black', color: 0x17130f },
    { id: 'brown', label: 'Brown', color: 0x4b2e1c },
    { id: 'auburn', label: 'Auburn', color: 0x8a3b1e },
    { id: 'blonde', label: 'Blonde', color: 0xd9b56a },
    { id: 'silver', label: 'Silver', color: 0xc9ccd2 },
    { id: 'teal', label: 'Teal', color: 0x2fb3a6 }
  ],
  outfit: [
    { id: 'explorer', label: 'Explorer' },   // field shirt, cargo trousers, boots
    { id: 'islander', label: 'Islander' },   // loose tee, shorts, sandals
    { id: 'diver', label: 'Diver' },         // fitted wetsuit with panel lines
    { id: 'street', label: 'Street' },       // hoodie, joggers, trainers
    { id: 'tactical', label: 'Tactical' },   // vest over long sleeves, combat trousers
    { id: 'drifter', label: 'Drifter' },     // long open coat over tee and trousers
    { id: 'runner', label: 'Island runner' } // cropped polo, chest harness, belt pouches, shorts, wrist wraps, sandals
  ],
  outfitColor: [
    { id: 'ember', label: 'Ember', primary: 0xd9603b, secondary: 0x3b3a40 },
    { id: 'reef', label: 'Reef', primary: 0x1f9aa6, secondary: 0x23303f },
    { id: 'moss', label: 'Moss', primary: 0x5f8a4a, secondary: 0x4a3b2a },
    { id: 'dune', label: 'Dune', primary: 0xd8c49a, secondary: 0x6b5a45 },
    { id: 'orchid', label: 'Orchid', primary: 0x9a5fd0, secondary: 0x2a2440 },
    { id: 'slate', label: 'Slate', primary: 0x5b6472, secondary: 0x1d2128 }
  ]
};

export const DEFAULT_LOOK = {
  style: 'realistic', body: 'female', skin: 'sand', hair: 'high-ponytail', hairColor: 'teal', outfit: 'runner', outfitColor: 'ember'
};

/** Returns a complete, valid look: unknown or missing ids fall back to DEFAULT_LOOK. */
export function normaliseLook(look) {
  const out = {};
  for (const key of Object.keys(DEFAULT_LOOK)) {
    const wanted = look && look[key];
    out[key] = LOOKS[key].some((o) => o.id === wanted) ? wanted : DEFAULT_LOOK[key];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Version 3: the pulse pistol, difficulty levels and player settings.

export const WEAPON = {
  MAG: 12,                 // rounds per magazine
  FIRE_INTERVAL: 0.17,     // seconds between shots while the trigger is held
  RELOAD_SECONDS: 1.5,
  RANGE: 80,
  DAMAGE: 34,
  WEAK_MULT: 2.5,          // hitting a sentry's eye
  SPREAD_HIP: 0.034,       // radians of random spread from the hip
  SPREAD_AIM: 0.006,       // while aiming down the sights
  SPREAD_MOVE: 0.02,       // added at full run speed
  SPREAD_PER_SHOT: 0.012,  // bloom added per shot, recovers quickly
  RECOIL_PITCH: 0.012,     // radians of camera kick per shot
  AIM_FOV: 42,             // field of view while aiming
  AIM_MOVE_FACTOR: 0.55,   // movement speed while aiming
  SHOT_HEAR_RANGE: 48,     // sentries this close hear a shot and investigate
  ASSIST_CONE: 0.075,      // radians: full-strength bullet magnetism bends a shot this far
  ASSIST_FRICTION: 0.55    // full-strength look slowdown while the crosshair is on a sentry
};

// Every number a difficulty changes lives here; modules receive the chosen entry as `difficulty`.
export const DIFFICULTIES = [
  {
    id: 'easy', label: 'Easy',
    blurb: 'Fewer sentries, a slow tide, strong aim assist and unlimited ammo.',
    runSeconds: 330, sentries: 5, heavies: 0, minAlive: 0, respawnSeconds: 0,
    sentryHp: 60, sentryDamage: 12, sentrySpeed: 0.85, detectFactor: 1.7, ranged: false,
    aimAssist: 1, infiniteAmmo: true, startReserve: 0, ammoBoxes: 0, medkits: 5, dropChance: 0.5,
    carrySlow: 0.2, markers: true, missedBoatKeeps: 0.75, scoreMult: 1
  },
  {
    id: 'normal', label: 'Normal',
    blurb: 'The intended run. Light aim assist; find ammo and reload.',
    runSeconds: 270, sentries: 8, heavies: 1, minAlive: 0, respawnSeconds: 0,
    sentryHp: 100, sentryDamage: 22, sentrySpeed: 1, detectFactor: 1.15, ranged: false,
    aimAssist: 0.45, infiniteAmmo: false, startReserve: 36, ammoBoxes: 7, medkits: 3, dropChance: 0.45,
    carrySlow: 0.3, markers: true, missedBoatKeeps: 0.5, scoreMult: 1.5
  },
  {
    id: 'hard', label: 'Hard',
    blurb: 'More and tougher sentries that are replaced when destroyed. Barely any aim assist.',
    runSeconds: 225, sentries: 11, heavies: 3, minAlive: 6, respawnSeconds: 14,
    sentryHp: 140, sentryDamage: 30, sentrySpeed: 1.1, detectFactor: 0.9, ranged: true,
    aimAssist: 0.15, infiniteAmmo: false, startReserve: 24, ammoBoxes: 6, medkits: 2, dropChance: 0.35,
    carrySlow: CFG.PLAYER.MAX_CARRY_SLOW, markers: false, missedBoatKeeps: 0.25, scoreMult: 2.5
  },
  {
    id: 'nightmare', label: 'Nightmare',
    blurb: 'The island is never clear: very strong sentries keep arriving. No aim assist, scarce ammo.',
    runSeconds: 200, sentries: 14, heavies: 5, minAlive: 10, respawnSeconds: 6,
    sentryHp: 230, sentryDamage: 42, sentrySpeed: 1.22, detectFactor: 0.7, ranged: true,
    aimAssist: 0, infiniteAmmo: false, startReserve: 12, ammoBoxes: 5, medkits: 1, dropChance: 0.3,
    carrySlow: CFG.PLAYER.MAX_CARRY_SLOW, markers: false, missedBoatKeeps: 0, scoreMult: 4
  }
];
export const DEFAULT_DIFFICULTY = 'normal';
export const difficultyById = (id) => DIFFICULTIES.find((d) => d.id === id) || DIFFICULTIES.find((d) => d.id === DEFAULT_DIFFICULTY);

// A respawned sentry must appear at least this far from the player and outside what they can see.
export const RESPAWN = { MIN_DISTANCE: 42, VIEW_HALF_ANGLE: 1.25 };

export const SETTINGS = {
  sensitivity: { label: 'Mouse sensitivity', min: 0.2, max: 3, step: 0.05, default: 1 },
  invertY: { label: 'Invert vertical look', default: false },
  aimToggle: { label: 'Aim: toggle instead of hold', default: false },
  fov: { label: 'Field of view', min: 50, max: 90, step: 1, default: 62 },
  volume: { label: 'Volume', min: 0, max: 1, step: 0.05, default: 0.8 },
  quality: { label: 'Graphics quality', options: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }], default: 'high' },
  shake: { label: 'Camera shake', default: true },
  cones: { label: 'Show sentry vision cones', default: true }
};

/** Returns complete, in-range settings: unknown or out-of-range values fall back to defaults. */
export function normaliseSettings(settings) {
  const out = {};
  for (const [key, spec] of Object.entries(SETTINGS)) {
    const value = settings ? settings[key] : undefined;
    if (spec.options) out[key] = spec.options.some((o) => o.id === value) ? value : spec.default;
    else if (typeof spec.default === 'boolean') out[key] = typeof value === 'boolean' ? value : spec.default;
    else out[key] = Number.isFinite(value) ? Math.min(spec.max, Math.max(spec.min, value)) : spec.default;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Version 4: the buggy and the motorboat.

export const VEHICLES = {
  CAR: {
    MAX_SPEED: 19,          // m/s forward on flat ground
    REVERSE_SPEED: 6,
    ACCEL: 11,              // m/s^2
    BRAKE: 24,
    DRAG: 2.2,              // coasting slowdown, m/s^2
    TURN_RATE: 1.9,         // rad/s at full lock and moderate speed
    MAX_SLOPE: 0.75,        // ground steeper than this (rise over run) cannot be climbed
    STALL_DEPTH: 0.7,       // water deeper than this kills the engine for the rest of the run
    ENTER_RADIUS: 3.2,
    RADIUS: 1.5,            // collision circle
    NOISE: 1.0,             // sentries hear it like a sprint, from further away
    RAM_SPEED: 8,
    RAM_DAMAGE: 120,
    CAMERA_DISTANCE: 8.5
  },
  BOAT: {
    MAX_SPEED: 14,
    REVERSE_SPEED: 4,
    ACCEL: 6,
    DRAG: 1.6,
    TURN_RATE: 1.3,
    MIN_DEPTH: 0.5,         // needs at least this much water under it to move
    ENTER_RADIUS: 4,
    RADIUS: 1.8,
    NOISE: 0.6,
    CAMERA_DISTANCE: 10
  }
};
