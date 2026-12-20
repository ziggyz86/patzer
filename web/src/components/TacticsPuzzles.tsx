// Train → Puzzles: tactic puzzles from the Lichess puzzle database (CC0) —
// the whole of it once an admin has imported it, else the set that ships with
// Patzer — picked close to your puzzle rating, easier or harder if you like,
// of any theme or opening. Like on chess.com: the first try counts — a wrong
// move or a hint and the puzzle is lost for the rating, but you can still find
// the rest of the solution.
//
// With ?daily=1 (the Home card) it shows the puzzle of the day instead: the
// same puzzle for everyone all day, and a streak of the days in a row you did
// it. ?mode= switches to Puzzle Rush, Puzzle Streak (PuzzleRush.tsx) or the
// leaderboards (PuzzleLeaderboard.tsx).
//
// A wrong move stays on the board in red, then the opponent's best answer is
// played out (POST /api/tactics/refute) with what it costs you in plain
// words; "Try again" puts the puzzle back. The board waits for that click
// rather than going back by itself: the explanation is about the position on
// the board, and taking it away while it is being read would undo the point.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookOpen, Check, ChevronDown, Eye, Flame, Lightbulb, ListOrdered, Loader2, Play, RotateCcw, Sparkles, Timer, Trophy, TrendingDown, TrendingUp, Undo2, X, Zap } from 'lucide-react';
import ChessBoard from './ChessBoard';
import CoachPanel from './CoachPanel';
import PuzzleRush from './PuzzleRush';
import PuzzleLeaderboard from './PuzzleLeaderboard';
import { openingName, themeName } from '../lib/puzzleNames';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { playSound, soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import { celebrate } from '../lib/confetti';
import VictoryOverlay from './VictoryOverlay';
import { isRightMove, playerOf, positionAt, sanAt, type TacticsPuzzle } from '../lib/tactics';
import { coachMissRequest, coachSolutionRequest, frameMarks, missFrames, missSentences, puzzleMateIn, sanOf, type PuzzleMiss } from '../lib/puzzleMiss';
import { localDay } from '../lib/openingTrainer';

interface Stats {
  rating: number;
  provisional: boolean;
  best: number;
  played: number;
  solved: number;
  recent: { solved: boolean; rating: number }[];
  total: number;
}
interface Attempt { rated: boolean; rating_before: number; rating_after: number; streak?: number }
interface Daily { day: string; puzzle: TacticsPuzzle | null; done: { solved: boolean } | null; streak: number }
/** What the filters can offer (GET /api/tactics/library). */
export interface Library { full: boolean; puzzles: number; themes: { name: string; puzzles: number }[]; openings: { name: string; puzzles: number }[] }

const THEMES = ['mate', 'fork', 'pin', 'discovered', 'sacrifice', 'hanging', 'defence', 'endgame'] as const;
const DIFFICULTIES = ['easier', 'normal', 'harder'] as const;
type Difficulty = typeof DIFFICULTIES[number];
const MODES = ['puzzles', 'rush', 'streak', 'leaderboard'] as const;
type Mode = typeof MODES[number];
const DIFFICULTY_KEY = 'patzer.puzzles.difficulty';
export const STATS_KEY = ['tactics-stats'];
/** The Home card's query — refreshed once the puzzle of the day is done. */
const DAILY_KEY = ['tactics-daily'];

// 'play': your move; 'wrong': a wrong try and what it runs into, until "Try
// again"; 'solved': the line is done; 'shown': "show me" played the rest for you.
type Status = 'play' | 'wrong' | 'solved' | 'shown';

/** A wrong try: move `n` of the line, and the server's facts once they're in. */
interface Miss { id: number; n: number; uci: string; san: string; facts: PuzzleMiss | null; loading: boolean }
// Your wrong move stays on the board this long, flashing red, before the
// opponent answers; then each further move of the refutation.
const MISS_FLASH_MS = 1100;
const MISS_STEP_MS = 1000;

export default function TacticsPuzzles({ daily = false, onLeaveDaily }: { daily?: boolean; onLeaveDaily?: () => void }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const rawMode = params.get('mode');
  const mode: Mode = MODES.includes(rawMode as Mode) ? (rawMode as Mode) : 'puzzles';
  // Keeps the rest of the URL (?tab=puzzles on /train), drops ?daily.
  const setMode = (next: Mode) => setParams((p) => {
    const q = new URLSearchParams(p);
    q.delete('daily');
    if (next === 'puzzles') q.delete('mode'); else q.set('mode', next);
    return q;
  }, { replace: true });
  const [theme, setTheme] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // A Lichess theme from the list, instead of one of the chips.
  const [tag, setTag] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [openingText, setOpeningText] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>(() => {
    const saved = localStorage.getItem(DIFFICULTY_KEY);
    return DIFFICULTIES.includes(saved as Difficulty) ? (saved as Difficulty) : 'normal';
  });
  const [run, setRun] = useState(0);
  const { data: stats } = useQuery({ queryKey: STATS_KEY, queryFn: () => api.get<Stats>('/api/tactics/stats') });
  const { data: library } = useQuery({ queryKey: ['tactics-library'], queryFn: () => api.get<Library>('/api/tactics/library'), staleTime: 10 * 60_000, enabled: !daily });
  const { data: today } = useQuery({
    queryKey: ['tactics-daily-play', run],
    queryFn: () => api.get<Daily>(`/api/tactics/daily?today=${localDay()}`),
    enabled: daily,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const query = new URLSearchParams({
    ...(tag ? { tag } : theme ? { theme } : {}),
    ...(opening ? { opening } : {}),
    ...(difficulty !== 'normal' ? { difficulty } : {}),
  }).toString();
  const { data: next, isLoading, isError } = useQuery({
    queryKey: ['tactics-next', query, run],
    queryFn: () => api.get<{ puzzle: TacticsPuzzle | null }>(`/api/tactics/next${query ? `?${query}` : ''}`),
    enabled: !daily && mode === 'puzzles',
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  // The opening box takes the readable name; the server wants the tag.
  const openingByName = useMemo(() => new Map((library?.openings ?? []).map((o) => [openingName(o.name), o.name])), [library]);
  function pickOpening(text: string) {
    setOpeningText(text);
    const found = text.trim() === '' ? null : openingByName.get(text.trim()) ?? null;
    if (found !== opening && (found || text.trim() === '')) { setOpening(found); setRun((r) => r + 1); }
  }
  function pickDifficulty(d: Difficulty) {
    localStorage.setItem(DIFFICULTY_KEY, d);
    setDifficulty(d);
    setRun((r) => r + 1);
  }
  const data = daily ? today : next;
  const loading = daily ? !today : isLoading;

  if (daily && today) {
    return (
      <div className="space-y-3">
        <div className="card flex flex-wrap items-center justify-between gap-2 p-3">
          <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{t('train.puzzles.daily.title')}</div>
          <div className="flex items-center gap-3 text-xs text-chesscom-500">
            {today.streak > 0 && <span className="flex items-center gap-1"><Flame className="h-3.5 w-3.5 text-gold-600" />{t('home.dailyStreak', { count: today.streak })}</span>}
            <button onClick={onLeaveDaily} className="underline-offset-2 hover:underline">{t('train.puzzles.daily.more')}</button>
          </div>
        </div>
        {today.done && <div className="px-1 text-xs text-chesscom-500">{t('train.puzzles.daily.already')}</div>}
        {!today.puzzle && (
          <div className="card flex flex-col items-center gap-2 p-10 text-center">
            <Trophy className="h-8 w-8 text-gold-500" />
            <div className="text-base font-semibold">{t('train.puzzles.allDone')}</div>
          </div>
        )}
        {today.puzzle && (
          <Puzzle key={`${today.puzzle.id}-${run}`} puzzle={today.puzzle} stats={stats ?? null} daily={today.day} onNext={() => onLeaveDaily?.()} />
        )}
      </div>
    );
  }
  if (daily) return <div className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;

  const modeTabs = (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-chesscom-200 [scrollbar-width:none] dark:border-chesscom-700 lg:flex-wrap lg:overflow-visible">
      {MODES.map((m) => {
        const Icon = { puzzles: Zap, rush: Timer, streak: Flame, leaderboard: ListOrdered }[m];
        return (
          <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={`tab-pill flex shrink-0 items-center gap-1.5 whitespace-nowrap ${mode === m ? 'is-active' : ''}`}>
            <Icon className="h-4 w-4" /> {t(`train.puzzles.modes.${m}`)}
          </button>
        );
      })}
    </div>
  );
  if (mode === 'rush' || mode === 'streak') return <div className="space-y-3">{modeTabs}<PuzzleRush kind={mode} /></div>;
  if (mode === 'leaderboard') return <div className="space-y-3">{modeTabs}<PuzzleLeaderboard /></div>;

  const themes = library?.themes ?? [];
  return (
    <div className="space-y-3">
      {modeTabs}
      {/* On a phone or tablet the filters fold away, so the board and Next fit on one screen. */}
      <button onClick={() => setFiltersOpen((o) => !o)} aria-expanded={filtersOpen} className="flex w-full items-center justify-between rounded-lg border border-chesscom-200 px-3 py-1.5 text-xs text-chesscom-600 dark:border-chesscom-700 dark:text-chesscom-300 lg:hidden">
        <span className="truncate">
          <span className="font-semibold">{t('train.puzzles.filters.title', { defaultValue: 'Filters' })}:</span>{' '}
          {[tag ? themeName(t, tag) : theme ? t(`train.puzzles.themes.${theme}`) : t('train.puzzles.themes.all'), t(`train.puzzles.difficulty.${difficulty}`), opening ? openingName(opening) : null].filter(Boolean).join(' · ')}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${filtersOpen ? 'rotate-180' : ''}`} />
      </button>
      <div className={`space-y-3 ${filtersOpen ? '' : 'hidden lg:block'}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <ThemeChip active={theme === null && tag === null} onClick={() => { setTheme(null); setTag(null); setRun((r) => r + 1); }} label={t('train.puzzles.themes.all')} />
        {THEMES.map((th) => (
          <ThemeChip key={th} active={tag === null && theme === th} onClick={() => { setTheme(th); setTag(null); setRun((r) => r + 1); }} label={t(`train.puzzles.themes.${th}`)} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div role="group" aria-label={t('train.puzzles.difficulty.label')} className="flex overflow-hidden rounded-lg border border-chesscom-200 dark:border-chesscom-700">
          {DIFFICULTIES.map((d) => (
            <button
              key={d}
              onClick={() => pickDifficulty(d)}
              aria-pressed={difficulty === d}
              className={`px-3 py-1.5 ${difficulty === d ? 'bg-board-dark/15 font-semibold text-chesscom-900 dark:text-chesscom-100' : 'text-chesscom-600 hover:bg-chesscom-100 dark:text-chesscom-300 dark:hover:bg-chesscom-700/40'}`}
            >
              {t(`train.puzzles.difficulty.${d}`)}
            </button>
          ))}
        </div>
        {themes.length > 0 && (
          <select
            className="input w-auto py-1.5 text-xs"
            aria-label={t('train.puzzles.filters.theme')}
            value={tag ?? ''}
            onChange={(e) => { setTag(e.target.value || null); setRun((r) => r + 1); }}
          >
            <option value="">{t('train.puzzles.filters.anyTheme')}</option>
            {themes.map((th) => ({ ...th, label: themeName(t, th.name) })).sort((a, b) => a.label.localeCompare(b.label)).map((th) => (
              <option key={th.name} value={th.name}>{th.label}</option>
            ))}
          </select>
        )}
        {library?.full && (
          <>
            <input
              className="input w-64 max-w-full py-1.5 text-xs"
              list="puzzle-openings"
              aria-label={t('train.puzzles.filters.opening')}
              placeholder={t('train.puzzles.filters.openingPlaceholder')}
              value={openingText}
              onChange={(e) => pickOpening(e.target.value)}
            />
            <datalist id="puzzle-openings">
              {library.openings.map((o) => <option key={o.name} value={openingName(o.name)} />)}
            </datalist>
          </>
        )}
        {(tag || opening) && (
          <button onClick={() => { setTag(null); setOpening(null); setOpeningText(''); setRun((r) => r + 1); }} className="text-chesscom-500 underline-offset-2 hover:underline">
            {t('train.puzzles.filters.clear')}
          </button>
        )}
      </div>
      </div>

      {loading && <div className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>}
      {!daily && isError && <div className="card p-10 text-center text-sm text-move-mistake">{t('train.puzzles.loadError')}</div>}
      {data && !data.puzzle && (
        <div className="card flex flex-col items-center gap-2 p-10 text-center">
          <Trophy className="h-8 w-8 text-gold-500" />
          <div className="text-base font-semibold">{theme || tag || opening ? t('train.puzzles.filters.noneLeft') : t('train.puzzles.allDone')}</div>
          {(theme || tag || opening) && (
            <button onClick={() => { setTheme(null); setTag(null); setOpening(null); setOpeningText(''); setRun((r) => r + 1); }} className="btn-secondary mt-2 text-sm">
              {t('train.puzzles.filters.clear')}
            </button>
          )}
        </div>
      )}
      {data?.puzzle && (
        <Puzzle key={`${data.puzzle.id}-${run}`} puzzle={data.puzzle} stats={stats ?? null} onNext={() => setRun((r) => r + 1)} />
      )}
    </div>
  );
}

function ThemeChip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full border px-3 py-1 text-xs transition-colors ${
        active
          ? 'border-board-dark bg-board-dark/10 font-semibold text-chesscom-900 dark:text-chesscom-100'
          : 'border-chesscom-200 text-chesscom-600 hover:bg-chesscom-100 dark:border-chesscom-700 dark:text-chesscom-300 dark:hover:bg-chesscom-700/40'
      }`}
    >
      {label}
    </button>
  );
}

function Puzzle({ puzzle, stats, daily, onNext }: { puzzle: TacticsPuzzle; stats: Stats | null; daily?: string; onNext: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const player = playerOf(puzzle);
  // How many moves of the line are on the board. 0: the opponent's first
  // move is still to come.
  const [n, setN] = useState(0);
  const [status, setStatus] = useState<Status>('play');
  // The first try: lost with the first wrong move, the solution or a second
  // hint (sent once). One hint (the piece) still counts, for a small gain.
  const [clean, setClean] = useState(true);
  const [hinted, setHinted] = useState(false);
  const [hint, setHint] = useState<'none' | 'piece' | 'move'>('none');
  // A hinted try that hasn't been sent: leaving the puzzle loses it.
  const unsent = useRef(false);
  const [coachIt, setCoachIt] = useState(false);
  const [result, setResult] = useState<Attempt | null>(null);
  const [boardKey, setBoardKey] = useState(0);
  // The last wrong try, and how much of it the board shows: 0 the puzzle,
  // 1 your move, k > 1 also the refutation's first k - 1 moves.
  const [miss, setMiss] = useState<Miss | null>(null);
  const [missStep, setMissStep] = useState(0);
  const [replay, setReplay] = useState(0);
  const [ring, setRing] = useState(false);
  const [explain, setExplain] = useState(false);
  // Solved with checkmate: the same celebration as a won game (the king stays down).
  const [mated, setMated] = useState(false);
  const [mateOpen, setMateOpen] = useState(false);
  const missSeq = useRef(0);
  const flashAt = useRef(0);
  const { data: coach } = useQuery({
    queryKey: ['coach-status'],
    queryFn: () => api.get<{ configured: boolean }>('/api/coach/status'),
    staleTime: 5 * 60_000,
  });

  const pos = useMemo(() => positionAt(puzzle, n), [puzzle, n]);
  const done = n >= puzzle.moves.length;
  const yourTurn = !done && n % 2 === 1 && (status === 'play' || status === 'wrong');
  const frames = useMemo(() => (miss ? missFrames(positionAt(puzzle, miss.n).fen, miss.uci, miss.facts?.line ?? []) : []), [miss, puzzle]);
  const frame = missStep > 0 && frames.length ? frames[Math.min(missStep, frames.length) - 1]! : null;

  function send(solved: boolean, withHint = false) {
    unsent.current = false;
    api.post<Attempt>('/api/tactics/attempt', { id: puzzle.id, solved, ...(withHint ? { hint: true } : {}), ...(daily ? { daily } : {}) })
      .then((r) => {
        setResult(r);
        void qc.invalidateQueries({ queryKey: STATS_KEY });
        if (daily) void qc.invalidateQueries({ queryKey: DAILY_KEY });
      })
      .catch(() => { /* the puzzle goes on; the rating just didn't change */ });
  }
  function lose() {
    if (!clean) return;
    setClean(false);
    send(false);
  }

  // Off to another puzzle after a hint, unsolved: that's a miss.
  useEffect(() => () => {
    if (unsent.current) void api.post('/api/tactics/attempt', { id: puzzle.id, solved: false, ...(daily ? { daily } : {}) }).catch(() => {});
  }, [puzzle.id, daily]);

  // The opponent's moves (the first one, and each reply) after a short pause.
  useEffect(() => {
    if (done || n % 2 === 1 || status === 'solved') return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setN(n + 1);
    }, n === 0 ? 700 : 450);
    return () => window.clearTimeout(id);
  }, [n, done, status, puzzle]);

  // The refutation, one move at a time — the first once your move has
  // flashed and the answer is in (this runs again when it arrives).
  useEffect(() => {
    if (missStep === 0 || missStep >= frames.length) return;
    const wait = missStep === 1 ? Math.max(0, MISS_FLASH_MS - (Date.now() - flashAt.current)) : MISS_STEP_MS;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(frames[missStep]!.san));
      setMissStep(missStep + 1);
    }, wait);
    return () => window.clearTimeout(id);
  }, [missStep, frames, replay]);

  // The red ring around the board, briefly.
  useEffect(() => {
    if (!ring) return;
    const id = window.setTimeout(() => setRing(false), 900);
    return () => window.clearTimeout(id);
  }, [ring, replay]);

  // "Show me": play the rest of the line, one move at a time.
  useEffect(() => {
    if (status !== 'shown' || done || n % 2 === 0) return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setN(n + 1);
    }, 700);
    return () => window.clearTimeout(id);
  }, [status, n, done, puzzle]);

  function onMove(uci: string) {
    if (!yourTurn) { setBoardKey((k) => k + 1); return; }
    if (isRightMove(puzzle, n, uci)) {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setHint('none');
      setStatus('play');
      if (n + 1 >= puzzle.moves.length) {
        setN(puzzle.moves.length);
        setStatus('solved');
        if (sanAt(puzzle, n).endsWith('#')) {
          setMated(true);
          setMateOpen(true); // fireworks and fanfare come with the overlay
        } else {
          void celebrate(clean && !hinted ? 'clean' : 'solved');
        }
        if (clean) send(true, hinted);
      } else {
        setN(n + 1);
      }
      return;
    }
    // The move stays on the board, in red, while the server works out the
    // answer to it.
    const id = ++missSeq.current;
    const fen = pos.fen;
    setMiss({ id, n, uci, san: sanOf(fen, uci), facts: null, loading: true });
    setStatus('wrong');
    setExplain(false);
    showMiss();
    lose();
    api.post<PuzzleMiss>('/api/tactics/refute', { fen, uci })
      .then((facts) => setMiss((m) => (m?.id === id ? { ...m, facts, loading: false } : m)))
      .catch(() => setMiss((m) => (m?.id === id ? { ...m, loading: false } : m)));
  }

  /** Play the wrong try out on the board (again). */
  function showMiss() {
    flashAt.current = Date.now();
    setMissStep(1);
    setReplay((r) => r + 1);
    setRing(true);
    playSound('wrong');
  }

  function replayMiss() {
    if (!finished) setStatus('wrong');
    showMiss();
  }

  /** Back to the position the wrong move was played in. */
  function tryAgain() {
    setMissStep(0);
    setStatus('play');
    setBoardKey((k) => k + 1);
  }

  function showHint() {
    if (clean && !hinted && hint === 'none') {
      setHinted(true);
      unsent.current = true;
    } else {
      lose();
    }
    setMissStep(0);
    if (status === 'wrong') setStatus('play');
    setHint(hint === 'none' ? 'piece' : 'move');
  }

  function showSolution() {
    lose();
    setMissStep(0);
    setHint('none');
    setStatus('shown');
  }

  const arrows = useMemo(() => {
    if (!yourTurn || hint === 'none') return [];
    const uci = puzzle.moves[n]!;
    return hint === 'piece'
      ? [{ orig: uci.slice(0, 2), brush: 'paleBlue' }]
      : [{ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'paleBlue' }];
  }, [yourTurn, hint, puzzle, n]);

  const finished = status === 'solved' || (status === 'shown' && done);
  const delta = result?.rated ? result.rating_after - result.rating_before : null;
  const marks = frame ? frameMarks(frame, missStep === 1, player) : null;
  // Solved: the last move's squares go green and a ✓ lands on its square.
  const solvedMove = status === 'solved' && done && !frame ? pos.lastMove : undefined;
  const solvedMarks = solvedMove ? { [solvedMove[0]]: 'puzzle-solved', [solvedMove[1]]: 'puzzle-solved' } : undefined;
  const missText = miss?.facts ? missSentences(miss.facts, t, player, puzzleMateIn(puzzle, miss.n), finished) : null;
  const missBody = miss && (miss.loading
    ? <div className="flex items-center gap-1.5 text-chesscom-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('train.puzzles.miss.loading')}</div>
    : (missText ?? [t('train.puzzles.miss.none')]).map((line, i) => <p key={i}>{line}</p>));
  const canReplay = !!miss?.facts?.line.length;

  return (
    <div className={`flex flex-col gap-4 lg:flex-row ${finished || (status === 'shown' && done) ? 'pb-16 lg:pb-0' : ''}`}>
      <div className={`mx-auto w-full lg:max-w-[640px] lg:flex-1 board-theme-${user?.profile.board_theme ?? 'green'}`}>
        <div className={`rounded-md transition-shadow ${ring ? 'ring-4 ring-bad/80' : solvedMove ? 'puzzle-solved-ring' : ''}`}>
          <ChessBoard
            fen={frame?.fen ?? pos.fen}
            orientation={player}
            turnColor={frame?.turn ?? pos.turn}
            movable={yourTurn && !frame}
            onMove={onMove}
            lastMove={(frame?.lastMove ?? pos.lastMove) as never}
            arrows={(marks?.arrows ?? arrows) as never}
            squareClasses={marks?.squares ?? solvedMarks}
            solvedSquare={solvedMove?.[1]}
            animate={missStep > 1}
            resetKey={boardKey}
            toppleKing={mated && done && !frame ? (player === 'white' ? 'black' : 'white') : undefined}
          />
        </div>
      </div>

      <aside className="space-y-3 lg:w-[340px]">
        <div className="card p-4">
          <div className="flex items-center justify-between">
            <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.puzzles.yourRating')}</div>
            {stats && <div className="text-[11px] text-chesscom-400">{t('train.puzzles.solvedOf', { solved: stats.solved, played: stats.played })}</div>}
          </div>
          <div className="mt-1 flex items-end gap-2">
            <span className="font-mono text-3xl font-bold tabular-nums text-chesscom-900 dark:text-chesscom-100">
              {result?.rated ? result.rating_after : stats?.rating ?? '—'}{stats?.provisional && '?'}
            </span>
            {delta !== null && (
              <span className={`mb-1 flex items-center gap-0.5 font-mono text-sm font-semibold ${delta >= 0 ? 'text-board-dark' : 'text-move-mistake'}`}>
                {delta >= 0 ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                {delta >= 0 ? `+${delta}` : delta}
              </span>
            )}
          </div>
          {stats?.provisional && <div className="mt-1 text-[11px] text-chesscom-400">{t('train.puzzles.provisional')}</div>}
        </div>

        <div className={`card p-4 ${status === 'wrong' ? 'border-bad bg-bad/5 dark:bg-bad/10' : finished && status === 'solved' ? 'border-board-dark bg-board-dark/5' : ''}`}>
          {!finished && status !== 'wrong' && (
            <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              {n === 0 ? t('train.puzzles.watch') : player === 'white' ? t('train.puzzles.findWhite') : t('train.puzzles.findBlack')}
            </div>
          )}
          {status === 'play' && miss && miss.n === n && !done && (
            <button onClick={replayMiss} className="mt-1 text-xs text-chesscom-500 underline-offset-2 hover:underline">
              {t('train.puzzles.miss.why', { move: miss.san })}
            </button>
          )}
          {status === 'wrong' && miss && (
            <>
              <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
                <X className="mt-0.5 h-5 w-5 shrink-0 text-bad" />
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold text-chesscom-900 dark:text-chesscom-100">{t('train.puzzles.miss.title', { move: miss.san })}</div>
                  {missBody}
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <button onClick={tryAgain} className="btn-primary flex-1 text-sm">
                  <RotateCcw className="h-4 w-4" /> {t('train.puzzles.miss.tryAgain')}
                </button>
                {canReplay && (
                  <button onClick={replayMiss} className="btn-secondary flex-1 text-sm">
                    <Play className="h-4 w-4" /> {t('train.puzzles.miss.replay')}
                  </button>
                )}
              </div>
            </>
          )}
          {finished && status === 'solved' && (
            <div className="flex items-start gap-2 text-sm font-semibold">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-board-dark" /> {!clean ? t('train.puzzles.solvedLate') : hinted ? t('train.puzzles.hinted.solved') : t('train.puzzles.solved')}
            </div>
          )}
          {status === 'shown' && (
            <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <Eye className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" /> {done ? t('train.puzzles.shownDone') : t('train.puzzles.showing')}
            </div>
          )}
          {!clean && !finished && status !== 'shown' && <div className="mt-1 text-xs text-chesscom-500">{t('train.puzzles.notRated')}</div>}
          {clean && hinted && !finished && <div className="mt-1 text-xs text-chesscom-500">{t('train.puzzles.hinted.note')}</div>}
          {coach?.configured && ((finished && status === 'solved') || (status === 'shown' && done)) && !coachIt && (
            <button onClick={() => setCoachIt(true)} className="btn-secondary mt-3 w-full text-sm">
              <Sparkles className="h-4 w-4" /> {t('train.puzzles.coach.explain')}
            </button>
          )}
          {daily && finished && result?.streak !== undefined && result.streak > 0 && (
            <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-gold-700 dark:text-gold-400">
              <Flame className="h-3.5 w-3.5" /> {t('home.dailyStreak', { count: result.streak })}
            </div>
          )}

          {!finished && status !== 'shown' && n > 0 && (
            <div className="mt-3 flex gap-2">
              <button onClick={showHint} disabled={hint === 'move'} className="btn-secondary flex-1 text-sm">
                <Lightbulb className="h-4 w-4" /> {hint === 'none' ? t('train.puzzles.hint') : t('train.puzzles.hintMove')}
              </button>
              <button onClick={showSolution} className="btn-secondary flex-1 text-sm">
                <Eye className="h-4 w-4" /> {t('train.puzzles.solution')}
              </button>
            </div>
          )}
          {/* Below lg, Next is the bar above the tab bar instead (see below). */}
          {(finished || status === 'shown') && (
            <div className={`mt-3 gap-2 ${status === 'shown' && done ? 'flex' : 'hidden lg:flex'}`}>
              {status === 'shown' && done && (
                <button onClick={() => { setN(1); setStatus('play'); setMissStep(0); setMated(false); setBoardKey((k) => k + 1); }} className="btn-secondary flex-1 text-sm">
                  <RotateCcw className="h-4 w-4" /> {t('train.puzzles.tryIt')}
                </button>
              )}
              <button onClick={onNext} disabled={!done} className="btn-primary hidden flex-1 text-sm lg:inline-flex">
                {daily ? t('train.puzzles.daily.more') : t('train.puzzles.next')} <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        {/* Below lg the panel sits under the board, out of sight on a phone:
            Next also rides above the bottom tab bar once the puzzle is over. */}
        {(finished || (status === 'shown' && done)) && (
          <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-chesscom-200 bg-white/95 p-2 backdrop-blur dark:border-chesscom-700 dark:bg-chesscom-900/95 lg:hidden">
            <button onClick={onNext} className="btn-primary w-full text-sm">
              {daily ? t('train.puzzles.daily.more') : t('train.puzzles.next')} <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {coachIt && (
          <div className="card p-4 text-sm">
            <CoachPanel
              systemConfigured
              request={() => coachSolutionRequest(puzzle)}
              autoPlay
              debounceMs={0}
              triggerKey={`${puzzle.id}:solution`}
              compact
            />
          </div>
        )}

        {/* Once it's over: the wrong try again, to replay — and the AI coach
            on it, which names the better move, so never before. */}
        {finished && miss && (
          <div className="card space-y-2 p-4 text-sm text-chesscom-700 dark:text-chesscom-200">
            {/* Not uppercase: it would turn the SAN into "RXC7+". */}
            <div className="flex items-center gap-1.5 text-xs font-semibold text-chesscom-500">
              <X className="h-3.5 w-3.5 text-bad" /> {t('train.puzzles.miss.recap', { move: miss.san })}
            </div>
            <div className="space-y-1">{missBody}</div>
            <div className="flex gap-2">
              {missStep > 0 ? (
                <button onClick={() => setMissStep(0)} className="btn-secondary flex-1 text-sm">
                  <Undo2 className="h-4 w-4" /> {t('train.puzzles.miss.back')}
                </button>
              ) : canReplay && (
                <button onClick={replayMiss} className="btn-secondary flex-1 text-sm">
                  <Play className="h-4 w-4" /> {t('train.puzzles.miss.replay')}
                </button>
              )}
              {coach?.configured && miss.facts && !explain && (
                <button onClick={() => setExplain(true)} className="btn-secondary flex-1 text-sm">
                  <Sparkles className="h-4 w-4" /> {t('train.puzzles.miss.explainMore')}
                </button>
              )}
            </div>
            {explain && miss.facts && (
              <CoachPanel
                systemConfigured
                request={() => coachMissRequest(puzzle, miss.n, miss.facts!)}
                autoPlay
                debounceMs={0}
                triggerKey={`${puzzle.id}:${miss.id}`}
                compact
              />
            )}
          </div>
        )}

        {finished && puzzle.openings && puzzle.openings.length > 0 && (
          <div className="card flex items-center gap-1.5 p-3 text-xs text-chesscom-500">
            <BookOpen className="h-3.5 w-3.5 shrink-0" /> {openingName(puzzle.openings.at(-1)!)}
          </div>
        )}
        <div className="card flex items-center justify-between p-3 text-xs text-chesscom-500">
          <span className="flex items-center gap-1.5"><Zap className="h-3.5 w-3.5 text-gold-600" /> {t('train.puzzles.puzzleRating', { rating: puzzle.rating })}</span>
          {finished && (
            <a href={`https://lichess.org/training/${puzzle.id}`} target="_blank" rel="noreferrer noopener" className="underline-offset-2 hover:underline">
              {t('train.puzzles.onLichess')}
            </a>
          )}
        </div>
        {!finished && status !== 'shown' && <div className="px-1 text-[11px] leading-relaxed text-chesscom-400">{t('train.puzzles.rules')}</div>}
      </aside>
      <VictoryOverlay open={mateOpen} how="checkmate" autoDismissMs={2500} onDismiss={() => setMateOpen(false)} />
    </div>
  );
}
