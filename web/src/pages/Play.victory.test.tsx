// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, playSound, celebrate, sock } = vi.hoisted(() => ({
  get: vi.fn(),
  playSound: vi.fn(),
  celebrate: vi.fn(),
  sock: { onMessage: null as null | ((ev: { data: string }) => void) },
}));

vi.mock('../api', () => ({
  api: { get, post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));
vi.mock('../lib/sounds', () => ({
  playSound,
  soundForMove: vi.fn(),
  inferMoveFlagsFromSan: () => ({ capture: false, check: false, castle: false, promotion: false }),
}));
vi.mock('../lib/confetti', () => ({ celebrate, stopCelebration: vi.fn() }));
// The page's socket, driven by hand: each test plays the server's messages.
vi.mock('../lib/reconnectingSocket', () => ({
  ReconnectingSocket: class {
    constructor(o: { onMessage: (ev: { data: string }) => void }) { sock.onMessage = o.onMessage; }
    connect() { /* noop */ }
    disconnect() { /* noop */ }
    send() { return true; }
  },
}));
// The board shows which king it was asked to topple.
vi.mock('../components/ChessBoard', () => ({
  default: (p: { toppleKing?: string }) => <div data-testid="chess-board" data-topple={p.toppleKing ?? ''} />,
}));
vi.mock('framer-motion', () => import('../testing/plainMotion'));

import i18n from '../i18n';
import { useAuth } from '../state/auth';
import Play from './Play';

const MATED = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'; // Black mated White
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  get.mockImplementation((url: string) => {
    if (url === '/api/coach/status') return Promise.resolve({ configured: false });
    if (url === '/api/meta/bots') return Promise.resolve({ maia: [] });
    if (url.startsWith('/api/games/')) return Promise.resolve({ game: { rated: 1, user_rating_before: 1500, user_rating_after: 1514 } });
    return Promise.resolve({});
  });
  useAuth.setState({
    loading: false,
    setupRequired: false,
    user: {
      id: 1, username: 'dad', role: 'user', created_at: '2026-11-29 12:00:00',
      profile: {
        user_id: 1, display_name: 'Dad', avatar_emoji: '♟', language: 'en', audience: 'intermediate',
        chesscom_username: null, lichess_username: null, coach_behavior: 'on_demand', hint_mode: 'depth',
        hint_depth: 12, hint_duration_ms: 2500, tts_enabled: 0, tts_voice: null, tts_rate: 1, tts_pitch: 1,
        board_theme: 'wood', piece_set: 'cburnett', site_theme: 'auto', blunder_warning: 0,
        sound_enabled: 1, sound_set: 'classic', move_sound_set: 'classic', kid_piece_emotions: 0,
      },
    },
  } as never);
});

afterEach(() => {
  cleanup();
  useAuth.setState({ user: null });
});

function renderGame(gameId = 42) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/play?game=${gameId}`]}>
        <Routes><Route path="/play" element={<Play />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function server(msg: Record<string, unknown>) {
  await act(async () => { sock.onMessage!({ data: JSON.stringify(msg) }); });
}

async function hello(color: 'white' | 'black', correspondence: unknown = null) {
  await server({
    type: 'pvp_hello', your_color: color, fen: START, history: [],
    opponent: { user_id: 2, display_name: 'Grandpa', online: true },
    you: { user_id: 1, display_name: 'Dad' }, time_control: correspondence ? 'corr3' : 'untimed', correspondence,
  });
}

const overlay = () => screen.queryByTestId('victory-overlay');
const board = () => screen.getByTestId('chess-board');

describe('Play: the win celebration', () => {
  it('celebrates a win with how and who, the rating change and a toppled king', async () => {
    renderGame();
    await hello('black');
    await server({ type: 'game_over', result: '0-1', reason: 'checkmate', fen: MATED });
    await server({ type: 'game_saved', game_id: 42 });

    expect(overlay()).not.toBeNull();
    expect(overlay()!.textContent).toContain('Victory!');
    expect(overlay()!.textContent).toContain('Checkmate');
    expect(overlay()!.textContent).toContain('You beat Grandpa');
    expect(overlay()!.textContent).toContain('+14');
    expect(screen.getByRole('status')).toBeTruthy();
    expect(board().dataset.topple).toBe('white');
    expect(celebrate).toHaveBeenCalledWith('victory', 3600);
    expect(playSound).toHaveBeenCalledWith('victory');
    expect(playSound).not.toHaveBeenCalledWith('game_end');
  });

  it.each([
    ['a loss', '1-0', 'checkmate'],
    ['a draw', '1/2-1/2', 'agreement'],
  ])('does nothing special for %s', async (_name, result, reason) => {
    renderGame();
    await hello('black');
    await server({ type: 'game_over', result, reason, fen: START });

    expect(overlay()).toBeNull();
    expect(board().dataset.topple).toBe('');
    expect(celebrate).not.toHaveBeenCalled();
    expect(playSound).toHaveBeenCalledWith('game_end');
  });

  it('goes away on a tap and on Esc, leaving the game-over panel and the fallen king', async () => {
    renderGame();
    await hello('white');
    await server({ type: 'game_over', result: '1-0', reason: 'resignation', fen: START });
    expect(overlay()!.textContent).toContain('Your opponent resigned');
    fireEvent.click(overlay()!);
    expect(overlay()).toBeNull();
    expect(screen.getByText('What\'s next?')).toBeTruthy();
    expect(board().dataset.topple).toBe('black');

    cleanup();
    localStorage.clear();
    renderGame(43);
    await hello('white');
    await server({ type: 'game_over', result: '1-0', reason: 'time', fen: START });
    expect(overlay()!.textContent).toContain('Won on time');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overlay()).toBeNull();
  });

  it('dismisses itself after about six seconds', async () => {
    vi.useFakeTimers();
    try {
      renderGame();
      await hello('white');
      await server({ type: 'game_over', result: '1-0', reason: 'resignation', fen: START });
      expect(overlay()).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(6100); });
      expect(overlay()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('celebrates a correspondence win you missed once, not again on a reload', async () => {
    const corr = { period_ms: 3 * 86400000, deadline: null };
    renderGame(77);
    await hello('black', corr);
    // A finished game on reconnect: no reason, just the result.
    await server({ type: 'game_over', result: '0-1', reason: '', fen: MATED });
    expect(overlay()!.textContent).toContain('Checkmate');

    cleanup();
    renderGame(77);
    await hello('black', corr);
    await server({ type: 'game_over', result: '0-1', reason: '', fen: MATED });
    expect(overlay()).toBeNull();
    // The king still lies where it fell.
    expect(board().dataset.topple).toBe('white');
  });

  it('does not celebrate an old live game reopened after the fact', async () => {
    renderGame(88);
    await hello('white');
    await server({ type: 'game_over', result: '1-0', reason: '', fen: START });
    expect(overlay()).toBeNull();
  });
});
