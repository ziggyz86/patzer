import type { Difficulty } from '../types';

/** The rating of a human-like Maia bot (`maia-1500` → 1500), else null. */
export function maiaRating(difficulty: string): number | null {
  const m = /^maia-(\d{4})$/.exec(difficulty);
  return m ? Number(m[1]) : null;
}

/** The difficulty key the server expects for a Maia rating. */
export function maiaDifficulty(rating: number): Difficulty {
  return `maia-${rating}`;
}
