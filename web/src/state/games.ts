import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../api';

// Unfinished PvP games ("Your games") and how many wait on your move — the
// nav badge. Refreshed on load, every minute, when the page comes back to the
// front, and when the lobby socket says a game changed (games_changed).

export interface OngoingGame {
  game_id: number;
  opponent: string;
  opponent_user_id: number | null;
  user_color: 'white' | 'black';
  time_control: string;
  correspondence: boolean;
  your_turn: boolean;
  time_left_ms: number | null;
  deadline: string | null;
  ply: number;
  last_san: string | null;
  pending: 'draw' | 'takeback' | null;
  updated_at: string;
}

interface GamesState {
  games: OngoingGame[];
  yourTurn: number;
  /** When `games` was fetched, so time left can count down from it. */
  fetchedAt: number;
  refresh: () => Promise<void>;
}

export const useOngoingGames = create<GamesState>((set) => ({
  games: [],
  yourTurn: 0,
  fetchedAt: 0,
  refresh: async () => {
    try {
      const r = await api.get<{ games?: OngoingGame[]; your_turn?: number }>('/api/pvp/ongoing');
      if (!r || !Array.isArray(r.games)) return;
      set({ games: r.games, yourTurn: r.your_turn ?? 0, fetchedAt: Date.now() });
    } catch { /* keep what we have */ }
  },
}));

/** Keep the list fresh while the app is open. Mount once (Layout). */
export function useOngoingGamesPolling(enabled: boolean) {
  const refresh = useOngoingGames((s) => s.refresh);
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const id = window.setInterval(() => { void refresh(); }, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, refresh]);
}
