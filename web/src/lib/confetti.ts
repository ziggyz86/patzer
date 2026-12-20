// Confetti for solved puzzles and won games. canvas-confetti loads on the
// first celebration, not with the app, and skips itself under
// prefers-reduced-motion.
type Kind = 'clean' | 'solved' | 'best' | 'victory';

const COLORS = ['#ffd166', '#ff9f1c', '#81b64c', '#4ea8de', '#ef476f', '#ffffff'];
// A won game: mostly gold, the app's green and white, with a little colour.
const VICTORY_COLORS = ['#ffd766', '#ffc934', '#e6a700', '#81b64c', '#769656', '#ffffff', '#ffffff', '#4ea8de', '#ef476f'];
const VICTORY_MS = 3600;

let victoryTimer: number | null = null;
let victoryReset: (() => void) | null = null;
// Bumped by every start and stop, so a dismissal while canvas-confetti is
// still loading cancels the fireworks it would have started.
let victoryRun = 0;

/** `victoryMs`: how long the victory fireworks keep going (default 3.6 s). */
export async function celebrate(kind: Kind, victoryMs = VICTORY_MS): Promise<void> {
  const run = kind === 'victory' ? ++victoryRun : 0;
  try {
    const { default: confetti } = await import('canvas-confetti');
    const base = { colors: COLORS, disableForReducedMotion: true, zIndex: 60 };
    if (kind === 'victory') {
      // Fireworks: a burst every ~240 ms somewhere across the top of the
      // screen, each one a ring of sparks and stars that falls and fades.
      if (run !== victoryRun) return;
      if (victoryTimer !== null) window.clearTimeout(victoryTimer);
      victoryReset = () => confetti.reset();
      const end = Date.now() + victoryMs;
      const fw = { colors: VICTORY_COLORS, disableForReducedMotion: true, zIndex: 80, spread: 360, ticks: 90, gravity: 0.85, decay: 0.92 };
      const burst = () => {
        if (run !== victoryRun) return;
        const origin = { x: 0.1 + Math.random() * 0.8, y: 0.12 + Math.random() * 0.38 };
        void confetti({ ...fw, particleCount: 46, startVelocity: 26 + Math.random() * 10, origin, scalar: 0.9 });
        void confetti({ ...fw, particleCount: 12, startVelocity: 18, origin, shapes: ['star'], scalar: 1.3 });
        victoryTimer = Date.now() < end ? window.setTimeout(burst, 200 + Math.random() * 90) : null;
      };
      burst();
      return;
    }
    if (kind === 'solved') {
      // Solved after a miss: a smaller pop from the middle.
      void confetti({ ...base, particleCount: 45, spread: 60, startVelocity: 32, origin: { y: 0.6 } });
      return;
    }
    // Clean solve: both sides at once. A new Rush/Streak best keeps going a little longer.
    const shots = kind === 'best' ? 4 : 1;
    for (let i = 0; i < shots; i++) {
      window.setTimeout(() => {
        void confetti({ ...base, particleCount: 70, angle: 60, spread: 65, startVelocity: 55, origin: { x: 0, y: 0.75 } });
        void confetti({ ...base, particleCount: 70, angle: 120, spread: 65, startVelocity: 55, origin: { x: 1, y: 0.75 } });
      }, i * 280);
    }
    if (kind === 'best') void confetti({ ...base, particleCount: 120, spread: 100, startVelocity: 40, origin: { y: 0.45 }, shapes: ['star'], scalar: 1.2 });
  } catch {
    // No canvas (tests, old browsers): no confetti, nothing else changes.
  }
}

/** Ends the victory fireworks early (the overlay was dismissed). */
export function stopCelebration(): void {
  victoryRun++;
  if (victoryTimer !== null) window.clearTimeout(victoryTimer);
  victoryTimer = null;
  victoryReset?.();
  victoryReset = null;
}
