import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Hourglass, Swords, Handshake, Undo2 } from 'lucide-react';
import { useOngoingGames, type OngoingGame } from '../state/games';
import { formatTimeLeft, timeControlLabel } from '../lib/correspondence';

/** Every unfinished game against a friend, the ones waiting on your move
 *  first. Renders nothing when there are none. */
export default function YourGames({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  const games = useOngoingGames((s) => s.games);
  const fetchedAt = useOngoingGames((s) => s.fetchedAt);
  const refresh = useOngoingGames((s) => s.refresh);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => { void refresh(); }, [refresh]);
  // Count the time left down between refreshes.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  if (games.length === 0) return null;
  const waiting = games.filter((g) => g.your_turn).length;

  return (
    <section className={`card space-y-3 p-4 sm:p-5 ${className}`} data-testid="your-games">
      <div className="flex items-center justify-between gap-2">
        <div className="label">{t('corr.yourGames')}</div>
        {waiting > 0 && <div className="text-xs font-semibold text-green-600">{t('corr.yourTurnCount', { count: waiting })}</div>}
      </div>
      <ul className="divide-y divide-chesscom-200/60 dark:divide-chesscom-700/60">
        {games.map((g) => (
          <GameRow key={g.game_id} g={g} left={g.time_left_ms === null ? null : g.time_left_ms - Math.max(0, now - fetchedAt)} />
        ))}
      </ul>
    </section>
  );
}

function GameRow({ g, left }: { g: OngoingGame; left: number | null }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const time = left !== null ? formatTimeLeft(left) : null;
  const status = g.your_turn
    ? (time ? t('corr.yourMoveLeft', { time }) : t('corr.yourMove'))
    : (time ? t('corr.waitingForLeft', { name: g.opponent, time }) : t('corr.waitingFor', { name: g.opponent }));
  const Icon = g.correspondence ? Hourglass : Swords;
  return (
    <li className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
      <Icon className={`h-5 w-5 shrink-0 ${g.your_turn ? 'text-green-500' : 'text-chesscom-500'}`} />
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{g.opponent}</span>
          <span className="shrink-0 text-xs text-ink-500">
            {g.correspondence ? timeControlLabel(t, g.time_control) : t('corr.live')} · {t(`play.${g.user_color}`)}
          </span>
        </div>
        <div className={`flex flex-wrap items-center gap-x-2 text-xs ${g.your_turn ? 'font-semibold text-green-600' : 'text-ink-500'}`}>
          <span>{status}</span>
          <span className="font-normal text-ink-500">{g.last_san ? t('corr.lastMove', { san: g.last_san }) : t('corr.noMovesYet')}</span>
          {g.pending && (
            <span className="inline-flex items-center gap-1 rounded bg-accent-500/15 px-1.5 py-0.5 font-semibold text-accent-700 dark:text-accent-300">
              {g.pending === 'draw' ? <Handshake className="h-3 w-3" /> : <Undo2 className="h-3 w-3" />}
              {g.pending === 'draw' ? t('corr.drawOffered') : t('corr.takebackAsked')}
            </span>
          )}
        </div>
      </div>
      <button onClick={() => nav(`/play?game=${g.game_id}`)} className={`${g.your_turn ? 'btn-primary' : 'btn-secondary'} shrink-0`}>
        {t('corr.open')}
      </button>
    </li>
  );
}
