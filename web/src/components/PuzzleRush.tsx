// Train → Puzzles → Rush and Streak (server: chess/puzzleRuns.ts).
//   - Rush: 3 or 5 minutes, as many puzzles as you can; three misses end it.
//   - Streak: no clock; one miss ends it.
// The puzzles get harder as you go. One try each: the first wrong move is a
// miss and the next puzzle comes at once. Your best score per mode is kept;
// runs never change your puzzle rating.

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flame, Play, Square, Timer, Trophy, X } from 'lucide-react';
import ChessBoard from './ChessBoard';
import { STATS_KEY } from './TacticsPuzzles';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import { isRightMove, playerOf, positionAt, sanAt, type TacticsPuzzle } from '../lib/tactics';

type RunMode = 'rush3' | 'rush5' | 'streak';
interface RunState { id: number; mode: RunMode; score: number; strikes: number; max_strikes: number; ends_at: number | null; over: boolean; best: number }
interface Step { run: RunState; puzzle: TacticsPuzzle | null }

const SECONDS: Record<RunMode, number | null> = { rush3: 180, rush5: 300, streak: null };

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export default function PuzzleRush({ kind }: { kind: 'rush' | 'streak' }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: stats } = useQuery({ queryKey: STATS_KEY, queryFn: () => api.get<{ run_best: Record<RunMode, number> }>('/api/tactics/stats') });
  const [step, setStep] = useState<Step | null>(null);
  // Your best before this run, to tell a new one.
  const [bestBefore, setBestBefore] = useState(0);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<'right' | 'wrong' | null>(null);
  const [failed, setFailed] = useState(false);

  // Another kind of run: back to its start screen.
  useEffect(() => { setStep(null); setDeadline(null); }, [kind]);

  const running = step !== null && !step.run.over;

  function ended(next: Step) {
    setStep(next);
    if (next.run.over) {
      setDeadline(null);
      void qc.invalidateQueries({ queryKey: STATS_KEY });
      void qc.invalidateQueries({ queryKey: ['tactics-leaderboard'] });
    }
  }

  async function start(mode: RunMode) {
    setBusy(true);
    setFailed(false);
    try {
      const next = await api.post<Step>('/api/tactics/runs', { mode });
      setBestBefore(stats?.run_best?.[mode] ?? 0);
      const seconds = SECONDS[mode];
      setDeadline(seconds === null ? null : Date.now() + seconds * 1000);
      setNow(Date.now());
      ended(next);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function answer(solved: boolean) {
    if (!step?.puzzle || busy) return;
    setBusy(true);
    setFlash(solved ? 'right' : 'wrong');
    window.setTimeout(() => setFlash(null), 350);
    try {
      ended(await api.post<Step>(`/api/tactics/runs/${step.run.id}/answer`, { puzzle_id: step.puzzle.id, solved }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!step) return;
    try {
      const r = await api.post<{ run: RunState }>(`/api/tactics/runs/${step.run.id}/finish`);
      ended({ run: r.run, puzzle: null });
    } catch {
      setFailed(true);
    }
  }

  // The Rush clock.
  useEffect(() => {
    if (!running || deadline === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [running, deadline]);
  useEffect(() => {
    if (running && deadline !== null && now >= deadline) void finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, deadline, running]);

  const modes: RunMode[] = kind === 'rush' ? ['rush3', 'rush5'] : ['streak'];

  if (!step) {
    return (
      <div className="card space-y-4 p-6">
        <div className="flex items-start gap-3">
          {kind === 'rush' ? <Timer className="h-6 w-6 shrink-0 text-gold-600" /> : <Flame className="h-6 w-6 shrink-0 text-gold-600" />}
          <div>
            <h2 className="text-lg font-semibold">{t(`train.puzzles.${kind}.title`)}</h2>
            <p className="mt-1 text-sm text-chesscom-500">{t(`train.puzzles.${kind}.intro`)}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          {modes.map((m) => (
            <button key={m} onClick={() => void start(m)} disabled={busy} className="btn-primary min-w-[10rem] flex-col items-start gap-0.5 py-3">
              <span className="flex items-center gap-1.5 text-sm font-semibold"><Play className="h-4 w-4" /> {t(`train.puzzles.run.start_${m}`)}</span>
              <span className="text-xs opacity-80">{t('train.puzzles.run.best', { score: stats?.run_best?.[m] ?? 0 })}</span>
            </button>
          ))}
        </div>
        {failed && <div className="text-sm text-move-mistake">{t('train.puzzles.loadError')}</div>}
        <p className="text-[11px] text-chesscom-400">{t('train.puzzles.run.notRated')}</p>
      </div>
    );
  }

  const { run } = step;
  if (run.over || !step.puzzle) {
    const newBest = run.score > 0 && run.score > bestBefore;
    return (
      <div className="card flex flex-col items-center gap-3 p-10 text-center">
        <Trophy className={`h-10 w-10 ${newBest ? 'text-gold-500' : 'text-chesscom-400'}`} />
        <div className="text-sm text-chesscom-500">{deadline !== null && now >= deadline ? t('train.puzzles.run.timeUp') : t('train.puzzles.run.over')}</div>
        <div className="font-mono text-5xl font-bold tabular-nums">{run.score}</div>
        <div className="text-sm">{t('train.puzzles.run.solved', { count: run.score })}</div>
        {newBest
          ? <div className="text-sm font-semibold text-gold-700 dark:text-gold-400">{t('train.puzzles.run.newBest')}</div>
          : <div className="text-xs text-chesscom-500">{t('train.puzzles.run.best', { score: run.best })}</div>}
        {!run.over && <div className="text-xs text-chesscom-500">{t('train.puzzles.run.noMore')}</div>}
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {modes.map((m) => (
            <button key={m} onClick={() => void start(m)} disabled={busy} className={m === run.mode ? 'btn-primary text-sm' : 'btn-secondary text-sm'}>
              <Play className="h-4 w-4" /> {modes.length > 1 ? t(`train.puzzles.run.start_${m}`) : t('train.puzzles.run.again')}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <RunBoard key={step.puzzle.id} puzzle={step.puzzle} disabled={busy} onDone={(solved) => void answer(solved)} flash={flash} />
      <aside className="space-y-3 lg:w-[300px]">
        <div className="card grid grid-cols-2 gap-3 p-4">
          {deadline !== null && (
            <div className="col-span-2">
              <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.puzzles.run.time')}</div>
              <div className={`font-mono text-4xl font-bold tabular-nums ${deadline - now < 20_000 ? 'text-move-mistake' : ''}`}>{clock(deadline - now)}</div>
            </div>
          )}
          <div>
            <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.puzzles.run.score')}</div>
            <div className="font-mono text-3xl font-bold tabular-nums text-board-dark">{run.score}</div>
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.puzzles.run.mistakes')}</div>
            <div className="mt-2 flex gap-1">
              {Array.from({ length: run.max_strikes }, (_, i) => (
                <X key={i} className={`h-5 w-5 ${i < run.strikes ? 'text-move-mistake' : 'text-chesscom-300 dark:text-chesscom-600'}`} />
              ))}
            </div>
          </div>
          <div className="col-span-2 text-xs text-chesscom-500">{t('train.puzzles.run.best', { score: Math.max(run.best, bestBefore) })} · {t('train.puzzles.puzzleRating', { rating: step.puzzle.rating })}</div>
        </div>
        <button onClick={() => void finish()} className="btn-secondary w-full text-sm">
          <Square className="h-4 w-4" /> {t('train.puzzles.run.giveUp')}
        </button>
        {failed && <div className="text-sm text-move-mistake">{t('train.puzzles.loadError')}</div>}
      </aside>
    </div>
  );
}

/** One puzzle of a run: the opponent's move, then yours. The first wrong
 *  move ends it as a miss. */
function RunBoard({ puzzle, disabled, onDone, flash }: { puzzle: TacticsPuzzle; disabled: boolean; onDone: (solved: boolean) => void; flash: 'right' | 'wrong' | null }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const player = playerOf(puzzle);
  const [n, setN] = useState(0);
  const [boardKey, setBoardKey] = useState(0);
  const [over, setOver] = useState(false);
  const pos = useMemo(() => positionAt(puzzle, n), [puzzle, n]);
  const done = n >= puzzle.moves.length;
  const yourTurn = !done && !over && !disabled && n % 2 === 1;

  // The opponent's moves after a short pause (shorter than on the Puzzles tab: the clock runs).
  useEffect(() => {
    if (done || over || n % 2 === 1) return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setN(n + 1);
    }, n === 0 ? 350 : 250);
    return () => window.clearTimeout(id);
  }, [n, done, over, puzzle]);

  function onMove(uci: string) {
    if (!yourTurn) { setBoardKey((k) => k + 1); return; }
    if (isRightMove(puzzle, n, uci)) {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      if (n + 1 >= puzzle.moves.length) {
        setN(puzzle.moves.length);
        setOver(true);
        onDone(true);
      } else {
        setN(n + 1);
      }
      return;
    }
    setBoardKey((k) => k + 1);
    setOver(true);
    onDone(false);
  }

  const ring = flash === 'right' ? 'ring-4 ring-board-dark/60' : flash === 'wrong' ? 'ring-4 ring-move-mistake/70' : '';
  return (
    <div className="mx-auto w-full lg:max-w-[640px] lg:flex-1">
      <div className={`rounded-md transition-shadow board-theme-${user?.profile.board_theme ?? 'green'} ${ring}`}>
        <ChessBoard
          fen={pos.fen}
          orientation={player}
          turnColor={pos.turn}
          movable={yourTurn}
          onMove={onMove}
          lastMove={pos.lastMove as never}
          resetKey={boardKey}
        />
      </div>
      <div className="mt-2 text-center text-sm font-semibold text-chesscom-700 dark:text-chesscom-200">
        {n === 0 ? t('train.puzzles.watch') : player === 'white' ? t('train.puzzles.findWhite') : t('train.puzzles.findBlack')}
      </div>
    </div>
  );
}
