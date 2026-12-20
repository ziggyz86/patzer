// Confetti for solved puzzles. canvas-confetti loads on the first solve, not
// with the app, and skips itself under prefers-reduced-motion.
type Kind = 'clean' | 'solved' | 'best';

const COLORS = ['#ffd166', '#ff9f1c', '#81b64c', '#4ea8de', '#ef476f', '#ffffff'];

export async function celebrate(kind: Kind): Promise<void> {
  try {
    const { default: confetti } = await import('canvas-confetti');
    const base = { colors: COLORS, disableForReducedMotion: true, zIndex: 60 };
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
