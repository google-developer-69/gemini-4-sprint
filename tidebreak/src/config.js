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
