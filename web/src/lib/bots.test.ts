import { describe, expect, it } from 'vitest';
import { maiaDifficulty, maiaRating } from './bots';

describe('Maia bot keys', () => {
  it('round-trips a rating through its difficulty key', () => {
    expect(maiaDifficulty(1500)).toBe('maia-1500');
    expect(maiaRating(maiaDifficulty(1900))).toBe(1900);
  });

  it('is not fooled by Stockfish tiers', () => {
    expect(maiaRating('medium')).toBeNull();
    expect(maiaRating('stockfish')).toBeNull();
  });
});
