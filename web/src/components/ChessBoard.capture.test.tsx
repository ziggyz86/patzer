// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';

// A queen capture shakes the board. chessground puts its own classes on the
// element it is given (cg-wrap, orientation-…); the shake must not replace
// them, or the board loses its pieces and theme and goes blank.
const api = { set: vi.fn(), setShapes: vi.fn(), redrawAll: vi.fn(), destroy: vi.fn() };
vi.mock('chessground', () => ({
  Chessground: vi.fn((el: HTMLElement) => { el.classList.add('cg-wrap', 'orientation-white'); return api; }),
}));

import ChessBoard from './ChessBoard';

const BEFORE = '4k3/8/8/8/8/8/3q4/3QK3 w - - 0 1';
const AFTER = '4k3/8/8/8/8/8/3Q4/4K3 b - - 0 1';

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { vi.useRealTimers(); });

describe('a queen capture', () => {
  it('shakes the board without touching chessground\'s classes', () => {
    const { container, rerender } = render(<ChessBoard fen={BEFORE} turnColor="white" />);
    const board = container.querySelector('.cg-wrap') as HTMLElement;
    expect(board).toBeTruthy();

    rerender(<ChessBoard fen={AFTER} turnColor="black" lastMove={['d1', 'd2']} />);
    act(() => { vi.advanceTimersByTime(400); });
    const shaker = container.querySelector('.capture-shake') as HTMLElement;
    expect(shaker).toBeTruthy();
    expect(board.className).toContain('cg-wrap');

    // The shake ends: still chessground's classes on the board.
    fireEvent.animationEnd(shaker, { animationName: 'cap-shake' });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.querySelector('.capture-shake')).toBeNull();
    expect(board.classList.contains('cg-wrap')).toBe(true);
    expect(board.classList.contains('orientation-white')).toBe(true);
  });
});
