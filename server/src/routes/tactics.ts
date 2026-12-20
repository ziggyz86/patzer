// Tactic puzzles (Train → Puzzles) — see chess/tactics.ts.
//
//   GET  /api/tactics/next?theme=fork   the next puzzle for you (or null); also
//        &tag=<Lichess theme> &opening=<Lichess opening tag> &difficulty=easier|normal|harder
//   POST /api/tactics/attempt           { id, solved, hint? } — your first try rates
//   GET  /api/tactics/stats             your puzzle rating and counts
//   GET  /api/tactics/daily?today=      the puzzle of the day, done or not, your streak
//   GET  /api/tactics/library           full library or bundled set, its themes and openings
//   POST /api/tactics/runs              { mode } — start a Rush or Streak (chess/puzzleRuns.ts)
//   POST /api/tactics/runs/:id/answer   { puzzle_id, solved } — the next puzzle, or the end
//   POST /api/tactics/runs/:id/finish   the clock ran out, or you gave up
//   GET  /api/tactics/leaderboard       rating, best Rush and best Streak on this server
//   POST /api/tactics/refute            { fen, uci, quick? } — why a wrong move fails
//        (coach/puzzleMiss.ts): the opponent's best reply and what it costs you
//
// The page checks your moves itself (it has the solution, like the Learn
// section); the server only keeps what has to outlive the page: which puzzles
// you tried, and your rating.

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { DIFFICULTY_OFFSET, THEME_FILTERS, allPuzzles, dailyDone, dailyPuzzle, dailyStreak, nextPuzzle, recordAttempt, statsOf, type Difficulty } from '../chess/tactics.js';
import { hasLibrary, libraryInfo, libraryTags } from '../chess/puzzleLibrary.js';
import { RUN_MODES, answerRun, bestScore, finishRun, leaderboards, startRun } from '../chess/puzzleRuns.js';
import { dayOf } from '../chess/openingTrainer.js';
import { explainPuzzleMiss } from '../coach/puzzleMiss.js';

const router = new Hono();
router.use('*', requireAuth);

// Lichess theme and opening tags are plain words with underscores.
const TAG_RE = /^[A-Za-z0-9_]{1,80}$/;

router.get('/next', (c) => {
  const me = c.get('user');
  const theme = c.req.query('theme') || null;
  const tag = c.req.query('tag') || null;
  const opening = c.req.query('opening') || null;
  const difficulty = (c.req.query('difficulty') || 'normal') as Difficulty;
  if (theme && !(theme in THEME_FILTERS)) return c.json({ error: 'invalid_theme' }, 400);
  if ((tag && !TAG_RE.test(tag)) || (opening && !TAG_RE.test(opening))) return c.json({ error: 'invalid_tag' }, 400);
  if (!(difficulty in DIFFICULTY_OFFSET)) return c.json({ error: 'invalid_difficulty' }, 400);
  return c.json({ puzzle: nextPuzzle(me.id, { theme, tag, opening, difficulty }), themes: Object.keys(THEME_FILTERS) });
});

// What the filters can offer: every theme and opening of the full library,
// or the bundled set's themes (it has no openings).
router.get('/library', (c) => {
  if (hasLibrary()) {
    const info = libraryInfo()!;
    return c.json({ full: true, puzzles: info.pool, themes: libraryTags('theme'), openings: libraryTags('opening') });
  }
  const counts = new Map<string, number>();
  for (const p of allPuzzles()) for (const t of p.themes) counts.set(t, (counts.get(t) ?? 0) + 1);
  const themes = [...counts].map(([name, puzzles]) => ({ name, puzzles })).sort((a, b) => b.puzzles - a.puzzles);
  return c.json({ full: false, puzzles: allPuzzles().length, themes, openings: [] });
});

const attemptSchema = z.object({
  id: z.string().min(1).max(10),
  solved: z.boolean(),
  /** Solved with one hint: a small gain instead of a full one. */
  hint: z.boolean().optional(),
  /** The browser's calendar day, when this is the puzzle of the day. */
  daily: z.string().max(10).optional(),
});

router.post('/attempt', async (c) => {
  const me = c.get('user');
  const parsed = attemptSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const day = parsed.data.daily !== undefined ? dayOf(parsed.data.daily) : null;
  const result = recordAttempt(me.id, parsed.data.id, parsed.data.solved, day, parsed.data.hint ?? false);
  if (!result) return c.json({ error: 'not_found' }, 404);
  return c.json({
    rated: result.rated,
    rating_before: Math.round(result.rating_before),
    rating_after: Math.round(result.rating_after),
    ...(day ? { streak: dailyStreak(me.id, day) } : {}),
  });
});

router.get('/daily', (c) => {
  const me = c.get('user');
  const day = dayOf(c.req.query('today') ?? null);
  return c.json({ day, puzzle: dailyPuzzle(day), done: dailyDone(me.id, day), streak: dailyStreak(me.id, day) });
});

router.get('/stats', (c) => {
  const me = c.get('user');
  // `run_best`: your best Rush and Streak scores.
  return c.json({ ...statsOf(me.id), run_best: Object.fromEntries(RUN_MODES.map((m) => [m, bestScore(me.id, m)])) });
});

const runSchema = z.object({ mode: z.enum(RUN_MODES) });

router.post('/runs', async (c) => {
  const me = c.get('user');
  const parsed = runSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  return c.json(startRun(me.id, parsed.data.mode));
});

const answerSchema = z.object({ puzzle_id: z.string().min(1).max(10), solved: z.boolean() });

router.post('/runs/:id/answer', async (c) => {
  const me = c.get('user');
  const parsed = answerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const step = answerRun(me.id, Number(c.req.param('id')), parsed.data.puzzle_id, parsed.data.solved);
  if (step === 'not_found') return c.json({ error: step }, 404);
  if (typeof step === 'string') return c.json({ error: step }, 409);
  return c.json(step);
});

router.post('/runs/:id/finish', (c) => {
  const me = c.get('user');
  const run = finishRun(me.id, Number(c.req.param('id')));
  if (!run) return c.json({ error: 'not_found' }, 404);
  return c.json({ run });
});

router.get('/leaderboard', (c) => {
  const me = c.get('user');
  return c.json(leaderboards(me.id));
});

const refuteSchema = z.object({
  fen: z.string().min(10).max(120),
  uci: z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/),
  quick: z.boolean().optional(),
});

router.post('/refute', async (c) => {
  const parsed = refuteSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const miss = await explainPuzzleMiss(parsed.data.fen, parsed.data.uci, { quick: parsed.data.quick });
  if (!miss) return c.json({ error: 'invalid_move' }, 400);
  return c.json(miss);
});

export default router;
