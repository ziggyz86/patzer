import { describe, expect, it } from 'vitest';
import { captureWeight, detectCapture } from './captureFx';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('detectCapture', () => {
  it('finds a plain capture', () => {
    const before = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
    const after = 'rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2';
    expect(detectCapture(before, after, ['e4', 'd5'])).toEqual({ square: 'd5', piece: 'p' });
  });

  it('finds en passant on the passed square', () => {
    const before = 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3';
    const after = 'rnbqkbnr/ppp1p1pp/5P2/3p4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3';
    expect(detectCapture(before, after, ['e5', 'f6'])).toEqual({ square: 'f5', piece: 'p' });
  });

  it('ignores quiet moves and castling', () => {
    expect(detectCapture(START, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', ['e2', 'e4'])).toBeNull();
    const before = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(detectCapture(before, 'r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1', ['e1', 'g1'])).toBeNull();
    expect(detectCapture(before, 'r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1', ['e1', 'h1'])).toBeNull();
  });

  it('ignores jumps through the move list and missing moves', () => {
    const later = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    expect(detectCapture(START, later, ['g8', 'f6'])).toBeNull();
    expect(detectCapture(START, later)).toBeNull();
  });
});

describe('captureWeight', () => {
  it('grows with the piece', () => {
    expect([captureWeight('p'), captureWeight('N'), captureWeight('b'), captureWeight('R'), captureWeight('q')]).toEqual([1, 2, 2, 3, 4]);
  });
});
