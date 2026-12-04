// Echoes of the Void — simulation core (Phase 2: the full V2.0 game).
// Pure deterministic simulation: same seed + same inputs = same states.
// No allocation after createWorld: items, the log pool and the reset snapshot
// are preallocated once; step() only mutates existing objects and numbers.
// Phase 2 scope: 3 sequential signals (one per zone), upgrades after
// signals 1 and 2, Void Collapse after signal 3, wormhole escape win,
// hull/energy/collapse lose. The upgrade trio offered after each signal is
// a pure function of the seed + which signal, never of the live RNG, so a
// run replays identically from its seed.
import {
  WORLD, SHIP, SCANNER, ENERGY, HULL, ZONES, SCORES, LOGS, COUNTS,
  UPGRADES, UPGRADE_EFFECTS, COLLAPSE, SIGNAL_RANGES, CRYSTAL_NEAR_SIGNAL,
} from './config.js';
import { createRandom } from './random.js';

// Item kinds.
export const KIND_PLANET = 1;
export const KIND_ARTIFACT = 2;
export const KIND_ANOMALY = 3;
export const KIND_CRYSTAL = 4;
export const KIND_ASTEROID = 5;
export const KIND_WELL = 6;
export const KIND_SIGNAL = 7;
export const KIND_WORMHOLE = 8;

// Event bit flags returned by step().
export const EVENT_NONE = 0;
export const EVENT_DISCOVER = 1;
export const EVENT_SIGNAL = 2;
export const EVENT_HIT = 4;
export const EVENT_OVER = 8;
export const EVENT_WIN = 16;
export const EVENT_CRYSTAL = 32;
export const EVENT_UPGRADE = 64; // an upgrade choice is waiting (main.js opens the picker)
export const EVENT_COLLAPSE = 128; // collapse damage ticked this step

const MAX_LOG = 8; // log panel keeps the last 8 entries
const LOG_POOL = 16; // pooled log objects, cycled so none in use is reused
const FOG_TILES = 120; // fog-of-war tile mask is 120x120 over the 6000-unit world
const FOG_TILE = WORLD.size / FOG_TILES; // 50 world units per fog tile
const DISCOVER_RANGE = 120; // proximity discovery range, units
const SIGNAL_RANGE = 140; // proximity range for the current signal
const CRYSTAL_RANGE = 44; // auto-collect range for crystals (140 with Resource Magnet)
const WORMHOLE_RANGE = 90; // escape activation range
const WELL_RANGE = 300; // gravity well pull range
const WELL_PULL = 90; // max pull acceleration, units per second^2
const PULSE_TIME = 1.2; // scan pulse ring animation lifetime, seconds
const HALF = WORLD.size / 2; // world extends -HALF..HALF on both axes
const ASTEROID_MIN = 250; // nothing spawns on top of the ship at origin
const EMPTY_INPUT = { thrust: false, turn: 0, boost: false, scan: false };

export function createWorld(random, seed = 0) {
  let rand;
  if (typeof random === 'function') {
    rand = random;
  } else {
    seed = random >>> 0;
    rand = createRandom(seed);
  }

  const total = COUNTS.planets + COUNTS.artifacts + COUNTS.anomalies
    + COUNTS.asteroids + COUNTS.crystals + COUNTS.wells + 4; // + 3 signals, wormhole

  // Preallocated item slots: fixed fields, reused for the life of the world.
  const items = [];
  for (let i = 0; i < total; i++) {
    items.push({
      active: true, kind: 0, x: 0, y: 0, r: 0, vx: 0, vy: 0,
      hue: 0, value: 0, seed: 0, discovered: false, revealed: false,
    });
  }

  // Reset snapshot: parallel arrays filled once at generation, copied back
  // by reset() so a new run is byte-identical without re-rolling the RNG.
  const snap = {
    active: new Uint8Array(total),
    kind: new Uint8Array(total),
    x: new Float64Array(total),
    y: new Float64Array(total),
    r: new Float64Array(total),
    vx: new Float64Array(total),
    vy: new Float64Array(total),
    hue: new Float64Array(total),
    value: new Float64Array(total),
    seed: new Float64Array(total),
    discovered: new Uint8Array(total),
    revealed: new Uint8Array(total),
  };

  // Pooled log entries ({t, text}); addLog cycles through them.
  const logPool = [];
  for (let i = 0; i < LOG_POOL; i++) logPool.push({ t: 0, text: '' });
  let logPoolIdx = 0;

  const state = {
    seed,
    ship: {
      x: 0, y: 0, vx: 0, vy: 0, angle: 0, r: SHIP.radius,
      hull: HULL.max, hullMax: HULL.max, energy: ENERGY.max,
      charges: SCANNER.charges, regenTimer: 0, regenSecs: SCANNER.regen,
      invuln: 0, thrust: false,
    },
    items,
    fog: new Uint8Array(FOG_TILES * FOG_TILES), // 1 = permanently revealed by a scan
    signalsFound: 0,
    signalsTotal: 3,
    score: 0,
    scoreExplore: 0, // planets / artifacts / anomalies subtotal, for the end screen
    scoreBonus: 0, // remaining-energy ×5 + hull ×2 bonus on escape
    elapsed: 0,
    log: [],
    zone: ZONES[0].name,
    collapse: { active: false, radius: COLLAPSE.startRadius, timer: 0, duration: COLLAPSE.duration, warned: false },
    pulse: { active: false, t: 0, x: 0, y: 0, age: 0, duration: PULSE_TIME },
    scanRadius: SCANNER.radius, // Deep Echo raises this to 567
    drainMult: 1, // Efficient Core lowers this to 0.75
    speedMult: 1, // Ion Drive raises this to 1.2
    magnetRange: CRYSTAL_RANGE, // Resource Magnet raises this to 140
    upgrades: [], // applied upgrade ids, in the order picked
    upgradePending: false, // true while the picker waits for a choice
    upgradeChoices: [], // ids offered by the pending picker (3, distinct)
    leftHome: false, // set once the ship has flown >200u from the origin
    won: false,
    over: false,
  };

  let wormhole = null;
  const signalItems = [null, null, null];

  const range = (a, b) => a + rand() * (b - a);
  const place = (minD, maxD) => {
    const a = rand() * Math.PI * 2;
    const d = range(minD, maxD);
    return [Math.cos(a) * d, Math.sin(a) * d];
  };

  function fill(idx, kind, x, y, r, value) {
    const it = items[idx];
    it.active = true;
    it.kind = kind;
    it.x = x;
    it.y = y;
    it.r = r;
    it.vx = 0;
    it.vy = 0;
    it.hue = rand();
    it.value = value;
    it.seed = rand();
    it.discovered = false;
    it.revealed = false;
    return it;
  }

  function generate() {
    let n = 0;
    // One signal per zone, sequential: only the current one can be found.
    // Signal 1 sits 520–680u out, beyond the 420u scan radius, so the first
    // discovery lands <30s but only after the player actually flies out.
    for (let s = 0; s < 3; s++) {
      const sa = rand() * Math.PI * 2;
      const sd = range(SIGNAL_RANGES[s][0], SIGNAL_RANGES[s][1]);
      signalItems[s] = fill(n++, KIND_SIGNAL, Math.cos(sa) * sd, Math.sin(sa) * sd, 16, SCORES.signal);
    }
    // Wormhole at the origin, dormant until signal 3 is recovered.
    wormhole = fill(n++, KIND_WORMHOLE, 0, 0, WORMHOLE_RANGE, 0);
    wormhole.active = false;
    for (let i = 0; i < COUNTS.planets; i++) {
      const p = place(300, HALF - 100);
      fill(n++, KIND_PLANET, p[0], p[1], range(26, 60), SCORES.planet);
    }
    for (let i = 0; i < COUNTS.artifacts; i++) {
      const p = place(400, HALF - 100);
      fill(n++, KIND_ARTIFACT, p[0], p[1], range(10, 16), SCORES.artifact);
    }
    for (let i = 0; i < COUNTS.anomalies; i++) {
      const p = place(600, HALF - 100);
      fill(n++, KIND_ANOMALY, p[0], p[1], range(18, 30), SCORES.anomaly);
    }
    let firstCrystal = null;
    let secondCrystal = null;
    for (let i = 0; i < COUNTS.crystals; i++) {
      const p = place(200, HALF - 200);
      const it = fill(n++, KIND_CRYSTAL, p[0], p[1], 10, 0);
      if (i === 0) firstCrystal = it;
      if (i === 1) secondCrystal = it;
    }
    // A crystal is guaranteed near signal 1 (the trip home starts with a
    // topped-up tank) and near signal 3 (fuel for the run back through
    // the collapse). Each is one of the already-placed crystals, moved.
    function nearSignal(crystal, signal) {
      const ca = rand() * Math.PI * 2;
      crystal.x = signal.x + Math.cos(ca) * CRYSTAL_NEAR_SIGNAL;
      crystal.y = signal.y + Math.sin(ca) * CRYSTAL_NEAR_SIGNAL;
    }
    if (firstCrystal) nearSignal(firstCrystal, signalItems[0]);
    if (secondCrystal) nearSignal(secondCrystal, signalItems[2]);
    for (let i = 0; i < COUNTS.asteroids; i++) {
      const p = place(ASTEROID_MIN, HALF - 50);
      const it = fill(n++, KIND_ASTEROID, p[0], p[1], range(8, 22), 0);
      const va = rand() * Math.PI * 2;
      const vs = range(5, 20);
      it.vx = Math.cos(va) * vs;
      it.vy = Math.sin(va) * vs;
    }
    for (let i = 0; i < COUNTS.wells; i++) {
      const p = place(600, HALF - 200);
      fill(n++, KIND_WELL, p[0], p[1], range(26, 40), 0);
    }
    takeSnapshot();
  }

  function takeSnapshot() {
    for (let i = 0; i < total; i++) {
      const it = items[i];
      snap.active[i] = it.active ? 1 : 0;
      snap.kind[i] = it.kind;
      snap.x[i] = it.x;
      snap.y[i] = it.y;
      snap.r[i] = it.r;
      snap.vx[i] = it.vx;
      snap.vy[i] = it.vy;
      snap.hue[i] = it.hue;
      snap.value[i] = it.value;
      snap.seed[i] = it.seed;
      snap.discovered[i] = it.discovered ? 1 : 0;
      snap.revealed[i] = it.revealed ? 1 : 0;
    }
  }

  function restoreSnapshot() {
    for (let i = 0; i < total; i++) {
      const it = items[i];
      it.active = snap.active[i] === 1;
      it.kind = snap.kind[i];
      it.x = snap.x[i];
      it.y = snap.y[i];
      it.r = snap.r[i];
      it.vx = snap.vx[i];
      it.vy = snap.vy[i];
      it.hue = snap.hue[i];
      it.value = snap.value[i];
      it.seed = snap.seed[i];
      it.discovered = snap.discovered[i] === 1;
      it.revealed = snap.revealed[i] === 1;
    }
  }

  function addLog(text) {
    const e = logPool[logPoolIdx];
    logPoolIdx = (logPoolIdx + 1) % LOG_POOL;
    e.t = state.elapsed;
    e.text = text;
    if (state.log.length >= MAX_LOG) state.log.shift();
    state.log.push(e);
  }

  // Paint the fog mask: every tile whose centre falls inside the radius
  // around (cx, cy) is revealed for good. Same tile mapping as the
  // renderer: tile = floor((coord + HALF) / 50), 0..119.
  function paintFog(cx, cy, radius) {
    const rTiles = Math.ceil(radius / FOG_TILE);
    const ctx = Math.floor((cx + HALF) / FOG_TILE);
    const cty = Math.floor((cy + HALF) / FOG_TILE);
    for (let ty = cty - rTiles; ty <= cty + rTiles; ty++) {
      if (ty < 0 || ty >= FOG_TILES) continue;
      for (let tx = ctx - rTiles; tx <= ctx + rTiles; tx++) {
        if (tx < 0 || tx >= FOG_TILES) continue;
        const dx = (tx + 0.5) * FOG_TILE - HALF - cx;
        const dy = (ty + 0.5) * FOG_TILE - HALF - cy;
        if (dx * dx + dy * dy <= radius * radius) state.fog[ty * FOG_TILES + tx] = 1;
      }
    }
  }

  function discoverItem(item) {
    item.discovered = true;
    item.revealed = true;
    paintFog(item.x, item.y, 120);
    state.score += item.value;
    state.scoreExplore += item.value;
    if (item.kind === KIND_PLANET) addLog('Planet charted (+' + item.value + ')');
    else if (item.kind === KIND_ARTIFACT) addLog('Artifact recovered (+' + item.value + ')');
    else if (item.kind === KIND_ANOMALY) addLog('Anomaly catalogued (+' + item.value + ')');
    return EVENT_DISCOVER;
  }

  // The current signal: the first one not yet recovered. Signals are
  // strictly sequential — a later signal can never be found early.
  function currentSignal() {
    if (state.signalsFound >= 3) return null;
    return signalItems[state.signalsFound];
  }

  // Pick 3 distinct upgrades the player does not have yet. Deterministic:
  // a fresh RNG seeded from the world seed + which signal this is, so the
  // same seed always offers the same trio for the same signal.
  function offerUpgrades() {
    const owned = state.upgrades;
    const pool = UPGRADES.filter((u) => owned.indexOf(u.id) < 0);
    const pickRand = createRandom((state.seed ^ Math.imul(state.signalsFound + 1, 0x9e3779b9)) >>> 0);
    const choices = [];
    const bag = pool.slice();
    while (choices.length < 3 && bag.length > 0) {
      const i = Math.floor(pickRand() * bag.length);
      choices.push(bag.splice(i, 1)[0].id);
    }
    return choices;
  }

  function discoverSignal(item) {
    item.discovered = true;
    item.revealed = true;
    paintFog(item.x, item.y, 200);
    state.signalsFound += 1;
    state.score += SCORES.signal;
    addLog(LOGS[state.signalsFound - 1]);
    if (state.signalsFound < 3) {
      // An upgrade is earned: the picker opens (main.js pauses the world
      // until the player chooses) with 3 fresh options.
      state.upgradeChoices = offerUpgrades();
      state.upgradePending = true;
      return EVENT_SIGNAL | EVENT_UPGRADE;
    }
    // Signal 3: the collapse begins and the wormhole opens at the origin.
    addLog('WARNING — VOID COLLAPSE INITIATED');
    addLog('Wormhole open at the origin. Return to escape.');
    wormhole.active = true;
    state.collapse.active = true;
    state.collapse.timer = 0;
    state.collapse.radius = COLLAPSE.startRadius;
    state.collapse.warned = false;
    return EVENT_SIGNAL;
  }

  // Apply the picked upgrade (index into state.upgradeChoices) and close
  // the picker. Called by main.js from the upgrade screen, or by the
  // screenshot autopilot, which always takes the first option.
  function applyUpgrade(choiceIndex) {
    if (!state.upgradePending) return null;
    const id = state.upgradeChoices[choiceIndex] || state.upgradeChoices[0];
    if (!id) {
      state.upgradePending = false;
      state.upgradeChoices = [];
      return null;
    }
    const fx = UPGRADE_EFFECTS[id] || {};
    if (fx.scanRadiusMult) state.scanRadius = Math.round(SCANNER.radius * fx.scanRadiusMult);
    if (fx.drainMult) state.drainMult = fx.drainMult;
    if (fx.speedMult) state.speedMult = fx.speedMult;
    if (fx.regenSecs) state.ship.regenSecs = fx.regenSecs;
    if (fx.hullBonus) {
      state.ship.hullMax += fx.hullBonus;
      state.ship.hull = Math.min(state.ship.hullMax, state.ship.hull + fx.hullBonus);
    }
    if (fx.magnetRange) state.magnetRange = fx.magnetRange;
    state.upgrades.push(id);
    state.upgradePending = false;
    state.upgradeChoices = [];
    const def = UPGRADES.find((u) => u.id === id);
    if (def) addLog('Upgrade installed: ' + def.name + '.');
    return id;
  }

  function reset() {
    restoreSnapshot();
    const s = state.ship;
    s.x = 0; s.y = 0; s.vx = 0; s.vy = 0; s.angle = 0;
    s.hull = HULL.max; s.hullMax = HULL.max; s.energy = ENERGY.max;
    s.charges = SCANNER.charges; s.regenTimer = 0; s.regenSecs = SCANNER.regen;
    s.invuln = 0; s.thrust = false;
    state.fog.fill(0);
    state.signalsFound = 0;
    state.score = 0;
    state.scoreExplore = 0;
    state.scoreBonus = 0;
    state.elapsed = 0;
    state.log.length = 0;
    state.zone = ZONES[0].name;
    state.collapse.active = false;
    state.collapse.radius = COLLAPSE.startRadius;
    state.collapse.timer = 0;
    state.collapse.warned = false;
    state.pulse.active = false;
    state.pulse.t = 0;
    state.scanRadius = SCANNER.radius;
    state.drainMult = 1;
    state.speedMult = 1;
    state.magnetRange = CRYSTAL_RANGE;
    state.upgrades.length = 0;
    state.upgradePending = false;
    state.upgradeChoices = [];
    state.leftHome = false;
    state.won = false;
    state.over = false;
  }

  function step(dt, input) {
    if (state.over) return EVENT_NONE;
    const inp = input || EMPTY_INPUT;
    const ship = state.ship;
    let events = EVENT_NONE;

    state.elapsed += dt;

    // Steering: turn rate is constant, thrust accelerates along facing.
    const turn = inp.turn || 0;
    ship.thrust = !!inp.thrust;
    if (turn !== 0) ship.angle += turn * SHIP.turn * dt;

    const boosting = !!(inp.boost && inp.thrust);
    if (inp.thrust) {
      const a = (boosting ? SHIP.boostAccel : SHIP.accel) * state.speedMult;
      ship.vx += Math.cos(ship.angle) * a * dt;
      ship.vy += Math.sin(ship.angle) * a * dt;
      const max = (boosting ? SHIP.boost : SHIP.speed) * state.speedMult;
      const sp = Math.hypot(ship.vx, ship.vy);
      if (sp > max) {
        const k = max / sp;
        ship.vx *= k;
        ship.vy *= k;
      }
    }
    // Braking (S / down arrow): strong extra drag, no reverse thrust.
    if (inp.brake) {
      const bk = Math.max(0, 1 - 2.5 * dt);
      ship.vx *= bk;
      ship.vy *= bk;
    }

    // Gravity wells pull the ship when it drifts too close.
    for (let i = 0; i < total; i++) {
      const it = items[i];
      if (it.kind !== KIND_WELL || !it.active) continue;
      const dx = it.x - ship.x;
      const dy = it.y - ship.y;
      const d = Math.hypot(dx, dy);
      if (d > 0 && d < WELL_RANGE) {
        const pull = WELL_PULL * (1 - d / WELL_RANGE) * dt;
        ship.vx += (dx / d) * pull;
        ship.vy += (dy / d) * pull;
      }
    }

    // Drag keeps drift visible but bounded; asteroids drift on their own.
    const dragK = 1 - SHIP.drag * dt;
    if (dragK > 0) { ship.vx *= dragK; ship.vy *= dragK; }
    for (let i = 0; i < total; i++) {
      const it = items[i];
      if (it.kind !== KIND_ASTEROID || !it.active) continue;
      it.x += it.vx * dt;
      it.y += it.vy * dt;
      if (it.x < -HALF || it.x > HALF) { it.vx = -it.vx; it.x = Math.max(-HALF, Math.min(HALF, it.x)); }
      if (it.y < -HALF || it.y > HALF) { it.vy = -it.vy; it.y = Math.max(-HALF, Math.min(HALF, it.y)); }
    }

    ship.x += ship.vx * dt;
    ship.y += ship.vy * dt;
    if (ship.x < -HALF) { ship.x = -HALF; ship.vx = Math.abs(ship.vx) * 0.5; }
    if (ship.x > HALF) { ship.x = HALF; ship.vx = -Math.abs(ship.vx) * 0.5; }
    if (ship.y < -HALF) { ship.y = -HALF; ship.vy = Math.abs(ship.vy) * 0.5; }
    if (ship.y > HALF) { ship.y = HALF; ship.vy = -Math.abs(ship.vy) * 0.5; }

    // Energy always drains; boosting costs extra. Empty tank ends the run.
    // Efficient Core multiplies the whole drain (passive + boost).
    ship.energy -= (ENERGY.drain + (boosting ? ENERGY.boostDrain : 0)) * state.drainMult * dt;

    // Scanner charges regenerate slowly; each scan is a decision.
    if (ship.charges < SCANNER.charges) {
      ship.regenTimer += dt;
      if (ship.regenTimer >= ship.regenSecs) {
        ship.charges += 1;
        ship.regenTimer -= ship.regenSecs;
      }
    } else {
      ship.regenTimer = 0;
    }

    if (state.pulse.active) {
      state.pulse.t += dt;
      state.pulse.age = state.pulse.t;
      if (state.pulse.t >= PULSE_TIME) state.pulse.active = false;
    }
    if (ship.invuln > 0) ship.invuln -= dt;

    // Void Collapse: the safe radius shrinks 3000 → 150 over 22 s, then
    // holds at 150. Outside it, the hull burns at 16/s.
    if (state.collapse.active) {
      state.collapse.timer += dt;
      const f = Math.min(1, state.collapse.timer / COLLAPSE.duration);
      state.collapse.radius = COLLAPSE.startRadius
        - (COLLAPSE.startRadius - COLLAPSE.endRadius) * f;
      const dOrigin = Math.hypot(ship.x, ship.y);
      if (dOrigin > state.collapse.radius) {
        ship.hull -= COLLAPSE.damagePerSec * dt;
        events |= EVENT_COLLAPSE;
        if (!state.collapse.warned) {
          state.collapse.warned = true;
          addLog('Outside the safe radius — the void is burning the hull!');
        }
      }
    }

    // Scan pulse: reveals everything in range, discovers what it touches,
    // and permanently paints the fog mask inside the radius.
    if (inp.scan && ship.charges > 0) {
      ship.charges -= 1;
      state.pulse.active = true;
      state.pulse.t = 0;
      state.pulse.age = 0;
      state.pulse.x = ship.x;
      state.pulse.y = ship.y;
      paintFog(ship.x, ship.y, state.scanRadius);
      const current = currentSignal();
      for (let i = 0; i < total; i++) {
        const it = items[i];
        if (!it.active) continue;
        const d = Math.hypot(it.x - ship.x, it.y - ship.y);
        if (d > state.scanRadius) continue;
        it.revealed = true;
        if (it.kind === KIND_SIGNAL) {
          if (current && it === current && !it.discovered) events |= discoverSignal(it);
        } else if (
          (it.kind === KIND_PLANET || it.kind === KIND_ARTIFACT || it.kind === KIND_ANOMALY)
          && !it.discovered
        ) {
          events |= discoverItem(it);
        }
      }
    }

    // Proximity pass: discoveries, crystal pickups, asteroid hits, escape.
    const current = currentSignal();
    for (let i = 0; i < total; i++) {
      const it = items[i];
      if (!it.active) continue;
      const dx = it.x - ship.x;
      const dy = it.y - ship.y;
      const d = Math.hypot(dx, dy);
      if (it.kind === KIND_PLANET || it.kind === KIND_ARTIFACT || it.kind === KIND_ANOMALY) {
        if (!it.discovered && d < DISCOVER_RANGE) events |= discoverItem(it);
      } else if (it.kind === KIND_SIGNAL) {
        if (current && it === current && !it.discovered && d < SIGNAL_RANGE) {
          events |= discoverSignal(it);
        }
      } else if (it.kind === KIND_CRYSTAL) {
        if (d < state.magnetRange) {
          it.active = false;
          ship.energy = Math.min(ENERGY.max, ship.energy + ENERGY.crystal);
          if (ship.charges < SCANNER.charges) ship.charges += 1;
          events |= EVENT_CRYSTAL;
        }
      } else if (it.kind === KIND_ASTEROID) {
        if (d < it.r + ship.r && ship.invuln <= 0) {
          ship.hull -= HULL.asteroidHit;
          ship.invuln = SHIP.invuln;
          if (d > 0) {
            ship.vx += (-dx / d) * 80;
            ship.vy += (-dy / d) * 80;
          }
          addLog('Hull breach — asteroid impact (-' + HULL.asteroidHit + ')');
          events |= EVENT_HIT;
        }
      } else if (it.kind === KIND_WORMHOLE) {
        // Escape only counts once the ship has actually left home and come
        // back: the wormhole sits at the spawn point, so without this the
        // run would end the instant the signal was found from the start.
        if (d < WORMHOLE_RANGE && !state.won && state.leftHome) {
          state.won = true;
          state.over = true;
          const bonus = Math.round(ship.energy) * 5 + Math.round(ship.hull) * 2;
          state.scoreBonus = bonus;
          state.score += SCORES.escape + bonus;
          addLog('Escape complete. The void lets go — for now. (+' + SCORES.escape + ' +' + bonus + ' bonus)');
          events |= EVENT_WIN | EVENT_OVER;
        }
      }
    }

    // Zone follows distance from the origin; leaving home arms the escape.
    const d0 = Math.hypot(ship.x, ship.y);
    if (d0 > 200) state.leftHome = true;
    state.zone = d0 < ZONES[0].r ? ZONES[0].name
      : d0 < ZONES[1].r ? ZONES[1].name : ZONES[2].name;

    // Lose conditions (checked after the win, so an escape on fumes counts).
    if (!state.won && (ship.hull <= 0 || ship.energy <= 0)) {
      if (ship.hull < 0) ship.hull = 0;
      if (ship.energy < 0) ship.energy = 0;
      state.over = true;
      addLog(ship.hull <= 0 ? 'Hull destroyed. The ship breaks apart in the dark.'
        : 'Energy depleted. The lights go out one by one.');
      events |= EVENT_OVER;
    }

    return events;
  }

  generate();
  state.reset = reset;
  state.step = step;
  state.applyUpgrade = applyUpgrade;
  state.currentSignal = currentSignal;
  return state;
}
