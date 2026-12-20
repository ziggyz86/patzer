// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';

// A stand-in for chessground that draws the two kings the way it does: a
// <piece> per king inside cg-board, placed with an inline translate.
const { api, mount } = vi.hoisted(() => {
  const api = { set: vi.fn(), setShapes: vi.fn(), redrawAll: vi.fn(), destroy: vi.fn() };
  const mount = { el: null as HTMLElement | null };
  return { api, mount };
});
function drawBoard(el: HTMLElement) {
  el.innerHTML = '<cg-container><cg-board>'
    + '<piece class="king white" style="transform: translate(160px, 280px);"></piece>'
    + '<piece class="king black" style="transform: translate(160px, 0px);"></piece>'
    + '<piece class="queen black" style="transform: translate(120px, 0px);"></piece>'
    + '</cg-board></cg-container>';
}
vi.mock('chessground', () => ({
  Chessground: vi.fn((el: HTMLElement) => { mount.el = el; drawBoard(el); return api; }),
}));

import ChessBoard from './ChessBoard';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class {
    observe() { /* noop */ } unobserve() { /* noop */ } disconnect() { /* noop */ }
  } as unknown as typeof ResizeObserver;
});

const king = (color: string) => mount.el!.querySelector<HTMLElement>(`piece.king.${color}`)!;

describe('ChessBoard toppleKing', () => {
  it('marks only the losing king and hands its translate to the CSS', () => {
    render(<ChessBoard fen={START} toppleKing="black" />);
    expect(king('black').classList.contains('cg-topple')).toBe(true);
    expect(king('black').style.getPropertyValue('--cg-t')).toBe('translate(160px, 0px)');
    expect(king('white').classList.contains('cg-topple')).toBe(false);
    expect(mount.el!.querySelector('piece.queen')!.classList.contains('cg-topple')).toBe(false);
  });

  it('puts the class back after chessground rebuilds the board', async () => {
    render(<ChessBoard fen={START} toppleKing="white" />);
    await act(async () => { drawBoard(mount.el!); await Promise.resolve(); });
    expect(king('white').classList.contains('cg-topple')).toBe(true);
    expect(king('white').style.getPropertyValue('--cg-t')).toBe('translate(160px, 280px)');
  });

  it('stands the king back up when the prop goes away', () => {
    const { rerender } = render(<ChessBoard fen={START} toppleKing="black" />);
    rerender(<ChessBoard fen={START} />);
    expect(king('black').classList.contains('cg-topple')).toBe(false);
  });

  it('leaves the king standing under reduced motion', () => {
    const mm = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() { /* noop */ }, removeEventListener() { /* noop */ } })) as unknown as typeof window.matchMedia;
    try {
      render(<ChessBoard fen={START} toppleKing="black" />);
      expect(king('black').classList.contains('cg-topple')).toBe(false);
    } finally {
      window.matchMedia = mm;
    }
  });
});
