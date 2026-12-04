// input.js — keyboard + mouse input for Echoes of the Void.
// One job: turn raw DOM events into the small, stable shape main.js and
// world.js consume. No game logic lives here, only key/pointer state.
//
// Contract (BUILD_SPEC.md):
//   ACTION_CONFIRM = 1, ACTION_PAUSE = 2, ACTION_SCAN = 4
//   createInput(canvas) -> { direction(), thrust(), brake(), boost(),
//                             takeActions(), takeChoice(), takeClick(), destroy() }
//   WASD/arrows: W/up thrust, A/D or left/right turn, S/down brake.
//   SPACE scan (and confirm on menus), SHIFT boost, P/Esc pause,
//   ENTER/SPACE confirm. Pointer click: confirm on menus, scan in play.
//   Keys 1/2/3 pick an upgrade card while the picker is open.
//   Handled keys get preventDefault; blur clears held keys.

export const ACTION_CONFIRM = 1;
export const ACTION_PAUSE = 2;
export const ACTION_SCAN = 4;

// Keys whose browser default (scrolling, page movement) we suppress while
// the game has focus. Space also activates focused buttons, so it must be
// in this list.
const HANDLED_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ',
  'Spacebar', 'Enter', 'Shift',
]);

export function createInput(canvas) {
  const held = new Set();
  let queuedActions = 0;
  let queuedChoice = -1; // upgrade pick: 0/1/2 for keys 1/2/3, -1 = none
  let lastClick = null;
  let destroyed = false;

  function keyOf(e) {
    // e.key for letters is layout-dependent case; normalise to lower case.
    return typeof e.key === 'string' ? e.key.toLowerCase() : '';
  }

  function onKeyDown(e) {
    const k = keyOf(e);
    if (HANDLED_KEYS.has(e.key) || HANDLED_KEYS.has(k)) {
      e.preventDefault();
    }
    if (e.repeat) {
      // Holding a key must not re-queue one-shot actions (scan/pause).
      held.add(k);
      return;
    }
    held.add(k);
    if (k === ' ' || k === 'enter') {
      queuedActions |= ACTION_CONFIRM;
      if (k === ' ') queuedActions |= ACTION_SCAN;
    } else if (k === 'p' || k === 'escape') {
      queuedActions |= ACTION_PAUSE;
    } else if (k === '1' || k === '2' || k === '3') {
      // Upgrade picker choice (only read while the picker is open).
      queuedChoice = k.charCodeAt(0) - 49;
    }
  }

  function onKeyUp(e) {
    held.delete(keyOf(e));
  }

  function onBlur() {
    held.clear();
  }

  function onPointerDown(e) {
    // A click is a one-shot event; main.js decides what it means for the
    // current screen (confirm on menus, scan pulse in play).
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    lastClick = {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
    e.preventDefault();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown);

  // Turn intent: -1 = turn left, 0 = straight, +1 = turn right.
  // A and D (or the arrow keys) steer; holding both cancels out.
  function direction() {
    const left = held.has('a') || held.has('arrowleft');
    const right = held.has('d') || held.has('arrowright');
    if (left && !right) return -1;
    if (right && !left) return 1;
    return 0;
  }

  function thrust() {
    return held.has('w') || held.has('arrowup');
  }

  function brake() {
    return held.has('s') || held.has('arrowdown');
  }

  function boost() {
    return held.has('shift');
  }

  // One-shot actions queued since the last call; reading clears them.
  function takeActions() {
    const actions = queuedActions;
    queuedActions = 0;
    return actions;
  }

  // The upgrade choice queued since the last call (0/1/2), or -1.
  // Reading clears it, so each keypress picks exactly once.
  function takeChoice() {
    const choice = queuedChoice;
    queuedChoice = -1;
    return choice;
  }

  // The most recent pointer click in canvas-logical coordinates, or null.
  // Reading clears it, so each click is consumed exactly once.
  function takeClick() {
    const click = lastClick;
    lastClick = null;
    return click;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    canvas.removeEventListener('pointerdown', onPointerDown);
    held.clear();
    queuedActions = 0;
    queuedChoice = -1;
    lastClick = null;
  }

  return { direction, thrust, brake, boost, takeActions, takeChoice, takeClick, destroy };
}
