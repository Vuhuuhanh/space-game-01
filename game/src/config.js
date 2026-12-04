// Echoes of the Void — tuning constants (Phase 1).
// Single source of truth for every number the simulation, renderer and
// screenshot autopilot share. Change a value here, never inline elsewhere.

// Logical canvas size (screenshots are judged at this resolution).
export const FIELD = { width: 1280, height: 720 };

// World is a 6000x6000 square centred on the origin (wormhole at 0,0).
export const WORLD = { size: 6000 };

// Fixed simulation step: 60 ticks per second.
export const STEP = 1 / 60;

export const SHIP = {
  speed: 180, // cruise speed, units per second
  boost: 320, // boosted speed, units per second
  accel: 300, // thrust acceleration, units per second^2
  boostAccel: 540, // thrust acceleration while boosting
  turn: 3.4, // turn rate, radians per second
  radius: 14, // collision radius
  drag: 0.4, // velocity damping, per second
  invuln: 1.0, // seconds of invulnerability after an asteroid hit
};

export const SCANNER = {
  charges: 3, // max charges held
  regen: 22, // seconds to regenerate one charge
  radius: 420, // scan reveal radius, units
  light: 100, // ship light radius, units
};

export const ENERGY = {
  max: 100,
  drain: 0.5, // passive drain, per second
  boostDrain: 2.5, // extra drain while boosting, per second
  crystal: 18, // energy restored by one crystal
};

export const HULL = {
  max: 100,
  asteroidHit: 15, // hull lost per asteroid impact
};

// Zones are concentric rings around the origin.
export const ZONES = [
  { name: 'Silence', r: 900, color: '#35e0e6' },
  { name: 'Drift', r: 1800, color: '#ffb347' },
  { name: 'Abyss', r: 3000, color: '#ff4d6d' },
];

export const SCORES = {
  signal: 500,
  planet: 100,
  artifact: 150,
  anomaly: 250,
  escape: 1000, // plus remaining energy x5 and hull x2 on escape
};

export const PALETTE = {
  bg: '#04060d',
  nebulaA: '#0b1030',
  nebulaB: '#160a2e',
  star: '#dfe8ff',
  ship: '#e8f4ff',
  shipGlow: '#66d9ff',
  flame: '#ffb347',
  hud: '#cfe6ff',
  hudDim: '#7d94b8',
  logBg: 'rgba(6,12,24,0.72)',
  scan: '#7df9ff',
  signal: '#ffe066',
  wormhole: '#b78cff',
  crystal: '#5cf2c8',
  danger: '#ff5d73',
};

export const FONT = '"Segoe UI", system-ui, sans-serif';

// Upgrades (Phase 2): offered after signals 1 and 2, pick 1 of 3, once each.
// The trio is drawn deterministically from the seed + which signal, never
// from the live RNG, so the same seed always offers the same choices.
export const UPGRADES = [
  { id: 'deepEcho', name: 'Deep Echo', desc: '+35% scanner radius — one pulse sees much farther.' },
  { id: 'efficientCore', name: 'Efficient Core', desc: '−25% energy drain — the tank lasts longer.' },
  { id: 'ionDrive', name: 'Ion Drive', desc: '+20% speed and thrust — outrun the dark.' },
  { id: 'rapidRecharge', name: 'Rapid Recharge', desc: 'Scanner recharges in 15s instead of 22s.' },
  { id: 'reinforcedHull', name: 'Reinforced Hull', desc: '+25 max hull and repair 25 hull now.' },
  { id: 'resourceMagnet', name: 'Resource Magnet', desc: 'Crystals fly to the ship from 140u away.' },
];

export const UPGRADE_EFFECTS = {
  deepEcho: { scanRadiusMult: 1.35 },
  efficientCore: { drainMult: 0.75 },
  ionDrive: { speedMult: 1.2 },
  rapidRecharge: { regenSecs: 15 },
  reinforcedHull: { hullBonus: 25 },
  resourceMagnet: { magnetRange: 140 },
};

// Void Collapse (Phase 2): starts the instant signal 3 is recovered.
// The safe radius shrinks 3000 → 150 over 22 s; outside it the hull
// burns at 16/s. The wormhole at the origin is the only way out.
export const COLLAPSE = {
  duration: 22, // seconds the boundary takes to close in
  startRadius: 3000, // safe radius when the collapse starts
  endRadius: 150, // safe radius when the 22 s are up
  damagePerSec: 16, // hull lost per second outside the safe radius
};

// Signal spawn ranges from the origin, one per zone:
// Silence (0–900), Drift (900–1800), Abyss (1800–3000).
export const SIGNAL_RANGES = [
  [520, 680], // signal 1 — beyond the 420u scan radius, so the first discovery needs travel
  [1200, 1700], // signal 2
  [2300, 2700], // signal 3
];

export const CRYSTAL_NEAR_SIGNAL = 130; // a crystal is guaranteed this close to signals 1 and 3

export const BEST_KEY = 'echoes-of-the-void.best';

export const LOGS = [
  'We thought the darkness was empty. Then our instruments began receiving echoes of stars that no longer existed.',
  'The signals are not messages. They are anchors. Something beyond this universe is using them to find its way inside.',
  'If you have recovered all three anchors, it knows where you are. Return to the origin. Do not look back.',
];

export const COUNTS = {
  planets: 15,
  asteroids: 40,
  artifacts: 12,
  crystals: 15,
  wells: 5,
  anomalies: 6,
};
