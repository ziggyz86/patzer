// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../api', () => ({ api: { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() } }));
vi.mock('./ChessBoard', () => ({ default: () => <div data-testid="board" /> }));

import i18n from '../i18n';
import TacticsPuzzles from './TacticsPuzzles';
import { humanize } from '../lib/puzzleNames';

const puzzle = { id: 'abcde', fen: 'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24', moves: ['f2g3', 'e6e7', 'b2b1', 'b3c1', 'b1c1', 'h6c1'], rating: 1500, themes: ['crushing'] };
const stats = { rating: 1200, provisional: true, best: 1200, played: 0, solved: 0, recent: [], total: 3, run_best: { rush3: 7, rush5: 0, streak: 2 } };

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (path: string) => {
    if (path === '/api/tactics/stats') return stats;
    if (path === '/api/tactics/library') return { full: true, puzzles: 3, themes: [{ name: 'xRayAttack', puzzles: 2 }], openings: [{ name: 'Sicilian_Defense', puzzles: 1 }] };
    if (path.startsWith('/api/tactics/next')) return { puzzle };
    if (path === '/api/tactics/leaderboard') return { rating: [{ user_id: 1, display_name: 'Ann', avatar_emoji: '♞', value: 1640, is_me: true, played: 12 }], rush3: [], rush5: [], streak: [] };
    return {};
  });
  post.mockImplementation(async () => ({ run: { id: 1, mode: 'rush3', score: 0, strikes: 0, max_strikes: 3, ends_at: Date.now() + 180_000, over: false, best: 7 }, puzzle }));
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

describe('Train → Puzzles', () => {
  it('asks for the theme, opening and difficulty you pick', async () => {
    renderAt('/train?tab=puzzles');
    const theme = await screen.findByRole('combobox', { name: 'Theme' }) as HTMLSelectElement;
    expect(screen.getByRole('option', { name: 'X-ray attack' })).toBeDefined();
    fireEvent.change(theme, { target: { value: 'xRayAttack' } });
    fireEvent.change(screen.getByLabelText('Opening'), { target: { value: 'Sicilian Defense' } });
    fireEvent.click(screen.getByRole('button', { name: 'Harder' }));
    await vi.waitFor(() => expect(get).toHaveBeenCalledWith('/api/tactics/next?tag=xRayAttack&opening=Sicilian_Defense&difficulty=harder'));
  });

  it('starts a 3-minute Rush with your best shown', async () => {
    renderAt('/train?tab=puzzles&mode=rush');
    fireEvent.click(await screen.findByRole('button', { name: /3 minutes.*Best: 7/ }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/api/tactics/runs', { mode: 'rush3' }));
    expect(await screen.findByText('3:00')).toBeDefined();
  });

  it('shows the leaderboards', async () => {
    renderAt('/train?tab=puzzles&mode=leaderboard');
    expect(await screen.findByText('Ann (you)')).toBeDefined();
    expect(screen.getAllByText('Nobody yet – be the first!')).toHaveLength(3);
  });
});

describe('theme names', () => {
  it('splits a theme Lichess adds later into words', () => {
    expect(humanize('someNewTheme2')).toBe('Some new theme 2');
  });
});
