// Echoes of the Void — boot and the one loop (Phase 1).
// Input is read once per frame, the world advances in fixed 1/60 s steps
// (several in a slow frame, none in a fast one), and the renderer paints
// what is there. The game moves between five screens: title, play, paused,
// upgrade picker (after signals 1 and 2) and game over (win and lose
// share the over screen).
//
// ?seed=N fixes the world. ?shot=cover|scan|signal|escape (with &seed=N)
// stages that scene instead of running the loop, paints it twice and sets
// window.__shotReady for a screenshot.
import { BEST_KEY, STEP, UPGRADES } from './config.js';
import { createRandom } from './random.js';
import { createWorld, EVENT_CRYSTAL, EVENT_DISCOVER, EVENT_HIT, EVENT_OVER, EVENT_SIGNAL, EVENT_UPGRADE, EVENT_WIN } from './world.js';
import { ACTION_CONFIRM, ACTION_PAUSE, ACTION_SCAN, createInput } from './input.js';
import { createAudio } from './audio.js';
import { createRenderer, SCREEN_OVER, SCREEN_PAUSED, SCREEN_PLAY, SCREEN_TITLE, SCREEN_UPGRADE, SCREEN_WIN } from './render.js';
import { stageShot } from './shots.js';

/** The longest frame the loop catches up on; a longer stall (a hidden tab) is dropped, not replayed. */
const MAX_FRAME = 0.25;

const params = new URLSearchParams(window.location.search);
const shot = params.get('shot');
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
const seed = Number.isInteger(seedParam) ? seedParam : Math.floor(Math.random() * 4294967296);

const canvas = document.getElementById('game');
const status = document.getElementById('status');
const world = createWorld(createRandom(seed), seed);
const renderer = createRenderer(canvas);
const audio = createAudio();

function readBest() {
  try {
    return Number.parseInt(window.localStorage.getItem(BEST_KEY) ?? '0', 10) || 0;
  } catch {
    return 0;
  }
}

function saveBest(value) {
  try {
    window.localStorage.setItem(BEST_KEY, String(value));
  } catch {
    // Storage can be off (private windows): the best score then lasts this visit only.
  }
}

function runShot(name) {
  const scene = stageShot(name, world);
  let painted = 0;
  function paint() {
    renderer.draw(world, scene.screen, scene.best);
    painted += 1;
    if (painted < 2) requestAnimationFrame(paint);
    else window.__shotReady = true;
  }
  requestAnimationFrame(paint);
}

function runGame() {
  const input = createInput(canvas);
  let screen = SCREEN_TITLE;
  let best = readBest();
  let accumulator = 0;
  let last = performance.now();
  // A mouse click in play queues a scan for the next world step.
  let pendingScan = false;

  // Screen readers (and anyone watching the page's text) hear the screen changes and each event.
  function announce(message) {
    status.textContent = message;
  }

  function startGame() {
    world.reset();
    accumulator = 0;
    pendingScan = false;
    screen = SCREEN_PLAY;
    announce('Playing. Find the ancient signal, then return to the wormhole.');
  }

  function endGame(won) {
    screen = won ? SCREEN_WIN : SCREEN_OVER;
    if (world.score > best) {
      best = world.score;
      saveBest(best);
    }
    if (won) {
      audio.win();
      announce(`Escaped. Score ${world.score}. Best ${best}.`);
    } else {
      audio.lose();
      announce(`Game over. Score ${world.score}. Best ${best}.`);
    }
  }

  // One-shot actions for this frame. Returns true when the game was just
  // started, so the frame's step can drop the scan bit Space also queued:
  // the Space that starts the game must not also fire a scan pulse, or a
  // scan from the spawn point could discover signal 1 for free.
  // `choice` is the upgrade pick (0/1/2) queued by keys 1/2/3, or -1.
  function handleActions(actions, click, choice) {
    if (screen === SCREEN_UPGRADE) {
      // The world is paused while the picker is open; a key or a click
      // on a card installs the upgrade and resumes play.
      let pick = choice;
      if (pick < 0 && click) pick = renderer.upgradeHit(click.x, click.y);
      if (pick >= 0) {
        const id = world.applyUpgrade(pick);
        if (id) {
          const def = UPGRADES.find((u) => u.id === id);
          audio.discover();
          announce('Upgrade installed: ' + (def ? def.name : id) + '.');
        }
        screen = SCREEN_PLAY;
      }
      return false;
    }
    if (click && screen === SCREEN_PLAY) {
      pendingScan = true;
      audio.scan();
    } else if ((actions & ACTION_CONFIRM) && (screen === SCREEN_TITLE || screen === SCREEN_OVER || screen === SCREEN_WIN)) {
      audio.unlock();
      startGame();
      return true;
    } else if ((actions & ACTION_PAUSE) && screen === SCREEN_PLAY) {
      screen = SCREEN_PAUSED;
      announce('Paused.');
    } else if ((actions & (ACTION_PAUSE | ACTION_CONFIRM)) && screen === SCREEN_PAUSED) {
      screen = SCREEN_PLAY;
      announce('Playing.');
    }
    return false;
  }

  function step(actions) {
    if (screen === SCREEN_TITLE) {
      // The title screen's backdrop: the world drifts, nothing scores, and
      // the ship cannot die while the player is still reading the title.
      world.step(STEP, { thrust: false, turn: 0, boost: false, brake: false, scan: false });
      world.ship.hull = 100;
      world.ship.energy = 100;
      if (world.over) world.reset();
      return;
    }
    const scan = ((actions & ACTION_SCAN) !== 0) || pendingScan;
    pendingScan = false;
    const events = world.step(STEP, {
      thrust: input.thrust(),
      turn: input.direction(),
      boost: input.boost(),
      brake: input.brake(),
      scan,
    });
    if (events & EVENT_SIGNAL) {
      audio.discover();
      if (events & EVENT_UPGRADE) {
        // Signals 1 and 2 earn an upgrade: the world pauses on the picker
        // until the player chooses (step() stops being called for this
        // screen, so no energy drains while they decide).
        screen = SCREEN_UPGRADE;
        announce('Ancient signal recovered. Choose an upgrade — press 1, 2 or 3.');
      } else {
        announce('Ancient signal recovered. The void is collapsing — return to the wormhole.');
      }
    } else if (events & EVENT_DISCOVER) {
      audio.discover();
    }
    if (events & EVENT_CRYSTAL) audio.crystal();
    if (events & EVENT_HIT) {
      audio.hit();
      announce(world.ship.hull <= 25 ? 'Hull critical.' : 'Hull breach. Asteroid impact.');
    }
    if (events & EVENT_WIN) endGame(true);
    else if (events & EVENT_OVER) endGame(false);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    accumulator += Math.min((now - last) / 1000, MAX_FRAME);
    last = now;
    // Read the one-shot actions, the upgrade pick and the click exactly
    // once per frame.
    const actions = input.takeActions();
    const choice = input.takeChoice();
    const click = input.takeClick();
    const justStarted = handleActions(actions, click, choice);
    const playActions = justStarted ? (actions & ~ACTION_SCAN) : actions;
    if (screen === SCREEN_TITLE || screen === SCREEN_PLAY) {
      while (accumulator >= STEP && (screen === SCREEN_TITLE || screen === SCREEN_PLAY)) {
        step(playActions);
        accumulator -= STEP;
      }
    } else {
      accumulator = 0;
    }
    renderer.draw(world, screen, best);
  }

  // Leaving the tab pauses a running game rather than letting energy drain unseen.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && screen === SCREEN_PLAY) {
      screen = SCREEN_PAUSED;
      announce('Paused.');
    }
  });

  announce('Echoes of the Void. Press Space or click to start.');
  requestAnimationFrame(frame);
}

if (shot) runShot(shot);
else runGame();
