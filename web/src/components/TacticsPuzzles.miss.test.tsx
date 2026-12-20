// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A wrong move in Train → Puzzles: it stays on the board in red, the
// opponent's answer is played, the reason is said in words, and "Try again"
// puts the puzzle back. In Rush the same, short, and then the next puzzle.

type BoardProps = { fen: string; onMove?: (uci: string) => void; squareClasses?: Record<string, string>; arrows?: { orig: string; dest: string; brush?: string }[]; movable?: boolean };
const { get, post, board } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), board: { current: null as BoardProps | null } }));
vi.mock('../api', () => ({ api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock('./ChessBoard', () => ({ default: (p: BoardProps) => { board.current = p; return <div data-testid="board" />; } }));
vi.mock('../lib/sounds', () => ({ playSound: vi.fn(), soundForMove: vi.fn(), inferMoveFlagsFromSan: () => ({}) }));

import i18n from '../i18n';
import TacticsPuzzles from './TacticsPuzzles';
import { positionAt } from '../lib/tactics';
import { playSound } from '../lib/sounds';

// Black plays Bxg3; White to move, and Qxf6+? is the wrong try here.
const puzzle = { id: 'abcde', fen: 'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24', moves: ['f2g3', 'e6e7', 'b2b1', 'b3c1', 'b1c1', 'h6c1'], rating: 1500, themes: ['crushing'] };
const stats = { rating: 1200, provisional: false, best: 1200, played: 3, solved: 1, recent: [], total: 3, run_best: { rush3: 0, rush5: 0, streak: 0 } };
const facts = {
  san: 'Qxf6+', reply: { uci: 'e7g7', san: 'Rg7' }, line: ['e7g7'], mate: false, mate_in: null, material: null, hangs: [],
  eval_before: 'winning', eval_after: 'equal', cp_before: 900, cp_after: 0, end: null,
};
const run = { id: 1, mode: 'streak', score: 0, strikes: 0, max_strikes: 1, ends_at: null, over: false, best: 0 };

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
  post.mockImplementation(async (path: string) => {
    if (path === '/api/tactics/refute') return facts;
    if (path === '/api/tactics/attempt') return { rated: true, rating_before: 1200, rating_after: 1190 };
    if (path === '/api/tactics/runs') return { run, puzzle };
    return { run: { ...run, over: true, strikes: 1 }, puzzle: null };
  });
});
afterEach(cleanup);

function renderAt(url: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}><TacticsPuzzles /></MemoryRouter>
    </QueryClientProvider>,
  );
}

const afterOpening = positionAt(puzzle, 1).fen;

describe('a wrong move in Puzzles', () => {
  it('flashes red, plays the answer, explains it, and Try again puts the puzzle back', async () => {
    renderAt('/puzzles');
    // The opponent's first move comes after a pause.
    await vi.waitFor(() => expect(board.current?.fen).toBe(afterOpening), { timeout: 3000 });
    act(() => board.current!.onMove!('h6f6'));

    expect(playSound).toHaveBeenCalledWith('wrong');
    expect(post).toHaveBeenCalledWith('/api/tactics/refute', { fen: afterOpening, uci: 'h6f6' });
    expect(post).toHaveBeenCalledWith('/api/tactics/attempt', { id: 'abcde', solved: false });
    // Your move stays on the board, its squares in red.
    expect(board.current!.squareClasses).toEqual({ h6: 'puzzle-miss', f6: 'puzzle-miss' });
    expect(board.current!.movable).toBe(false);
    expect(screen.getByText('Qxf6+ doesn’t work.')).toBeDefined();
    expect(await screen.findByText('After Qxf6+, Black’s best answer is Rg7.')).toBeDefined();
    expect(screen.getByText('Before your move you were winning; after it you are about level.')).toBeDefined();

    // Then the opponent's answer, with a red arrow.
    await vi.waitFor(() => expect(board.current!.arrows).toEqual([{ orig: 'e7', dest: 'g7', brush: 'red' }]), { timeout: 3000 });

    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(board.current!.fen).toBe(afterOpening);
    expect(board.current!.movable).toBe(true);
    expect(board.current!.squareClasses).toBeUndefined();
    // The miss can be looked at again.
    fireEvent.click(screen.getByRole('button', { name: 'Why Qxf6+ didn’t work' }));
    expect(board.current!.squareClasses).toEqual({ h6: 'puzzle-miss', f6: 'puzzle-miss' });
  });
});

describe('a wrong move in Puzzle Streak', () => {
  it('shows the answer briefly, then counts the miss', async () => {
    renderAt('/puzzles?mode=streak');
    fireEvent.click(await screen.findByRole('button', { name: /Start/ }));
    await vi.waitFor(() => expect(board.current?.fen).toBe(afterOpening), { timeout: 3000 });
    act(() => board.current!.onMove!('h6f6'));
    expect(post).toHaveBeenCalledWith('/api/tactics/refute', { fen: afterOpening, uci: 'h6f6', quick: true });
    expect(board.current!.squareClasses).toEqual({ h6: 'puzzle-miss', f6: 'puzzle-miss' });
    // No answer to the run until the refutation has been on the board.
    expect(post).not.toHaveBeenCalledWith('/api/tactics/runs/1/answer', expect.anything());
    await vi.waitFor(() => expect(board.current!.arrows).toEqual([{ orig: 'e7', dest: 'g7', brush: 'red' }]), { timeout: 3000 });
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/tactics/runs/1/answer', { puzzle_id: 'abcde', solved: false }), { timeout: 3000 });
  });
});
