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
