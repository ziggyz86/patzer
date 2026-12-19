// Puzzle Rush, Puzzle Streak and the puzzle leaderboards (Train → Puzzles).
//
//   - Rush: 3 or 5 minutes, as many puzzles as you can; the third miss ends it.
//   - Streak: no clock; the first miss ends it.
//
// Both get harder as you go: the n-th puzzle is picked near a rating that
// rises with n, the same for everyone, so scores compare. Your best score per
// mode is kept (the highest of your runs) and ranked against this server's
// other players. Runs never change the puzzle rating, but a puzzle you met in
// one doesn't come back anywhere (tactics.ts `seenBy`).
//
// Like the Puzzles tab the page checks the moves (it has the solution); the
// server keeps the score honest where it can: one answer per served puzzle,
// in order, and none after the clock ran out.

import { db } from '../db.js';
import { PROVISIONAL_RD_THRESHOLD } from './glicko.js';
import { pickPuzzle, ratingOf, seenBy, type TacticsPuzzle } from './tactics.js';

export const RUN_MODES = ['rush3', 'rush5', 'streak'] as const;
export type RunMode = typeof RUN_MODES[number];

/** Seconds on a Rush clock; Streak has none. */
const DURATION: Record<RunMode, number | null> = { rush3: 180, rush5: 300, streak: null };
/** Misses that end a run. */
const MAX_STRIKES: Record<RunMode, number> = { rush3: 3, rush5: 3, streak: 1 };
/** The n-th puzzle (from 0) is rated about start + step × n. A longer Rush
 *  climbs more slowly. */
const RAMP: Record<RunMode, { start: number; step: number }> = {
  rush3: { start: 600, step: 40 },
  rush5: { start: 600, step: 30 },
  streak: { start: 800, step: 30 },
};
/** Rush prefers quick puzzles: at most two moves of yours. */
const RUSH_MAX_MOVES = 4;
/** An answer this late after the clock ran out still counts (the network). */
const GRACE_MS = 3000;

interface RunRow {
  id: number;
  user_id: number;
  mode: RunMode;
  score: number;
  strikes: number;
  current: string | null;
  started_ms: number;
  ended_at: string | null;
}

export interface RunState {
  id: number;
  mode: RunMode;
  score: number;
  strikes: number;
  max_strikes: number;
  /** When the Rush clock runs out (epoch ms); null for Streak. */
  ends_at: number | null;
  over: boolean;
  /** Your best score in this mode, this run included. */
  best: number;
}

export interface RunStep { run: RunState; puzzle: TacticsPuzzle | null }

export function bestScore(userId: number, mode: RunMode): number {
  const row = db.prepare('SELECT MAX(score) AS best FROM tactics_runs WHERE user_id = ? AND mode = ?').get(userId, mode) as { best: number | null };
  return row.best ?? 0;
}

function stateOf(r: RunRow): RunState {
  const duration = DURATION[r.mode];
  return {
    id: r.id,
    mode: r.mode,
    score: r.score,
    strikes: r.strikes,
    max_strikes: MAX_STRIKES[r.mode],
    ends_at: duration === null ? null : r.started_ms + duration * 1000,
    over: r.ended_at !== null,
    best: bestScore(r.user_id, r.mode),
  };
}

function load(userId: number, runId: number): RunRow | undefined {
  return db.prepare('SELECT * FROM tactics_runs WHERE id = ? AND user_id = ?').get(runId, userId) as RunRow | undefined;
}

function end(runId: number): void {
  db.prepare(`UPDATE tactics_runs SET current = NULL, ended_at = datetime('now') WHERE id = ? AND ended_at IS NULL`).run(runId);
}

/** Pick the run's next puzzle (the n-th) and make it current; ends the run
 *  when there is none left. */
function serve(r: RunRow, rng: () => number): TacticsPuzzle | null {
  const n = r.score + r.strikes;
  const ramp = RAMP[r.mode];
  const puzzle = pickPuzzle({
    themes: null,
    opening: null,
    target: ramp.start + ramp.step * n,
    window: 50,
    skip: seenBy(r.user_id),
    rng,
    ...(r.mode === 'streak' ? {} : { maxMoves: RUSH_MAX_MOVES }),
  });
  if (!puzzle) { end(r.id); return null; }
  db.prepare('INSERT INTO tactics_run_puzzles (user_id, puzzle_id, run_id) VALUES (?, ?, ?)').run(r.user_id, puzzle.id, r.id);
  db.prepare('UPDATE tactics_runs SET current = ? WHERE id = ?').run(puzzle.id, r.id);
  return puzzle;
}

/** Start a run, with its first puzzle. Any run of yours still open ends. */
export function startRun(userId: number, mode: RunMode, now = Date.now(), rng = Math.random): RunStep {
  return db.transaction(() => {
    db.prepare(`UPDATE tactics_runs SET current = NULL, ended_at = datetime('now') WHERE user_id = ? AND ended_at IS NULL`).run(userId);
    const id = Number(db.prepare('INSERT INTO tactics_runs (user_id, mode, started_ms) VALUES (?, ?, ?)').run(userId, mode, now).lastInsertRowid);
    const puzzle = serve(load(userId, id)!, rng);
    return { run: stateOf(load(userId, id)!), puzzle };
  })();
}

export type AnswerError = 'not_found' | 'over' | 'wrong_puzzle';

/** Your answer to the run's current puzzle; the next puzzle unless the run is
 *  over. An answer after the clock ran out ends the run and doesn't count. */
export function answerRun(userId: number, runId: number, puzzleId: string, solved: boolean, now = Date.now(), rng = Math.random): RunStep | AnswerError {
  return db.transaction((): RunStep | AnswerError => {
    const r = load(userId, runId);
    if (!r) return 'not_found';
    if (r.ended_at !== null) return 'over';
    if (r.current !== puzzleId) return 'wrong_puzzle';
    const duration = DURATION[r.mode];
    if (duration !== null && now > r.started_ms + duration * 1000 + GRACE_MS) {
      end(r.id);
      return { run: stateOf(load(userId, runId)!), puzzle: null };
    }
    db.prepare('UPDATE tactics_run_puzzles SET solved = ? WHERE user_id = ? AND puzzle_id = ?').run(solved ? 1 : 0, userId, puzzleId);
    db.prepare(`UPDATE tactics_runs SET ${solved ? 'score = score + 1' : 'strikes = strikes + 1'}, current = NULL WHERE id = ?`).run(r.id);
    const after = load(userId, runId)!;
    let puzzle: TacticsPuzzle | null = null;
    if (after.strikes >= MAX_STRIKES[r.mode]) end(r.id);
    else puzzle = serve(after, rng);
    return { run: stateOf(load(userId, runId)!), puzzle };
  })();
}

/** End a run: the clock ran out, or you gave up. */
export function finishRun(userId: number, runId: number): RunState | null {
  const r = load(userId, runId);
  if (!r) return null;
  end(r.id);
  return stateOf(load(userId, runId)!);
}

// ---- Leaderboards ----

export interface BoardEntry {
  user_id: number;
  display_name: string;
  avatar_emoji: string;
  value: number;
  is_me: boolean;
  /** Puzzle rating only: still settling in. */
  provisional?: boolean;
  /** Puzzle rating: puzzles rated; runs: when the best run was. */
  played?: number;
  at?: number;
}

const BOARD_SIZE = 25;

/** This server's puzzle leaderboards: puzzle rating, best Rush per length and
 *  best Streak. Only profiles that have played appear. */
export function leaderboards(meId: number): Record<'rating' | RunMode, BoardEntry[]> {
  const ratings = (db.prepare(`
    SELECT r.user_id, p.display_name, p.avatar_emoji,
      (SELECT COUNT(*) FROM tactics_attempts a WHERE a.user_id = r.user_id) AS played
    FROM tactics_ratings r JOIN profiles p ON p.user_id = r.user_id
  `).all() as { user_id: number; display_name: string; avatar_emoji: string; played: number }[])
    .map((row) => {
      const r = ratingOf(row.user_id);
      return {
        user_id: row.user_id, display_name: row.display_name, avatar_emoji: row.avatar_emoji,
        value: Math.round(r.rating), is_me: row.user_id === meId,
        provisional: r.rd > PROVISIONAL_RD_THRESHOLD, played: row.played,
      };
    })
    .sort((a, b) => b.value - a.value)
    .slice(0, BOARD_SIZE);

  // SQLite fills the bare `started_ms` from the row that has the MAX(score).
  const runs = db.prepare(`
    SELECT t.user_id, p.display_name, p.avatar_emoji, MAX(t.score) AS value, t.started_ms AS at
    FROM tactics_runs t JOIN profiles p ON p.user_id = t.user_id
    WHERE t.mode = ? AND t.score > 0
    GROUP BY t.user_id
    ORDER BY value DESC, at ASC
    LIMIT ${BOARD_SIZE}
  `);
  const board = (mode: RunMode) => (runs.all(mode) as Omit<BoardEntry, 'is_me'>[])
    .map((e) => ({ ...e, is_me: e.user_id === meId }));
  return { rating: ratings, rush3: board('rush3'), rush5: board('rush5'), streak: board('streak') };
}
