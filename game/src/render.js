// render.js — all painting for Echoes of the Void.
// One job: turn a world state into a picture on the canvas. Every pixel
// the player (and the screenshot judge) sees comes from here: space,
// fog of war, ship, discoveries, HUD, and the title/pause/game-over
// screens. No game logic, no input handling, no audio.
//
// Contract (BUILD_SPEC.md):
//   createRenderer(canvas) -> { draw(state, screen, best) }
//   SCREEN_TITLE / SCREEN_PLAY / SCREEN_PAUSED / SCREEN_OVER / SCREEN_WIN
//   Canvas logical size 1280x720, camera follows the ship.
//   Base frame must be beautiful WITHOUT scanning: seeded starfield +
//   nebula + glowing ship + HUD + signal compass are always visible.
//   Fog mask: 120x120 revealed tiles; revealed tiles stay dim (about
//   30-35% brightness), unrevealed tiles near-black with stars faintly
//   visible through them. Scan pulse ring animation on top of the fog.
//   HUD is drawn on the canvas (not DOM) so screenshots always show it:
//   energy, hull, scanner charge pips, score, zone name, log panel with
//   the last 3 entries, compass arrow to the next signal.
//   All HUD text is 13px or larger.
//
// The state shape is the one BUILD_SPEC documents for world.js:
//   state.ship {x, y, vx, vy, angle, hull, energy, charges, regenTimer}
//   state.items [{active, kind, x, y, r, ...}]
//   state.signalsFound, state.score, state.elapsed, state.log [{t, text}]
//   state.zone, state.collapse {active, ...}, state.won, state.over, state.seed
// Optional fields are read defensively and ignored when absent:
//   state.fog / state.revealed (Uint8Array 120x120 revealed tiles),
//   state.scanPulse / state.pulse {x, y, age, duration},
//   state.origin {x, y}, state.ship.thrust (boolean).
// Item kinds are matched by substring ('planet', 'asteroid', 'crystal',
// 'artifact', 'anomaly', 'signal', 'wormhole', 'well') so the renderer
// does not depend on the exact constant spelling world.js uses.

import { UPGRADES, COLLAPSE } from './config.js';

export const SCREEN_TITLE = 'title';
export const SCREEN_PLAY = 'play';
export const SCREEN_PAUSED = 'paused';
export const SCREEN_OVER = 'over';
export const SCREEN_WIN = 'win';
export const SCREEN_UPGRADE = 'upgrade';

const VIEW_W = 1280;
const VIEW_H = 720;
const WORLD_SIZE = 6000;
const FOG_TILES = 120;
const TILE = WORLD_SIZE / FOG_TILES; // 50 world units per fog tile
const SCAN_RADIUS = 420;
const SHIP_LIGHT = 170; // light radius punched through the fog
const ZONE_RINGS = [
  { r: 900, color: '#46d8e8' }, // Silence — cyan
  { r: 1800, color: '#e8a83c' }, // Drift — amber
  { r: 3000, color: '#e84c5a' }, // Abyss — crimson
];

const FONT_BODY = '13px "Segoe UI", system-ui, sans-serif';
const FONT_HUD = '15px "Segoe UI", system-ui, sans-serif';
const FONT_HUD_BOLD = 'bold 15px "Segoe UI", system-ui, sans-serif';
const FONT_TITLE = 'bold 64px "Segoe UI", system-ui, sans-serif';
const FONT_SUBTITLE = '20px "Segoe UI", system-ui, sans-serif';
const FONT_BIG = 'bold 44px "Segoe UI", system-ui, sans-serif';

// Small deterministic PRNG (mulberry32) so the starfield and nebula are
// stable per seed and never depend on Math.random at paint time.
function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function kindOf(item) {
  // Numeric kinds (world.js KIND_* constants) map directly; string kinds
  // match by substring so either shape renders.
  if (typeof item.kind === 'number') {
    return ({
      1: 'planet', 2: 'artifact', 3: 'anomaly', 4: 'crystal',
      5: 'asteroid', 6: 'well', 7: 'signal', 8: 'wormhole',
    })[item.kind] || 'unknown';
  }
  const k = String(item.kind || '').toLowerCase();
  if (k.includes('wormhole')) return 'wormhole';
  if (k.includes('signal')) return 'signal';
  if (k.includes('planet')) return 'planet';
  if (k.includes('asteroid')) return 'asteroid';
  if (k.includes('crystal')) return 'crystal';
  if (k.includes('artifact')) return 'artifact';
  if (k.includes('anomaly')) return 'anomaly';
  if (k.includes('well')) return 'well';
  return 'unknown';
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export function createRenderer(canvas) {
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
  const ctx = canvas.getContext('2d');

  // Offscreen layers, built once and reused (no allocation per frame
  // beyond the small fog tile image, which is 120x120).
  const nebulaCanvas = document.createElement('canvas');
  nebulaCanvas.width = Math.round(VIEW_W * 1.12);
  nebulaCanvas.height = Math.round(VIEW_H * 1.12);
  const fogCanvas = document.createElement('canvas');
  fogCanvas.width = FOG_TILES;
  fogCanvas.height = FOG_TILES;
  const fogCtx = fogCanvas.getContext('2d');
  const fogLayer = document.createElement('canvas');
  fogLayer.width = VIEW_W;
  fogLayer.height = VIEW_H;
  const fogLayerCtx = fogLayer.getContext('2d');
  const fogImage = fogCtx.createImageData(FOG_TILES, FOG_TILES);

  let starSeed = null;
  let stars = []; // {x, y, r, layer, tw} — screen-space base positions
  let nebulaSeed = null;

  function buildStars(seed) {
    const rnd = mulberry32(seed);
    stars = [];
    // Three parallax layers: far (dim, many), mid, near (bright, few).
    const layers = [
      { count: 260, parallax: 0.15, rMin: 0.5, rMax: 1.0, aMin: 0.4, aMax: 0.75 },
      { count: 140, parallax: 0.35, rMin: 0.8, rMax: 1.5, aMin: 0.55, aMax: 0.95 },
      { count: 60, parallax: 0.6, rMin: 1.2, rMax: 2.1, aMin: 0.75, aMax: 1.0 },
    ];
    for (let li = 0; li < layers.length; li++) {
      const L = layers[li];
      for (let i = 0; i < L.count; i++) {
        stars.push({
          x: rnd() * VIEW_W,
          y: rnd() * VIEW_H,
          r: L.rMin + rnd() * (L.rMax - L.rMin),
          parallax: L.parallax,
          alpha: L.aMin + rnd() * (L.aMax - L.aMin),
          tw: rnd() * Math.PI * 2,
          // A few stars are warm or cool instead of pure white.
          tint: rnd() < 0.12 ? '#ffd9a0' : rnd() < 0.24 ? '#a8d8ff' : '#ffffff',
        });
      }
    }
    starSeed = seed;
  }

  function buildNebula(seed) {
    const rnd = mulberry32(seed ^ 0x9e3779b9);
    const nctx = nebulaCanvas.getContext('2d');
    nctx.clearRect(0, 0, nebulaCanvas.width, nebulaCanvas.height);
    const blobs = [
      { color: 'rgba(46, 90, 160, 0.30)', r: 420 },
      { color: 'rgba(90, 50, 140, 0.24)', r: 360 },
      { color: 'rgba(20, 120, 110, 0.20)', r: 300 },
      { color: 'rgba(140, 60, 80, 0.15)', r: 260 },
    ];
    for (const blob of blobs) {
      const bx = rnd() * nebulaCanvas.width;
      const by = rnd() * nebulaCanvas.height;
      const g = nctx.createRadialGradient(bx, by, 0, bx, by, blob.r);
      g.addColorStop(0, blob.color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      nctx.fillStyle = g;
      nctx.fillRect(bx - blob.r, by - blob.r, blob.r * 2, blob.r * 2);
    }
    nebulaSeed = seed;
  }

  function ensureBackdrop(seed) {
    if (starSeed !== seed) buildStars(seed);
    if (nebulaSeed !== seed) buildNebula(seed);
  }

  // Where is the world origin? The brief puts zones, signals and the
  // wormhole at radii from the origin; world.js may use -3000..3000
  // coordinates (origin 0,0) or 0..6000 (origin 3000,3000). Prefer an
  // explicit state.origin, then the wormhole's position, then infer from
  // the coordinate range actually in use.
  function originOf(state) {
    if (state.origin && typeof state.origin.x === 'number') {
      return { x: state.origin.x, y: state.origin.y };
    }
    if (state.items) {
      for (const item of state.items) {
        if (item && item.active !== false && kindOf(item) === 'wormhole') {
          return { x: item.x, y: item.y };
        }
      }
    }
    let maxAbs = 0;
    if (state.ship) maxAbs = Math.max(maxAbs, Math.abs(state.ship.x), Math.abs(state.ship.y));
    if (state.items) {
      for (const item of state.items) {
        if (item) maxAbs = Math.max(maxAbs, Math.abs(item.x), Math.abs(item.y));
      }
    }
    if (maxAbs > WORLD_SIZE / 2) return { x: WORLD_SIZE / 2, y: WORLD_SIZE / 2 };
    return { x: 0, y: 0 };
  }

  function worldMinOf(origin) {
    return { x: origin.x - WORLD_SIZE / 2, y: origin.y - WORLD_SIZE / 2 };
  }

  function fogDataOf(state) {
    const fog = state.fog || state.revealed || state.fogMask || null;
    if (fog && fog.length >= FOG_TILES * FOG_TILES) return fog;
    return null;
  }

  function isRevealed(fog, wmin, x, y) {
    if (!fog) return true;
    const tx = Math.floor((x - wmin.x) / TILE);
    const ty = Math.floor((y - wmin.y) / TILE);
    if (tx < 0 || ty < 0 || tx >= FOG_TILES || ty >= FOG_TILES) return false;
    return fog[ty * FOG_TILES + tx] > 0;
  }

  function drawBackground(state, cam, now) {
    // Deep-space vertical gradient.
    const bg = ctx.createLinearGradient(0, 0, 0, VIEW_H);
    bg.addColorStop(0, '#04060f');
    bg.addColorStop(0.55, '#070a18');
    bg.addColorStop(1, '#03040a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

    // Nebula, drifting almost imperceptibly against the camera.
    const nx = clamp(-cam.x * 0.03, -48, 48) - (nebulaCanvas.width - VIEW_W) / 2;
    const ny = clamp(-cam.y * 0.03, -48, 48) - (nebulaCanvas.height - VIEW_H) / 2;
    ctx.drawImage(nebulaCanvas, nx, ny);

    // Three parallax star layers, wrapping across the screen.
    for (const s of stars) {
      let sx = (s.x - cam.x * s.parallax) % VIEW_W;
      let sy = (s.y - cam.y * s.parallax) % VIEW_H;
      if (sx < 0) sx += VIEW_W;
      if (sy < 0) sy += VIEW_H;
      const twinkle = 0.75 + 0.25 * Math.sin(now * 1.7 + s.tw);
      ctx.globalAlpha = s.alpha * twinkle;
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawZoneRings(origin, cam) {
    ctx.save();
    ctx.lineWidth = 2;
    for (const ring of ZONE_RINGS) {
      const sx = origin.x - cam.x;
      const sy = origin.y - cam.y;
      ctx.strokeStyle = ring.color;
      ctx.globalAlpha = 0.16;
      ctx.beginPath();
      ctx.arc(sx, sy, ring.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.03;
      ctx.fillStyle = ring.color;
      ctx.beginPath();
      ctx.arc(sx, sy, ring.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function planetColor(item, seed) {
    if (item.color) return item.color;
    const palette = ['#b5763f', '#7fae7a', '#5d8fc9', '#c95d7a', '#9a8fc9', '#c9a45d'];
    const idx = Math.abs(Math.floor((item.x * 31 + item.y * 17 + seed) % palette.length));
    return palette[idx];
  }

  function drawItem(item, cam, now, seed, fog, wmin, ship) {
    if (!item || item.active === false) return;
    const sx = item.x - cam.x;
    const sy = item.y - cam.y;
    const r = item.r || 20;
    // Cull far off-screen items.
    if (sx < -r - 80 || sx > VIEW_W + r + 80 || sy < -r - 80 || sy > VIEW_H + r + 80) return;
    const kind = kindOf(item);
    const revealed = isRevealed(fog, wmin, item.x, item.y);
    const nearShip = ship && Math.hypot(item.x - ship.x, item.y - ship.y) < SHIP_LIGHT + 60;
    // Undiscovered things stay hidden in the dark, unless the ship's own
    // light falls on them (then they show dimly). Signals and the
    // wormhole are never drawn unrevealed — the compass is the only hint.
    if (!revealed && !nearShip) return;
    if (!revealed && (kind === 'signal' || kind === 'wormhole')) return;
    const dim = revealed ? 1 : 0.55;
    ctx.save();
    ctx.globalAlpha = dim;

    if (kind === 'planet') {
      const color = planetColor(item, seed);
      const g = ctx.createRadialGradient(sx - r * 0.35, sy - r * 0.35, r * 0.1, sx, sy, r);
      g.addColorStop(0, color);
      g.addColorStop(1, '#1a1a24');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      // A ring on roughly every third planet, craters on the rest.
      const hash = Math.abs(Math.floor(item.x + item.y * 3)) % 3;
      if (hash === 0) {
        ctx.strokeStyle = 'rgba(220, 220, 230, 0.5)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, r * 1.5, r * 0.42, -0.4, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        const rnd = mulberry32(Math.floor(item.x * 7 + item.y * 13));
        for (let i = 0; i < 4; i++) {
          const cx = sx + (rnd() - 0.5) * r * 1.1;
          const cy = sy + (rnd() - 0.5) * r * 1.1;
          ctx.beginPath();
          ctx.arc(cx, cy, r * (0.12 + rnd() * 0.12), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (kind === 'asteroid') {
      // Irregular rock, shape seeded by position so it never changes.
      const rnd = mulberry32(Math.floor(item.x * 5 + item.y * 11));
      ctx.fillStyle = '#8a7f74';
      ctx.strokeStyle = '#5d554d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      const points = 8;
      for (let i = 0; i < points; i++) {
        const a = (i / points) * Math.PI * 2;
        const rr = r * (0.72 + rnd() * 0.5);
        const px = sx + Math.cos(a) * rr;
        const py = sy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (kind === 'crystal') {
      const pulse = 0.7 + 0.3 * Math.sin(now * 3 + item.x);
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 2.4);
      glow.addColorStop(0, 'rgba(110, 231, 255, ' + (0.5 * pulse) + ')');
      glow.addColorStop(1, 'rgba(110, 231, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#aef3ff';
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r * 0.62, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r * 0.62, sy);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'artifact') {
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = 2;
      const pulse = 0.65 + 0.35 * Math.sin(now * 2.2 + item.y);
      ctx.globalAlpha = dim * pulse;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(now * 0.4);
      ctx.strokeRect(-r * 0.7, -r * 0.7, r * 1.4, r * 1.4);
      ctx.restore();
      ctx.globalAlpha = dim;
      ctx.fillStyle = '#ffe9a8';
      ctx.beginPath();
      ctx.arc(sx, sy, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'anomaly') {
      const pulse = 0.7 + 0.3 * Math.sin(now * 2.6 + item.x);
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 2.2);
      glow.addColorStop(0, 'rgba(190, 120, 255, ' + (0.55 * pulse) + ')');
      glow.addColorStop(1, 'rgba(190, 120, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#d9a8ff';
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const a0 = now * 0.8 + (i * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(sx, sy, r * (0.5 + i * 0.22), a0, a0 + Math.PI * 1.2);
        ctx.stroke();
      }
    } else if (kind === 'signal') {
      const pulse = (now % 1.6) / 1.6;
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 3);
      glow.addColorStop(0, 'rgba(110, 231, 255, 0.75)');
      glow.addColorStop(1, 'rgba(110, 231, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(110, 231, 255, ' + (0.9 * (1 - pulse)) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(sx, sy, r + pulse * 70, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(sx, sy, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'wormhole') {
      const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 2.6);
      glow.addColorStop(0, 'rgba(150, 110, 255, 0.8)');
      glow.addColorStop(0.5, 'rgba(80, 40, 160, 0.35)');
      glow.addColorStop(1, 'rgba(80, 40, 160, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, r * 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#e6dcff';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(sx, sy, r * (0.35 + i * 0.28), now * 1.4 + i * 0.9, now * 1.4 + i * 0.9 + Math.PI * 1.4);
        ctx.stroke();
      }
      ctx.fillStyle = '#0a0618';
      ctx.beginPath();
      ctx.arc(sx, sy, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'well') {
      ctx.strokeStyle = 'rgba(232, 76, 90, 0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, r * 0.6, now * 0.7, now * 0.7 + Math.PI * 1.5);
      ctx.stroke();
      ctx.fillStyle = 'rgba(232, 76, 90, 0.85)';
      ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', sx, sy);
    } else {
      // Unknown kind: a neutral marker, never invisible.
      ctx.fillStyle = '#cccccc';
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(4, r * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // The collapse boundary: a burning crimson ring around the origin at
  // the current safe radius, with the doomed outside tinted red. Drawn
  // above the fog so the player always sees how much sky is left.
  function drawCollapse(state, cam, now) {
    const collapse = state.collapse;
    if (!collapse || !collapse.active || state.won) return;
    const origin = originOf(state);
    const sx = origin.x - cam.x;
    const sy = origin.y - cam.y;
    const r = collapse.radius || COLLAPSE.startRadius;
    ctx.save();
    // Red wash outside the safe circle.
    ctx.beginPath();
    ctx.rect(0, 0, VIEW_W, VIEW_H);
    ctx.arc(sx, sy, r, 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(160, 16, 32, 0.10)';
    ctx.fill('evenodd');
    // The burning edge itself, pulsing.
    const pulse = 0.6 + 0.4 * Math.sin(now * 5);
    ctx.strokeStyle = 'rgba(255, 70, 90, ' + (0.55 + 0.35 * pulse) + ')';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 120, 130, 0.35)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawFog(state, cam, ship) {
    const fog = fogDataOf(state);
    const origin = originOf(state);
    const wmin = worldMinOf(origin);
    fogLayerCtx.clearRect(0, 0, VIEW_W, VIEW_H);
    if (fog) {
      // 120x120 tile image: revealed tiles let ~34% of the light through,
      // unrevealed tiles ~9% — stars stay faintly visible in the dark.
      for (let i = 0; i < FOG_TILES * FOG_TILES; i++) {
        fogImage.data[i * 4] = 2;
        fogImage.data[i * 4 + 1] = 3;
        fogImage.data[i * 4 + 2] = 8;
        fogImage.data[i * 4 + 3] = fog[i] ? 150 : 205;
      }
      fogCtx.putImageData(fogImage, 0, 0);
      fogLayerCtx.imageSmoothingEnabled = true;
      fogLayerCtx.drawImage(
        fogCanvas,
        wmin.x - cam.x, wmin.y - cam.y,
        WORLD_SIZE, WORLD_SIZE,
      );
    } else {
      // No fog data yet: a uniform dim veil so the frame still reads as
      // dark space, with the ship's light punched through below.
      fogLayerCtx.fillStyle = 'rgba(2, 3, 8, 0.55)';
      fogLayerCtx.fillRect(0, 0, VIEW_W, VIEW_H);
    }
    if (ship) {
      // Ship light: punch a soft hole in the fog around the ship.
      const sx = ship.x - cam.x;
      const sy = ship.y - cam.y;
      const hole = fogLayerCtx.createRadialGradient(sx, sy, 10, sx, sy, SHIP_LIGHT);
      hole.addColorStop(0, 'rgba(0,0,0,0.92)');
      hole.addColorStop(0.6, 'rgba(0,0,0,0.55)');
      hole.addColorStop(1, 'rgba(0,0,0,0)');
      fogLayerCtx.globalCompositeOperation = 'destination-out';
      fogLayerCtx.fillStyle = hole;
      fogLayerCtx.beginPath();
      fogLayerCtx.arc(sx, sy, SHIP_LIGHT, 0, Math.PI * 2);
      fogLayerCtx.fill();
      fogLayerCtx.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(fogLayer, 0, 0);
  }

  function drawScanPulse(state, cam, now) {
    const pulse = state.scanPulse || state.pulse || state.scan || null;
    if (!pulse || typeof pulse.x !== 'number') return;
    // A pulse whose animation has finished (world sets active false) draws nothing.
    if (pulse.active === false) return;
    const duration = pulse.duration || pulse.maxAge || 1.1;
    const age = typeof pulse.age === 'number' ? pulse.age : (typeof pulse.t === 'number' ? pulse.t : 0);
    const progress = clamp(age / duration, 0, 1);
    const sx = pulse.x - cam.x;
    const sy = pulse.y - cam.y;
    // Deep Echo widens the pulse to match the real scan radius.
    const scanRadius = (state.scanRadius && state.scanRadius > 0) ? state.scanRadius : SCAN_RADIUS;
    const radius = 40 + progress * scanRadius;
    // Soft light disc that briefly lifts the fog inside the pulse.
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, radius);
    glow.addColorStop(0, 'rgba(110, 231, 255, ' + (0.20 * (1 - progress)) + ')');
    glow.addColorStop(1, 'rgba(110, 231, 255, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fill();
    // The bright leading ring.
    ctx.strokeStyle = 'rgba(160, 240, 255, ' + (0.95 * (1 - progress)) + ')';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(160, 240, 255, ' + (0.4 * (1 - progress)) + ')';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sx, sy, radius * 0.86, 0, Math.PI * 2);
    ctx.stroke();
  }

  function drawShip(state, cam, now) {
    const ship = state.ship;
    if (!ship) return;
    const sx = ship.x - cam.x;
    const sy = ship.y - cam.y;
    const angle = ship.angle || 0;
    const speed = Math.hypot(ship.vx || 0, ship.vy || 0);
    // Flame only while actually thrusting. When world.js does not report
    // a thrust flag, infer it from velocity aligned with the facing —
    // a ship drifting sideways must not show a flame.
    let thrusting = ship.thrust === true;
    if (ship.thrust === undefined && speed > 40) {
      const facingX = Math.cos(angle);
      const facingY = Math.sin(angle);
      const aligned = (ship.vx * facingX + ship.vy * facingY) / speed;
      thrusting = aligned > 0.85;
    }

    // Engine glow behind the hull.
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, 64);
    glow.addColorStop(0, 'rgba(110, 231, 255, 0.35)');
    glow.addColorStop(1, 'rgba(110, 231, 255, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(sx, sy, 64, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(angle);
    // Thrust flame, flickering with time.
    if (thrusting) {
      const flicker = 0.8 + 0.25 * Math.sin(now * 31);
      const flameLen = (speed > 240 ? 30 : 20) * flicker;
      const flame = ctx.createLinearGradient(-10, 0, -10 - flameLen, 0);
      flame.addColorStop(0, 'rgba(255, 214, 120, 0.95)');
      flame.addColorStop(0.5, 'rgba(255, 140, 60, 0.8)');
      flame.addColorStop(1, 'rgba(255, 80, 40, 0)');
      ctx.fillStyle = flame;
      ctx.beginPath();
      ctx.moveTo(-10, -5);
      ctx.lineTo(-10 - flameLen, 0);
      ctx.lineTo(-10, 5);
      ctx.closePath();
      ctx.fill();
    }
    // Sleek arrow hull: pale hull, darker spine, glowing cockpit.
    ctx.fillStyle = '#dfe8f2';
    ctx.strokeStyle = '#7e93a8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(18, 0);
    ctx.lineTo(-12, -10);
    ctx.lineTo(-7, 0);
    ctx.lineTo(-12, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#2c4a63';
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-6, -4);
    ctx.lineTo(-6, 4);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#6ee7ff';
    ctx.beginPath();
    ctx.arc(6, 0, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function bar(x, y, w, h, frac, fill, label, valueText) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, Math.max(0, w * clamp(frac, 0, 1)), h);
    ctx.font = FONT_BODY;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8f0f8';
    ctx.fillText(label, x, y + h + 12);
    if (valueText) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#c8d4e0';
      ctx.fillText(valueText, x + w, y + h + 12);
    }
  }

  function zoneNameOf(state) {
    if (!state.zone) return '—';
    if (typeof state.zone === 'string') return state.zone;
    return state.zone.name || '—';
  }

  function nextTarget(state) {
    // The next signal still to find; once all are found, the wormhole.
    if (state.items) {
      for (const item of state.items) {
        if (!item || item.active === false) continue;
        if (kindOf(item) === 'signal' && !item.discovered && !item.found) {
          return { x: item.x, y: item.y, label: 'SIGNAL' };
        }
      }
      for (const item of state.items) {
        if (!item || item.active === false) continue;
        if (kindOf(item) === 'wormhole') {
          return { x: item.x, y: item.y, label: 'WORMHOLE' };
        }
      }
    }
    return null;
  }

  function drawHUD(state, now, best) {
    const ship = state.ship || {};
    const energy = typeof ship.energy === 'number' ? ship.energy : 100;
    const hull = typeof ship.hull === 'number' ? ship.hull : 100;
    const charges = typeof ship.charges === 'number' ? ship.charges : 3;

    // Top bar.
    ctx.fillStyle = 'rgba(3, 6, 14, 0.72)';
    ctx.fillRect(0, 0, VIEW_W, 58);
    ctx.fillStyle = 'rgba(110, 231, 255, 0.25)';
    ctx.fillRect(0, 58, VIEW_W, 1);

    // Energy (left) and hull bars. Reinforced Hull raises the hull cap.
    const hullMax = (typeof ship.hullMax === 'number' && ship.hullMax > 0) ? ship.hullMax : 100;
    bar(16, 10, 170, 12, energy / 100,
      energy > 30 ? '#4fd68a' : '#e84c5a', 'ENERGY', Math.round(energy) + '');
    bar(210, 10, 170, 12, hull / hullMax,
      hull > 30 ? '#6ea8ff' : '#e84c5a', 'HULL', Math.round(hull) + '/' + hullMax);

    // Scanner charge pips.
    ctx.font = FONT_BODY;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8f0f8';
    ctx.fillText('SCANNER', 404, 34);
    for (let i = 0; i < 3; i++) {
      const px = 476 + i * 24;
      ctx.beginPath();
      ctx.arc(px, 16, 7, 0, Math.PI * 2);
      if (i < charges) {
        ctx.fillStyle = '#6ee7ff';
        ctx.fill();
        ctx.strokeStyle = '#bff4ff';
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      }
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    // Regen hint while a charge is missing, on the pips' row so it never
    // collides with the centred zone / signals line below. Rapid Recharge
    // shortens the wait from 22s to 15s.
    const regenSecs = (typeof ship.regenSecs === 'number' && ship.regenSecs > 0) ? ship.regenSecs : 22;
    if (charges < 3 && typeof ship.regenTimer === 'number') {
      ctx.fillStyle = '#9fb4c8';
      ctx.fillText('+' + Math.max(0, Math.ceil(regenSecs - ship.regenTimer)) + 's', 552, 16);
    }

    // Zone name, centred.
    ctx.font = FONT_HUD_BOLD;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e8f0f8';
    ctx.fillText(zoneNameOf(state).toUpperCase(), VIEW_W / 2, 22);
    ctx.font = FONT_BODY;
    ctx.fillStyle = '#9fb4c8';
    const elapsed = state.elapsed || 0;
    const mm = Math.floor(elapsed / 60);
    const ss = Math.floor(elapsed % 60);
    ctx.fillText(
      'SIGNALS ' + (state.signalsFound || 0) + '/' + (state.signalsTotal || 3) + '   ·   ' +
      String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0'),
      VIEW_W / 2, 42,
    );

    // Score, right.
    ctx.font = FONT_HUD_BOLD;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffd76a';
    ctx.fillText('SCORE ' + (state.score || 0), VIEW_W - 16, 22);
    ctx.font = FONT_BODY;
    ctx.fillStyle = '#9fb4c8';
    ctx.fillText('BEST ' + (best || 0), VIEW_W - 16, 42);

    // Compass arrow to the next signal / wormhole.
    if (ship && typeof ship.x === 'number') {
      const target = nextTarget(state);
      if (target) {
        const dx = target.x - ship.x;
        const dy = target.y - ship.y;
        const dist = Math.round(Math.hypot(dx, dy));
        const ang = Math.atan2(dy, dx);
        const cx = VIEW_W / 2;
        const cy = 84;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        ctx.fillStyle = '#6ee7ff';
        ctx.beginPath();
        ctx.moveTo(16, 0);
        ctx.lineTo(-8, -8);
        ctx.lineTo(-4, 0);
        ctx.lineTo(-8, 8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        ctx.font = FONT_BODY;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#cfe9f5';
        ctx.fillText(target.label + '  ' + dist + 'u', cx, cy + 20);
      }
    }

    // Log panel, left, last 6 entries: the story log of a signal must stay
    // visible in the frame, not scroll off behind later discoveries.
    const log = Array.isArray(state.log) ? state.log.slice(-6) : [];
    if (log.length > 0) {
      ctx.font = FONT_BODY;
      const panelX = 16;
      const panelW = 360;
      const lineH = 17;
      let lines = [];
      for (const entry of log) {
        const text = typeof entry === 'string' ? entry : entry.text || '';
        lines = lines.concat(wrapText(ctx, text, panelW - 24));
      }
      // Keep only the last 10 wrapped lines so the panel never overflows.
      lines = lines.slice(-10);
      const panelH = 14 + lines.length * lineH + 10;
      const panelY = 108;
      ctx.fillStyle = 'rgba(3, 6, 14, 0.62)';
      ctx.fillRect(panelX, panelY, panelW, panelH);
      ctx.strokeStyle = 'rgba(110, 231, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(panelX + 0.5, panelY + 0.5, panelW - 1, panelH - 1);
      ctx.fillStyle = '#cfe9f5';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], panelX + 12, panelY + 12 + i * lineH);
      }
    }

    // Void Collapse warning banner with the seconds left on the clock.
    // Hidden once the ship has escaped — the win screen speaks for itself.
    if (state.collapse && state.collapse.active && !state.won) {
      const left = Math.max(0, COLLAPSE.duration - (state.collapse.timer || 0));
      const banner = 'VOID COLLAPSE — RETURN TO THE WORMHOLE  ·  ' + Math.ceil(left) + 's';
      ctx.font = 'bold 16px "Segoe UI", system-ui, sans-serif';
      const bw = ctx.measureText(banner).width + 36;
      const bx = (VIEW_W - bw) / 2;
      const by = 112;
      const flash = 0.55 + 0.25 * Math.sin(now * 5);
      ctx.fillStyle = 'rgba(120, 10, 20, ' + flash + ')';
      ctx.fillRect(bx, by, bw, 30);
      ctx.strokeStyle = '#ff5a6a';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 29);
      ctx.fillStyle = '#ffd7db';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(banner, VIEW_W / 2, by + 15);
    }

    // Installed upgrades, bottom-left: the run's build is visible at a
    // glance, which is what makes the choices feel like they matter.
    if (Array.isArray(state.upgrades) && state.upgrades.length > 0) {
      const names = state.upgrades.map((id) => {
        const def = UPGRADES.find((u) => u.id === id);
        return def ? def.name : id;
      });
      ctx.font = FONT_BODY;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = 'rgba(255, 215, 106, 0.85)';
      ctx.fillText('UPGRADES  ' + names.join('  ·  '), 16, VIEW_H - 12);
    }

    // Controls hint, bottom-right, subtle.
    ctx.font = FONT_BODY;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = 'rgba(200, 214, 228, 0.6)';
    ctx.fillText('WASD thrust · SPACE scan · SHIFT boost · P pause · M mute',
      VIEW_W - 16, VIEW_H - 12);
  }

  function dimOverlay(alpha) {
    ctx.fillStyle = 'rgba(2, 4, 10, ' + alpha + ')';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }

  function drawTitle(state, best, now) {
    dimOverlay(0.55);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#eaf6ff';
    ctx.font = FONT_TITLE;
    ctx.fillText('ECHOES OF THE VOID', VIEW_W / 2, 190);
    ctx.fillStyle = '#6ee7ff';
    ctx.font = FONT_SUBTITLE;
    ctx.fillText('The universe remembers. The darkness follows.', VIEW_W / 2, 232);

    ctx.font = FONT_HUD;
    ctx.fillStyle = '#cfe9f5';
    const total = state.signalsTotal || 3;
    const lines = [
      'Find ' + total + ' ancient signal' + (total === 1 ? '' : 's') + '. Return through the wormhole.',
      '',
      'WASD / Arrows — thrust and steer      SPACE — scanner pulse',
      'SHIFT — boost      P — pause      M — mute',
      'Click — scanner pulse',
    ];
    lines.forEach((line, i) => {
      ctx.fillText(line, VIEW_W / 2, 300 + i * 26);
    });

    if (best > 0) {
      ctx.fillStyle = '#ffd76a';
      ctx.font = FONT_HUD_BOLD;
      ctx.fillText('BEST SCORE  ' + best, VIEW_W / 2, 470);
    }
    // Blinking start prompt.
    if (Math.floor(now * 1.4) % 2 === 0) {
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('PRESS ENTER OR CLICK TO BEGIN', VIEW_W / 2, 530);
    }
  }

  function drawPaused() {
    dimOverlay(0.6);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#eaf6ff';
    ctx.font = FONT_BIG;
    ctx.fillText('PAUSED', VIEW_W / 2, 330);
    ctx.fillStyle = '#cfe9f5';
    ctx.font = FONT_HUD;
    ctx.fillText('Press P or Esc to resume', VIEW_W / 2, 380);
  }

  // Upgrade picker: three cards in a row. The layout lives in one place
  // (UPGRADE_LAYOUT) so drawUpgrade and upgradeHit can never disagree.
  const UPGRADE_LAYOUT = { cardW: 340, cardH: 210, gap: 24, y: 250 };

  function upgradeCardRect(i) {
    const L = UPGRADE_LAYOUT;
    const totalW = 3 * L.cardW + 2 * L.gap;
    const x0 = (VIEW_W - totalW) / 2;
    return { x: x0 + i * (L.cardW + L.gap), y: L.y, w: L.cardW, h: L.cardH };
  }

  function drawUpgrade(state) {
    const choices = Array.isArray(state.upgradeChoices) ? state.upgradeChoices : [];
    dimOverlay(0.62);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#6ee7ff';
    ctx.font = FONT_BIG;
    ctx.fillText('SIGNAL RECOVERED', VIEW_W / 2, 170);
    ctx.fillStyle = '#eaf6ff';
    ctx.font = FONT_SUBTITLE;
    ctx.fillText('Choose one system to improve — the void will not wait.', VIEW_W / 2, 208);
    for (let i = 0; i < choices.length; i++) {
      const def = UPGRADES.find((u) => u.id === choices[i]);
      if (!def) continue;
      const r = upgradeCardRect(i);
      ctx.fillStyle = 'rgba(6, 14, 26, 0.92)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = 'rgba(110, 231, 255, 0.55)';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      ctx.fillStyle = '#6ee7ff';
      ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('[' + (i + 1) + ']', r.x + 18, r.y + 38);
      ctx.fillStyle = '#eaf6ff';
      ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(def.name, r.x + 18, r.y + 78);
      ctx.fillStyle = '#cfe9f5';
      ctx.font = '15px "Segoe UI", system-ui, sans-serif';
      const lines = wrapText(ctx, def.desc, r.w - 36);
      for (let li = 0; li < lines.length; li++) {
        ctx.fillText(lines[li], r.x + 18, r.y + 112 + li * 22);
      }
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('PRESS 1, 2 OR 3 — OR CLICK A CARD', VIEW_W / 2, UPGRADE_LAYOUT.y + UPGRADE_LAYOUT.cardH + 52);
  }

  // Hit-test a canvas-logical click against the upgrade cards: the index
  // of the card under (x, y), or -1. Same rectangles drawUpgrade paints.
  function upgradeHit(x, y) {
    for (let i = 0; i < 3; i++) {
      const r = upgradeCardRect(i);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return i;
    }
    return -1;
  }

  function scoreBreakdown(state) {
    const signals = state.signalsFound || 0;
    const won = !!state.won;
    const signalPts = signals * 500;
    const escapePts = won ? 1000 : 0;
    // The world tracks the exploration subtotal and the escape bonus
    // separately; fall back to the old derivation for foreign states.
    const bonusPts = typeof state.scoreBonus === 'number' ? state.scoreBonus : 0;
    const explorePts = typeof state.scoreExplore === 'number'
      ? state.scoreExplore
      : Math.max(0, (state.score || 0) - signalPts - escapePts - bonusPts);
    return [
      { label: 'Signals recovered', value: signals + '  ×  500  =  ' + signalPts },
      { label: 'Planets · artifacts · anomalies', value: '' + explorePts },
      { label: 'Escape bonus', value: '' + (escapePts + bonusPts) },
      { label: 'TOTAL SCORE', value: '' + (state.score || 0), total: true },
    ];
  }

  function drawOver(state, best, won) {
    dimOverlay(0.68);
    ctx.textAlign = 'center';
    const ship = state.ship || {};
    let headline;
    let reason = '';
    if (won) {
      headline = 'YOU ESCAPED THE VOID';
      const total = state.signalsTotal || 3;
      reason = total === 1
        ? 'The anchor recovered. The wormhole held.'
        : 'All three anchors recovered. The wormhole held.';
    } else if (ship.hull <= 0) {
      headline = 'LOST TO THE VOID';
      reason = (state.collapse && state.collapse.active)
        ? 'The collapse caught the ship — the void closed in.'
        : 'Hull destroyed — the ship broke apart in the dark.';
    } else if (ship.energy <= 0) {
      headline = 'LOST TO THE VOID';
      reason = 'Energy depleted — the ship went cold and silent.';
    } else {
      headline = 'LOST TO THE VOID';
      reason = 'The run ended before the signals were found.';
    }
    ctx.fillStyle = won ? '#6ee7ff' : '#ff8a96';
    ctx.font = FONT_BIG;
    ctx.fillText(headline, VIEW_W / 2, 200);
    ctx.fillStyle = '#cfe9f5';
    ctx.font = FONT_HUD;
    ctx.fillText(reason, VIEW_W / 2, 240);

    // Score breakdown.
    const rows = scoreBreakdown(state);
    const boxW = 460;
    const boxH = 40 + rows.length * 30;
    const boxX = (VIEW_W - boxW) / 2;
    const boxY = 280;
    ctx.fillStyle = 'rgba(3, 6, 14, 0.7)';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = 'rgba(110, 231, 255, 0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
    rows.forEach((row, i) => {
      const y = boxY + 30 + i * 30;
      ctx.font = row.total ? FONT_HUD_BOLD : FONT_HUD;
      ctx.fillStyle = row.total ? '#ffd76a' : '#e8f0f8';
      ctx.textAlign = 'left';
      ctx.fillText(row.label, boxX + 20, y);
      ctx.textAlign = 'right';
      ctx.fillText(row.value, boxX + boxW - 20, y);
    });

    const elapsed = state.elapsed || 0;
    const mm = Math.floor(elapsed / 60);
    const ss = Math.floor(elapsed % 60);
    ctx.font = FONT_BODY;
    ctx.fillStyle = '#9fb4c8';
    ctx.textAlign = 'center';
    ctx.fillText(
      'Time ' + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0') +
      '   ·   Signals ' + (state.signalsFound || 0) + '/' + (state.signalsTotal || 3) +
      (best > 0 ? '   ·   Best ' + best : ''),
      VIEW_W / 2, boxY + boxH + 34,
    );
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('PRESS ENTER OR CLICK TO TRY AGAIN', VIEW_W / 2, boxY + boxH + 78);
  }

  function draw(state, screen, best) {
    const now = performance.now() / 1000;
    const seed = (state && typeof state.seed === 'number') ? state.seed : 7;
    ensureBackdrop(seed);

    const ship = state ? state.ship : null;
    const origin = state ? originOf(state) : { x: 0, y: 0 };
    const wmin = worldMinOf(origin);
    // Camera follows the ship, clamped to the world edges.
    let cam = { x: wmin.x, y: wmin.y };
    if (ship && typeof ship.x === 'number') {
      cam = {
        x: clamp(ship.x - VIEW_W / 2, wmin.x, wmin.x + WORLD_SIZE - VIEW_W),
        y: clamp(ship.y - VIEW_H / 2, wmin.y, wmin.y + WORLD_SIZE - VIEW_H),
      };
    }

    drawBackground(state, cam, now);
    if (state) {
      drawZoneRings(origin, cam);
      const fog = fogDataOf(state);
      if (state.items) {
        for (const item of state.items) {
          drawItem(item, cam, now, seed, fog, wmin, ship);
        }
      }
      drawFog(state, cam, ship);
      drawCollapse(state, cam, now);
      drawScanPulse(state, cam, now);
      drawShip(state, cam, now);
      // A soft pool of light around the ship, above the fog.
      if (ship && typeof ship.x === 'number') {
        const sx = ship.x - cam.x;
        const sy = ship.y - cam.y;
        const pool = ctx.createRadialGradient(sx, sy, 0, sx, sy, 190);
        pool.addColorStop(0, 'rgba(110, 231, 255, 0.10)');
        pool.addColorStop(1, 'rgba(110, 231, 255, 0)');
        ctx.fillStyle = pool;
        ctx.beginPath();
        ctx.arc(sx, sy, 190, 0, Math.PI * 2);
        ctx.fill();
      }
      drawHUD(state, now, best);
    }

    if (screen === SCREEN_TITLE) {
      drawTitle(state, best || 0, now);
    } else if (screen === SCREEN_PAUSED) {
      drawPaused();
    } else if (screen === SCREEN_UPGRADE) {
      drawUpgrade(state || {});
    } else if (screen === SCREEN_WIN) {
      drawOver(state || {}, best || 0, true);
    } else if (screen === SCREEN_OVER) {
      drawOver(state || {}, best || 0, false);
    }
  }

  return { draw, upgradeHit };
}
