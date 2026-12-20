import { describe, expect, it } from 'vitest';
import { isWinFor, victoryHow } from './victory';

describe('victory helpers', () => {
  it('knows a win from a loss or a draw', () => {
    expect(isWinFor('1-0', 'white')).toBe(true);
    expect(isWinFor('0-1', 'black')).toBe(true);
    expect(isWinFor('1-0', 'black')).toBe(false);
    expect(isWinFor('1/2-1/2', 'white')).toBe(false);
    expect(isWinFor(undefined, 'white')).toBe(false);
  });

  it('says how the game was won, falling back to the final position', () => {
    expect(victoryHow('resignation')).toBe('resignation');
    expect(victoryHow('time')).toBe('time');
    expect(victoryHow('', 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3')).toBe('checkmate');
    expect(victoryHow('', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe('win');
    expect(victoryHow('something-new')).toBe('win');
  });
});
