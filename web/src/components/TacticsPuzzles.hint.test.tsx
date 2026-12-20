// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// One hint (the piece) still counts as a solve, for a small gain; a second
// hint loses the puzzle. A finished puzzle offers the AI coach on its key move.

type BoardProps = { fen: string; onMove?: (uci: string) => void };
type CoachProps = { request: () => { url: string; body: Record<string, unknown> } };
const { get, post, board, coachPanel } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), board: { current: null as BoardProps | null }, coachPanel: { current: null as CoachProps | null } }));
vi.mock('../api', () => ({ api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock('./ChessBoard', () => ({ default: (p: BoardProps) => { board.current = p; return <div data-testid="board" />; } }));
vi.mock('./CoachPanel', () => ({ default: (p: CoachProps) => { coachPanel.current = p; return <div data-testid="coach" />; } }));
vi.mock('../lib/sounds', () => ({ playSound: vi.fn(), soundForMove: vi.fn(), inferMoveFlagsFromSan: () => ({}) }));
vi.mock('../lib/confetti', () => ({ celebrate: vi.fn(), stopCelebration: vi.fn() }));
vi.mock('framer-motion', () => import('../testing/plainMotion'));

import i18n from '../i18n';
import TacticsPuzzles from './TacticsPuzzles';

const puzzle = { id: 'hint1', fen: '6k1/p4ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1', rating: 1000, themes: ['endgame'], moves: ['a7a6', 'd1d7'] };
const stats = { rating: 1200, provisional: false, best: 1200, played: 3, solved: 1, recent: [], total: 3, run_best: { rush3: 0, rush5: 0, streak: 0 } };

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  vi.clearAllMocks();
  board.current = null;
  coachPanel.current = null;
  get.mockImplementation(async (path: string) => {
    if (path === '/api/tactics/stats') return stats;
    if (path === '/api/tactics/library') return { full: false, puzzles: 3, themes: [], openings: [] };
    if (path === '/api/coach/status') return { configured: true };
    if (path.startsWith('/api/tactics/next')) return { puzzle };
    return {};
  });
  post.mockImplementation(async () => ({ rated: true, rating_before: 1200, rating_after: 1203 }));
});
afterEach(cleanup);

async function start() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={['/puzzles']}><TacticsPuzzles /></MemoryRouter></QueryClientProvider>);
  await screen.findByTestId('board');
  await vi.waitFor(() => expect(board.current!.fen).not.toBe(puzzle.fen), { timeout: 3000 });
  return r;
}
const attempts = () => post.mock.calls.filter(([url]) => url === '/api/tactics/attempt').map(([, body]) => body);

describe('puzzle hints', () => {
  it('counts a solve with one hint, flagged for the small gain', async () => {
    await start();
    fireEvent.click(await screen.findByRole('button', { name: /^Hint$/ }));
    expect(attempts()).toEqual([]);
    expect(screen.getByText(/still counts, for less/)).toBeTruthy();
    act(() => board.current!.onMove!('d1d7'));
    await vi.waitFor(() => expect(attempts()).toEqual([{ id: 'hint1', solved: true, hint: true }]));
    expect(screen.getByText(/Solved with a hint/)).toBeTruthy();
  });

  it('loses the puzzle on the second hint', async () => {
    await start();
    fireEvent.click(await screen.findByRole('button', { name: /^Hint$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Show the move/ }));
    expect(attempts()).toEqual([{ id: 'hint1', solved: false }]);
    act(() => board.current!.onMove!('d1d7'));
    expect(attempts()).toHaveLength(1);
  });

  it('loses a hinted puzzle you leave unsolved', async () => {
    const r = await start();
    fireEvent.click(await screen.findByRole('button', { name: /^Hint$/ }));
    r.unmount();
    expect(attempts()).toEqual([{ id: 'hint1', solved: false }]);
  });
});

describe('the coach on a solved puzzle', () => {
  it('explains the key move once you ask', async () => {
    await start();
    act(() => board.current!.onMove!('d1d7'));
    fireEvent.click(await screen.findByRole('button', { name: /Coach: explain the solution/ }));
    await screen.findByTestId('coach');
    expect(coachPanel.current!.request()).toMatchObject({
      url: '/api/coach/explain',
      body: { player: 'White', played_san: 'Rd7', best_san: 'Rd7', classification: 'best', pv_san: ['Rd7'], user_perspective: true },
    });
    expect(screen.queryByRole('button', { name: /Coach: explain the solution/ })).toBeNull();
  });
});
