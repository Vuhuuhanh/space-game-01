// audio.js — sound effects for Echoes of the Void.
// One job: turn game events into sound. WebAudio oscillators only; no
// audio files, no network, nothing fetched. The AudioContext is created
// lazily on the first user gesture (or the first sound request after one),
// so the game never touches audio before the player interacts.
//
// Contract (BUILD_SPEC.md):
//   createAudio() -> { scan, discover, hit, crystal, win, lose,
//                      toggleMute, setMuted, isMuted, unlock }
//   M toggles mute. Every method is safe to call before init and safe to
//   call when audio is unavailable — it simply does nothing.

export function createAudio() {
  let ctx = null;
  let master = null;
  let muted = false;
  let gestureHooked = false;

  // Create (or resume) the context. Called from inside sound methods and
  // from the first-gesture hook; never at module load or construction.
  function ensure() {
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.5;
        master.connect(ctx.destination);
      }
      if (ctx.state === 'suspended') {
        // Resume is async and may need a gesture; a rejection is harmless.
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  // Unlock audio on the very first gesture anywhere on the page, so the
  // first in-game sound is never swallowed by autoplay policy.
  function hookGesture() {
    if (gestureHooked) return;
    gestureHooked = true;
    const unlock = () => {
      ensure();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }
  hookGesture();

  // One oscillator voice: a tone that slides in frequency and fades out.
  // `when` is a delay in seconds from now.
  function tone(freq, endFreq, dur, type, vol, when) {
    if (!ensure() || !ctx || !master) return;
    try {
      const t0 = ctx.currentTime + (when || 0);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (endFreq && endFreq !== freq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), t0 + dur);
      }
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch (err) {
      // Audio must never break the game loop.
    }
  }

  // Scanner pulse: a rising sweep with a soft ping at the top.
  function scan() {
    tone(280, 920, 0.55, 'sine', 0.22, 0);
    tone(1240, 1240, 0.18, 'sine', 0.10, 0.42);
  }

  // Discovery: a warm three-note chime, the reward sound of the game.
  function discover() {
    tone(523.25, 523.25, 0.35, 'sine', 0.22, 0);
    tone(659.25, 659.25, 0.35, 'sine', 0.22, 0.12);
    tone(783.99, 783.99, 0.6, 'sine', 0.24, 0.24);
  }

  // Asteroid impact: a low thud with a short harsh edge.
  function hit() {
    tone(140, 55, 0.25, 'square', 0.22, 0);
    tone(90, 45, 0.3, 'sine', 0.28, 0.02);
  }

  // Energy crystal: a single bright ping.
  function crystal() {
    tone(1174.66, 1567.98, 0.28, 'sine', 0.18, 0);
    tone(1567.98, 1567.98, 0.2, 'sine', 0.08, 0.06);
  }

  // Win: an ascending arpeggio that resolves upward.
  function win() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    notes.forEach((f, i) => tone(f, f, 0.5, 'sine', 0.2, i * 0.13));
    tone(261.63, 261.63, 0.9, 'triangle', 0.12, 0);
  }

  // Lose: a slow descending pair of low tones.
  function lose() {
    tone(220, 110, 0.7, 'triangle', 0.22, 0);
    tone(164.81, 82.41, 1.0, 'triangle', 0.2, 0.35);
  }

  function setMuted(value) {
    muted = !!value;
    if (master) {
      try {
        master.gain.value = muted ? 0 : 0.5;
      } catch (err) {
        // Ignore; gain will be applied on the next ensure().
      }
    }
  }

  function toggleMute() {
    setMuted(!muted);
    return muted;
  }

  function isMuted() {
    return muted;
  }

  // M toggles mute. This listener is the only keyboard handling in audio;
  // movement keys live in input.js.
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const k = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    if (k === 'm') toggleMute();
  });

  return {
    scan, discover, hit, crystal, win, lose,
    toggleMute, setMuted, isMuted, unlock: ensure,
  };
}
