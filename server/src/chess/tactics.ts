// Tactic puzzles — the "Puzzles" tab of the Train page. Unlike the Tactic
// Trainer (puzzles from your own mistakes, routes/train.ts) these are puzzles
// from the Lichess puzzle database (CC0): the whole of it once an admin has
// imported it (chess/puzzleLibrary.ts), otherwise the few thousand popular,
// often-played ones that ship with Patzer (chess/tacticsSet.json, made by
// scripts/build-tactics-set.mjs — see there).
//
// Each profile has a puzzle rating (Glicko-1, the same maths as the game
// ratings). A puzzle counts as a game against its own Lichess rating; only the
// first try at a puzzle is rated, and the next puzzle is picked close to your
// rating from the ones you haven't tried yet.

import { db } from '../db.js';
import { GLICKO_DEFAULTS, PROVISIONAL_RD_THRESHOLD, inflateRd, updateGlicko } from './glicko.js';
import { libraryInfo, libraryPuzzle, pickFromLibrary } from './puzzleLibrary.js';
import TACTICS_SET from './tacticsSet.json' with { type: 'json' };

export interface TacticsPuzzle {
  id: string;
  /** Position before the opponent's move that sets the puzzle up. */
  fen: string;
  /** UCI: the opponent's move first, then yours and theirs in turn — the
   *  line ends with your move. */
  moves: string[];
  rating: number;
  themes: string[];
  /** Lichess opening tags (full library only). */
  openings?: string[];
}

/** The theme filters the page offers, each a set of Lichess theme tags. */
export const THEME_FILTERS: Record<string, string[]> = {
  mate: ['mate'],
  fork: ['fork'],
  pin: ['pin', 'skewer'],
  discovered: ['discoveredAttack', 'doubleCheck'],
  sacrifice: ['sacrifice'],
  hanging: ['hangingPiece', 'trappedPiece'],
  defence: ['defensiveMove'],
  endgame: ['endgame'],
};

/** How far "easier" and "harder" move the puzzles from your rating. */
export const DIFFICULTY_OFFSET = { easier: -300, normal: 0, harder: 300 } as const;
export type Difficulty = keyof typeof DIFFICULTY_OFFSET;

/** What the Puzzles tab asks for. `theme` is one of THEME_FILTERS, `tag` any
 *  Lichess theme, `opening` a Lichess opening tag (full library only). */
export interface PuzzleFilter {
  theme?: string | null;
  tag?: string | null;
  opening?: string | null;
  difficulty?: Difficulty;
}

/** A puzzle's rating is well known after thousands of plays. */
const PUZZLE_RD = 80;
/** A solve with one hint (the piece, not the move) earns this share of a
 *  clean solve's gain. */
export const HINT_SHARE = 0.25;

let cache: TacticsPuzzle[] | null = null;

/** Every puzzle, sorted by rating (parsed once, on first use). */
export function allPuzzles(): TacticsPuzzle[] {
  if (cache) return cache;
  cache = TACTICS_SET.puzzles.map((line) => {
    const [id, fen, moves, rating, themes] = line.split('|');
    return { id: id!, fen: fen!, moves: moves!.split(' '), rating: Number(rating), themes: themes ? themes.split(' ') : [] };
  }).sort((a, b) => a.rating - b.rating);
  return cache;
}

/** A puzzle by its Lichess id: from the library, the bundled set, or a past
 *  puzzle of the day (kept whole, so it outlives a library refresh). */
export function puzzleById(id: string): TacticsPuzzle | undefined {
  const found = libraryPuzzle(id) ?? allPuzzles().find((p) => p.id === id);
  if (found) return found;
  const daily = db.prepare('SELECT puzzle FROM daily_puzzles WHERE puzzle_id = ?').get(id) as { puzzle: string } | undefined;
  return daily ? JSON.parse(daily.puzzle) as TacticsPuzzle : undefined;
}

/** Has this profile seen the puzzle — on the Puzzles tab or in a Rush or Streak? */
export function seenBy(userId: number): (id: string) => boolean {
  const stmt = db.prepare(`SELECT 1 FROM tactics_attempts WHERE user_id = @user AND puzzle_id = @id
    UNION ALL SELECT 1 FROM tactics_run_puzzles WHERE user_id = @user AND puzzle_id = @id LIMIT 1`);
  return (id) => stmt.get({ user: userId, id }) !== undefined;
}

export interface PickOptions {
  themes: string[] | null;
  opening: string | null;
  target: number;
  skip: (id: string) => boolean;
  rng: () => number;
  /** Prefer lines of at most this many moves. */
  maxMoves?: number;
  /** First look this far either side of `target`. */
  window?: number;
}

/** A puzzle near `target`: from the library when there is one, otherwise
 *  from the bundled set — a random one of those within the smallest window
 *  that has any. Null when none is left. */
export function pickPuzzle(o: PickOptions): TacticsPuzzle | null {
  const window = o.window ?? 75;
  const fromLibrary = pickFromLibrary({ ...o, window });
  if (fromLibrary !== undefined) return fromLibrary;
  // The bundled set has no opening tags.
  if (o.opening) return null;
  const tags = o.themes;
  const pool = allPuzzles().filter((p) => !tags || p.themes.some((t) => tags.includes(t)));
  // `skip` is a query per puzzle: ask it only of the ones near enough.
  const seen = new Set<string>();
  for (let w = window; ; w *= 2) {
    const near = pool.filter((p) => Math.abs(p.rating - o.target) <= w && !seen.has(p.id));
    for (const p of near) if (o.skip(p.id)) seen.add(p.id);
    const fresh = near.filter((p) => !seen.has(p.id));
    if (fresh.length === 0) {
      // The window already holds the whole set: nothing left.
      if (pool.every((p) => Math.abs(p.rating - o.target) <= w)) return null;
      continue;
    }
    const short = o.maxMoves ? fresh.filter((p) => p.moves.length <= o.maxMoves!) : [];
    const from = short.length > 0 ? short : fresh;
    return from[Math.floor(o.rng() * from.length)]!;
  }
}

interface RatingRow { rating: number; rd: number; best: number; updated_at: string }

/** Your puzzle rating, with the rating deviation grown for the days you
 *  didn't solve puzzles (like the game ratings). */
export function ratingOf(userId: number, now = Date.now()): { rating: number; rd: number; best: number } {
  const row = db.prepare('SELECT rating, rd, best, updated_at FROM tactics_ratings WHERE user_id = ?').get(userId) as RatingRow | undefined;
  if (!row) return { rating: GLICKO_DEFAULTS.rating, rd: GLICKO_DEFAULTS.rd, best: GLICKO_DEFAULTS.rating };
  const days = (now - Date.parse(`${row.updated_at.replace(' ', 'T')}Z`)) / 86_400_000;
  return { rating: row.rating, rd: inflateRd(row.rd, Math.floor(days)), best: row.best };
}

/** The Lichess themes a filter stands for: `tag` itself, or a THEME_FILTERS
 *  group; null for all puzzles. */
export function themesOf(filter: PuzzleFilter): string[] | null {
  if (filter.tag) return [filter.tag];
  return filter.theme ? THEME_FILTERS[filter.theme] ?? null : null;
}

/** The next puzzle for you: one you haven't seen, as close to your rating
 *  (moved by the difficulty) as possible, optionally of one theme or opening.
 *  Null once you've seen every one. */
export function nextPuzzle(userId: number, filter: PuzzleFilter = {}, rng = Math.random): TacticsPuzzle | null {
  const { rating } = ratingOf(userId);
  return pickPuzzle({
    themes: themesOf(filter),
    opening: filter.opening ?? null,
    target: rating + DIFFICULTY_OFFSET[filter.difficulty ?? 'normal'],
    skip: seenBy(userId),
    rng,
  });
}

// ---- The puzzle of the day ----
//
// One puzzle a day on the Home card, the same for everyone on this server, and
// a streak: the days in a row you did it. Deliberately plain — a counter, no
// badges.
//
// The first request of a day picks it (a "random" choice seeded by the date,
// of medium difficulty, never an earlier day's) and stores it whole, so it
// cannot move during the day — not even when the library is refreshed.

/** The rating the puzzle of the day is picked around. */
const DAILY_RATING = 1500;

/** A small deterministic generator (mulberry32) seeded from a string. */
function seeded(seed: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The calendar day before `day` (YYYY-MM-DD). */
export function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** The puzzle of the day for `day` (the browser's calendar day). Null only
 *  when there is no puzzle left that wasn't one before. */
export function dailyPuzzle(day: string): TacticsPuzzle | null {
  const get = db.prepare('SELECT puzzle FROM daily_puzzles WHERE day = ?');
  let row = get.get(day) as { puzzle: string } | undefined;
  if (!row) {
    const used = db.prepare('SELECT 1 FROM daily_puzzles WHERE puzzle_id = ?');
    const p = pickPuzzle({ themes: null, opening: null, target: DAILY_RATING, window: 150, skip: (id) => used.get(id) !== undefined, rng: seeded(day) });
    if (!p) return null;
    db.prepare('INSERT OR IGNORE INTO daily_puzzles (day, puzzle_id, puzzle) VALUES (?, ?, ?)').run(day, p.id, JSON.stringify(p));
    row = get.get(day) as { puzzle: string };
  }
  return JSON.parse(row.puzzle) as TacticsPuzzle;
}

/** How you did today's puzzle, or null while it's still to do. */
export function dailyDone(userId: number, day: string): { solved: boolean } | null {
  const row = db.prepare('SELECT solved FROM tactics_attempts WHERE user_id = ? AND daily_on = ?').get(userId, day) as { solved: number } | undefined;
  return row ? { solved: row.solved === 1 } : null;
}

/** Days in a row you did the puzzle of the day, up to `day` — or up to
 *  yesterday while today's is still open, so the morning doesn't read 0. */
export function dailyStreak(userId: number, day: string): number {
  const days = new Set((db.prepare('SELECT daily_on FROM tactics_attempts WHERE user_id = ? AND daily_on IS NOT NULL').all(userId) as { daily_on: string }[])
    .map((r) => r.daily_on));
  let d = days.has(day) ? day : dayBefore(day);
  let streak = 0;
  while (days.has(d)) { streak++; d = dayBefore(d); }
  return streak;
}

export interface AttemptResult {
  /** False when you had tried this puzzle before — nothing changed. */
  rated: boolean;
  rating_before: number;
  rating_after: number;
}

/** Record your first try at a puzzle and update your rating. Null for a
 *  puzzle that doesn't exist. With `daily` (a calendar day) the try is also
 *  that day's puzzle of the day — if it really is that day's puzzle. With
 *  `hinted`, a solve took one hint: it counts as solved for a small gain. */
export function recordAttempt(userId: number, puzzleId: string, solved: boolean, daily: string | null = null, hinted = false): AttemptResult | null {
  const puzzle = puzzleById(puzzleId);
  if (!puzzle) return null;
  const dailyOn = daily && dailyPuzzle(daily)?.id === puzzleId ? daily : null;
  const before = ratingOf(userId);
  const known = db.prepare('SELECT 1 FROM tactics_attempts WHERE user_id = ? AND puzzle_id = ?').get(userId, puzzleId);
  if (known) {
    // Tried it earlier today on the Puzzles tab: it still counts for the day.
    if (dailyOn) db.prepare('UPDATE tactics_attempts SET daily_on = ? WHERE user_id = ? AND puzzle_id = ? AND daily_on IS NULL').run(dailyOn, userId, puzzleId);
    return { rated: false, rating_before: before.rating, rating_after: before.rating };
  }

  const next = updateGlicko({
    playerR: before.rating, playerRd: before.rd,
    opponentR: puzzle.rating, opponentRd: PUZZLE_RD,
    score: solved ? 1 : 0,
  });
  const newR = solved && hinted ? before.rating + (next.newR - before.rating) * HINT_SHARE : next.newR;
  db.transaction(() => {
    db.prepare('INSERT INTO tactics_attempts (user_id, puzzle_id, solved, rating_before, rating_after, daily_on) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, puzzleId, solved ? 1 : 0, before.rating, newR, dailyOn);
    db.prepare(`
      INSERT INTO tactics_ratings (user_id, rating, rd, best, updated_at) VALUES (@user, @rating, @rd, @best, datetime('now'))
      ON CONFLICT(user_id) DO UPDATE SET rating = @rating, rd = @rd, best = @best, updated_at = datetime('now')
    `).run({ user: userId, rating: newR, rd: next.newRd, best: Math.max(before.best, newR) });
  })();
  return { rated: true, rating_before: before.rating, rating_after: newR };
}

export interface TacticsStats {
  rating: number;
  provisional: boolean;
  best: number;
  played: number;
  solved: number;
  /** Your last tries, newest first: rating after each, for the little chart. */
  recent: { solved: boolean; rating: number }[];
  total: number;
}

export function statsOf(userId: number): TacticsStats {
  const r = ratingOf(userId);
  const counts = db.prepare('SELECT COUNT(*) AS played, COALESCE(SUM(solved), 0) AS solved FROM tactics_attempts WHERE user_id = ?')
    .get(userId) as { played: number; solved: number };
  const recent = db.prepare('SELECT solved, rating_after FROM tactics_attempts WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30')
    .all(userId) as { solved: number; rating_after: number }[];
  return {
    rating: Math.round(r.rating),
    provisional: r.rd > PROVISIONAL_RD_THRESHOLD,
    best: Math.round(r.best),
    played: counts.played,
    solved: counts.solved,
    recent: recent.map((x) => ({ solved: x.solved === 1, rating: Math.round(x.rating_after) })),
    total: libraryInfo()?.pool ?? allPuzzles().length,
  };
}
