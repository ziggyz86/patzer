// Train → Puzzles → Leaderboard: this server's players by puzzle rating, best
// Rush (3 and 5 minutes) and best Streak (server: chess/puzzleRuns.ts).

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Flame, Timer, Zap } from 'lucide-react';
import { api } from '../api';

interface Entry { user_id: number; display_name: string; avatar_emoji: string; value: number; is_me: boolean; provisional?: boolean; played?: number }
type Boards = Record<'rating' | 'rush3' | 'rush5' | 'streak', Entry[]>;

const BOARDS = [
  { key: 'rating', Icon: Zap },
  { key: 'rush3', Icon: Timer },
  { key: 'rush5', Icon: Timer },
  { key: 'streak', Icon: Flame },
] as const;

export default function PuzzleLeaderboard() {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({ queryKey: ['tactics-leaderboard'], queryFn: () => api.get<Boards>('/api/tactics/leaderboard') });
  if (isLoading || !data) return <div className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {BOARDS.map(({ key, Icon }) => (
        <section key={key} className="card p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <Icon className="h-4 w-4 text-gold-600" /> {t(`train.puzzles.board.${key}`)}
          </h2>
          {data[key].length === 0 ? (
            <div className="py-4 text-center text-xs text-chesscom-500">{t('train.puzzles.board.empty')}</div>
          ) : (
            <ol className="space-y-1">
              {data[key].map((e, i) => (
                <li key={e.user_id} className={`flex items-center gap-2 rounded-md px-2 py-1 text-sm ${e.is_me ? 'bg-board-dark/10 font-semibold' : ''}`}>
                  <span className="w-5 text-right font-mono text-xs text-chesscom-400">{i + 1}</span>
                  <span aria-hidden>{e.avatar_emoji}</span>
                  <Link to={`/players/${e.user_id}`} className="min-w-0 flex-1 truncate underline-offset-2 hover:underline">
                    {e.is_me ? t('train.puzzles.board.you', { name: e.display_name }) : e.display_name}
                  </Link>
                  {key === 'rating' && e.played !== undefined && (
                    <span className="text-[11px] text-chesscom-400">{t('train.puzzles.board.puzzles', { count: e.played })}</span>
                  )}
                  <span className="font-mono tabular-nums">{e.value}{e.provisional ? '?' : ''}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}
