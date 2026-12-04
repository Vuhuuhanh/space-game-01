// The screenshot scenes behind ?shot=cover|scan|signal|escape. Each one
// plays the real rules forward from a fresh world for a fixed number of
// steps, steered by a simple autopilot (turn toward the target, thrust,
// scan when in range), so the frame is what a short game really looks like
// and the same seed always gives the same frame.
import { STEP } from './config.js';
import { EVENT_OVER, EVENT_SIGNAL, EVENT_WIN } from './world.js';
import { SCREEN_OVER, SCREEN_PLAY, SCREEN_TITLE, SCREEN_WIN } from './render.js';

const COVER_SECONDS = 5;
const SCAN_SECONDS = 16;
const SIGNAL_LIMIT_SECONDS = 90;
const ESCAPE_LIMIT_SECONDS = 240;

/** Steer toward (tx, ty): turn to face the target, thrust when roughly aligned. */
function steerTo(state, tx, ty) {
  const ship = state.ship;
  const want = Math.atan2(ty - ship.y, tx - ship.x);
  let diff = want - ship.angle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const turn = diff > 0.15 ? 1 : diff < -0.15 ? -1 : 0;
  return { thrust: Math.abs(diff) < 1.2, turn, boost: false, brake: false, scan: false };
}

/** The current signal item (Phase 1 has exactly one), or null. */
function currentSignal(state) {
  for (const item of state.items) {
    if (item.kind === 7 && item.active) return item; // KIND_SIGNAL
  }
  return null;
}

/**
 * Set `world` to the named scene (cover, scan, signal or escape; any other
 * name is cover) and return the screen to draw over it and the best score
 * to show.
 */
export function stageShot(name, world) {
  world.reset();
  const idle = { thrust: false, turn: 0, boost: false, brake: false, scan: false };
  if (name !== 'scan' && name !== 'signal' && name !== 'escape') {
    // Cover: the title screen over a live world that drifts for a while.
    // Present a fresh ship: full energy and hull, whatever the drift did.
    for (let i = 0; i < COVER_SECONDS / STEP; i++) world.step(STEP, idle);
    world.ship.energy = 100;
    world.ship.hull = 100;
    return { screen: SCREEN_TITLE, best: 0 };
  }

  const signal = currentSignal(world);
  if (!signal) return { screen: SCREEN_TITLE, best: 0 };

  if (name === 'scan') {
    // Fly toward signal 1, then fire one scan pulse and freeze mid-pulse
    // so the frame shows the reveal: planets and the beacon lighting up.
    for (let i = 0; i < SCAN_SECONDS / STEP; i++) {
      const input = steerTo(world, signal.x, signal.y);
      const d = Math.hypot(signal.x - world.ship.x, signal.y - world.ship.y);
      if (d < 380) input.scan = true;
      const events = world.step(STEP, input);
      if (events & EVENT_SIGNAL) break;
      if (world.pulse.active) break;
    }
    // Let the pulse ring expand for a few frames so it reads in the shot.
    for (let i = 0; i < 18; i++) world.step(STEP, idle);
    return { screen: SCREEN_PLAY, best: world.score };
  }

  if (name === 'signal') {
    // Fly to signal 1 and recover it, then freeze on the discovery: the
    // story log is visible in the log panel and the wormhole has opened.
    for (let i = 0; i < SIGNAL_LIMIT_SECONDS / STEP; i++) {
      const input = steerTo(world, signal.x, signal.y);
      const d = Math.hypot(signal.x - world.ship.x, signal.y - world.ship.y);
      if (d < 380) input.scan = true;
      const events = world.step(STEP, input);
      if (events & EVENT_SIGNAL) break;
      if (events & EVENT_OVER) break;
    }
    return { screen: SCREEN_PLAY, best: world.score };
  }

  // Escape: recover signal 1, then fly home to the wormhole and win.
  // If the signal was found without leaving home (a scan from the spawn
  // point), first fly out toward it so the escape can count at all.
  for (let i = 0; i < ESCAPE_LIMIT_SECONDS / STEP; i++) {
    let target;
    if (world.signalsFound === 0) target = signal;
    else if (!world.leftHome) target = signal;
    else target = { x: 0, y: 0 };
    const input = steerTo(world, target.x, target.y);
    const d = Math.hypot(target.x - world.ship.x, target.y - world.ship.y);
    if (world.signalsFound === 0 && d < 380) input.scan = true;
    const events = world.step(STEP, input);
    if (events & EVENT_WIN) break;
    if (events & EVENT_OVER) break;
  }
  return { screen: world.won ? SCREEN_WIN : SCREEN_OVER, best: world.score };
}
