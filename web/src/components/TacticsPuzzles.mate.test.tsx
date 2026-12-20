// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A puzzle that ends in checkmate gets the won-game celebration: the Victory
// card (with its fireworks) and the mated king toppled. Other solves get the
// ordinary confetti.

type BoardProps = { fen: string; onMove?: (uci: string) => void; toppleKing?: 'white' | 'black'; solvedSquare?: string; squareClasses?: Record<string, string> };
const { get, post, board, celebrate } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), board: { current: null as BoardProps | null }, celebrate: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock('./ChessBoard', () => ({ default: (p: BoardProps) => { board.current = p; return <div data-testid="board" />; } }));
vi.mock('../lib/sounds', () => ({ playSound: vi.fn(), soundForMove: vi.fn(), inferMoveFlagsFromSan: () => ({}) }));
vi.mock('../lib/confetti', () => ({ celebrate, stopCelebration: vi.fn() }));
vi.mock('framer-motion', () => import('../testing/plainMotion'));

import i18n from '../i18n';
import TacticsPuzzles from './TacticsPuzzles';

// Black plays a6; White mates on the back rank with Rd8#, or just plays Rd7.
const base = { id: 'mate1', fen: '6k1/p4ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1', rating: 1000, themes: ['mateIn1'] };
const stats = { rating: 1200, provisional: false, best: 1200, played: 3, solved: 1, recent: [], total: 3, run_best: { rush3: 0, rush5: 0, streak: 0 } };

let puzzle = { ...base, moves: ['a7a6', 'd1d8'] };
beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  vi.clearAllMocks();
  board.current = null;
  get.mockImplementation(async (path: string) => {
    if (path === '/api/tactics/stats') return stats;
    if (path === '/api/tactics/library') return { full: false, puzzles: 3, themes: [], openings: [] };
    if (path.startsWith('/api/tactics/next')) return { puzzle };
    return {};
  });
  post.mockImplementation(async () => ({ rated: true, rating_before: 1200, rating_after: 1210 }));
});
afterEach(cleanup);

async function solve(move: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/puzzles']}><TacticsPuzzles /></MemoryRouter></QueryClientProvider>);
  await screen.findByTestId('board');
  // The opponent's first move plays on its own.
  await vi.waitFor(() => expect(board.current!.fen).not.toBe(puzzle.fen), { timeout: 3000 });
  act(() => board.current!.onMove!(move));
}

describe('a puzzle solved with checkmate', () => {
  it('shows the Victory card and topples the mated king', async () => {
    puzzle = { ...base, moves: ['a7a6', 'd1d8'] };
    await solve('d1d8');
    expect(await screen.findByText('Victory!')).toBeTruthy();
    expect(board.current!.toppleKing).toBe('black');
    expect(celebrate).not.toHaveBeenCalledWith('clean');
    // A puzzle's Victory card is short: gone on its own after 2.5 s.
    await vi.waitFor(() => expect(screen.queryByText('Victory!')).toBeNull(), { timeout: 4000 });
  });

  it('keeps the ordinary confetti when the last move is not mate', async () => {
    puzzle = { ...base, moves: ['a7a6', 'd1d7'] };
    await solve('d1d7');
    await vi.waitFor(() => expect(celebrate).toHaveBeenCalledWith('clean'));
    expect(screen.queryByText('Victory!')).toBeNull();
    expect(board.current!.toppleKing).toBeUndefined();
    // The board shows it too: the last move in green and a ✓ on its square.
    expect(board.current!.squareClasses).toEqual({ d1: 'puzzle-solved', d7: 'puzzle-solved' });
    expect(board.current!.solvedSquare).toBe('d7');
  });
});
