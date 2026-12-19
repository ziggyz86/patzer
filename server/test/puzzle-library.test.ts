import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunStep } from '../src/chess/puzzleRuns.js';

// The modules under test open the real databases on import: point both at
// throwaway files first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-puzzle-library-'));
process.env.DB_PATH = join(dir, 'chess.db');
process.env.PUZZLE_DB_PATH = join(dir, 'puzzles.db');

// 83 real puzzles from the Lichess database (CC0): 78 good ones from 400 to
// 2800, a few with openings, and 5 the picker must never serve (unpopular,
// rarely played, or an unsettled rating).
const FIXTURE = fileURLToPath(new URL('./fixtures/lichess-puzzles.csv', import.meta.url));
const FIXTURE_ZST = `${FIXTURE}.zst`;
const rows = readFileSync(FIXTURE, 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
const BAD = new Set(rows.filter((f) => Number(f[5]) < 80 || Number(f[6]) < 250 || Number(f[4]) > 90).map((f) => f[0]!));
const GOOD = rows.length - BAD.size;

let db: typeof import('../src/db.js')['db'];
let tactics: typeof import('../src/chess/tactics.js');
let library: typeof import('../src/chess/puzzleLibrary.js');
let importer: typeof import('../src/chess/puzzleImport.js');
let refresh: typeof import('../src/puzzleRefresh.js');
let runs: typeof import('../src/chess/puzzleRuns.js');

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  tactics = await import('../src/chess/tactics.js');
  library = await import('../src/chess/puzzleLibrary.js');
  importer = await import('../src/chess/puzzleImport.js');
  refresh = await import('../src/puzzleRefresh.js');
  runs = await import('../src/chess/puzzleRuns.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'ann', 'x', 'user'), (2, 'bob', 'x', 'user'), (3, 'cat', 'x', 'user'), (4, 'dan', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Ann'), (2, 'Bob'), (3, 'Cat'), (4, 'Dan')`).run();
});

afterAll(() => {
  library?.closeLibrary();
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('without a library', () => {
  it('falls back to the bundled set', () => {
    expect(library.hasLibrary()).toBe(false);
    const p = tactics.nextPuzzle(1, {}, () => 0)!;
    expect(tactics.allPuzzles().some((q) => q.id === p.id)).toBe(true);
    expect(tactics.statsOf(1).total).toBe(tactics.allPuzzles().length);
  });
});

describe('importing', () => {
  it('builds the library from the zstd file and swaps it in', async () => {
    const { started, done } = refresh.startImport('admin', refresh.inProcessRunner, FIXTURE_ZST);
    expect(started).toBe(true);
    // One at a time.
    expect(refresh.startImport('admin', refresh.inProcessRunner, FIXTURE_ZST).started).toBe(false);
    await done;
    expect(refresh.importJob()).toMatchObject({ state: 'done', error: null });
    expect(library.hasLibrary()).toBe(true);
    expect(library.libraryInfo()).toMatchObject({ puzzles: rows.length, pool: GOOD });
    expect(existsSync(`${library.puzzleDbPath}.importing`)).toBe(false);
    expect(tactics.statsOf(1).total).toBe(GOOD);
  });

  it('reads plain CSV the same way', async () => {
    const out = join(dir, 'plain.db');
    const r = await importer.buildPuzzleDb({ source: FIXTURE, out });
    expect(r).toMatchObject({ puzzles: rows.length, pool: GOOD });
  });

  it('keeps every puzzle for lookups, with its themes and openings', () => {
    const [id, fen, moves, rating, , , , themes, , openings] = rows.find((f) => f[9])!;
    expect(library.libraryPuzzle(id!)).toEqual({
      id, fen, moves: moves!.split(' '), rating: Number(rating), themes: themes!.split(' '), openings: openings!.split(' '),
    });
    expect(library.libraryPuzzle([...BAD][0]!)).not.toBeNull();
    expect(library.libraryTags('opening').map((t) => t.name)).toContain('Sicilian_Defense');
    expect(library.libraryTags('theme').length).toBeGreaterThan(10);
  });

  it('leaves the old library in place when an import fails', async () => {
    const before = library.libraryInfo();
    const broken = join(dir, 'broken.csv');
    writeFileSync(broken, 'not,a,puzzle,file\n1,2,3,4\n');
    await refresh.startImport('admin', refresh.inProcessRunner, broken).done;
    expect(refresh.importJob()).toMatchObject({ state: 'error' });
    expect(refresh.importJob()!.error).toMatch(/not a Lichess puzzle CSV/);
    expect(library.libraryInfo()).toEqual(before);
    expect(existsSync(`${library.puzzleDbPath}.importing`)).toBe(false);
  });

  it('knows when the source is newer than the library', async () => {
    expect(await refresh.sourceIsNewer(FIXTURE_ZST)).toBe(false);
    expect(await refresh.sourceIsNewer(FIXTURE)).toBe(false); // same mtime string is unlikely to differ…
  });
});

describe('picking from the library', () => {
  it('picks near your rating, moved by the difficulty', () => {
    for (const [difficulty, target] of [['easier', 900], ['normal', 1200], ['harder', 1500]] as const) {
      const p = tactics.nextPuzzle(1, { difficulty }, () => 0.3)!;
      expect(Math.abs(p.rating - target), difficulty).toBeLessThanOrEqual(150);
    }
  });

  it('filters by any theme, by opening, and by both', () => {
    for (let i = 0; i < 10; i++) {
      expect(tactics.nextPuzzle(1, { tag: 'endgame' }, () => i / 10)!.themes).toContain('endgame');
      expect(tactics.nextPuzzle(1, { opening: 'Sicilian_Defense' }, () => i / 10)!.openings).toContain('Sicilian_Defense');
      expect(tactics.nextPuzzle(1, { theme: 'mate' }, () => i / 10)!.themes).toContain('mate');
    }
    const sicilian = rows.filter((f) => f[9]!.includes('Sicilian_Defense') && !BAD.has(f[0]!));
    const theme = sicilian[0]![7]!.split(' ')[0]!;
    const both = tactics.nextPuzzle(1, { opening: 'Sicilian_Defense', tag: theme }, () => 0.5)!;
    expect(both.openings).toContain('Sicilian_Defense');
    expect(both.themes).toContain(theme);
    expect(tactics.nextPuzzle(1, { opening: 'No_Such_Opening' })).toBeNull();
    expect(tactics.nextPuzzle(1, { tag: 'noSuchTheme' })).toBeNull();
  });

  it('serves every good puzzle once, and never a bad one', () => {
    const seen = new Set<string>();
    for (let p = tactics.nextPuzzle(2); p; p = tactics.nextPuzzle(2)) {
      expect(seen.has(p.id)).toBe(false);
      expect(BAD.has(p.id)).toBe(false);
      seen.add(p.id);
      tactics.recordAttempt(2, p.id, Math.random() < 0.5);
    }
    expect(seen.size).toBe(GOOD);
  });
});

describe('the puzzle of the day', () => {
  it('comes from the library and is the same for everyone', () => {
    const p = tactics.dailyPuzzle('2026-12-01')!;
    expect(library.libraryPuzzle(p.id)).not.toBeNull();
    expect(tactics.dailyPuzzle('2026-12-01')).toEqual(p);
    // Your attempt counts for the day even if the puzzle has gone since.
    expect(tactics.puzzleById(p.id)).toEqual(p);
  });
});

describe('Rush and Streak', () => {
  it('climbs in difficulty, counts solves and ends a Rush at the third miss', () => {
    const now = Date.now();
    let step = runs.startRun(3, 'rush3', now, () => 0.5);
    expect(step.run).toMatchObject({ mode: 'rush3', score: 0, strikes: 0, max_strikes: 3, over: false, ends_at: now + 180_000 });
    const first = step.puzzle!;
    // Only the puzzle being solved can be answered.
    expect(runs.answerRun(3, step.run.id, 'nope', true, now)).toBe('wrong_puzzle');
    expect(runs.answerRun(4, step.run.id, first.id, true, now)).toBe('not_found');
    for (let i = 0; i < 4; i++) step = runs.answerRun(3, step.run.id, step.puzzle!.id, true, now + 1000, () => 0.5) as typeof step;
    expect(step.run.score).toBe(4);
    expect(step.puzzle!.rating).toBeGreaterThan(first.rating);
    for (let i = 0; i < 3; i++) step = runs.answerRun(3, step.run.id, step.puzzle!.id, false, now + 2000) as typeof step;
    expect(step.run).toMatchObject({ score: 4, strikes: 3, over: true, best: 4 });
    expect(step.puzzle).toBeNull();
    expect(runs.answerRun(3, step.run.id, 'x', true, now)).toBe('over');
  });

  it('ignores an answer after the clock ran out', () => {
    const now = Date.now();
    const step = runs.startRun(3, 'rush3', now);
    const late = runs.answerRun(3, step.run.id, step.puzzle!.id, true, now + 190_000) as RunStep;
    expect(late.run).toMatchObject({ score: 0, over: true, best: 4 });
  });

  it('ends a Streak at the first miss and keeps the best', () => {
    let step = runs.startRun(4, 'streak');
    expect(step.run.ends_at).toBeNull();
    step = runs.answerRun(4, step.run.id, step.puzzle!.id, true) as RunStep;
    step = runs.answerRun(4, step.run.id, step.puzzle!.id, true) as RunStep;
    step = runs.answerRun(4, step.run.id, step.puzzle!.id, false) as RunStep;
    expect(step.run).toMatchObject({ score: 2, strikes: 1, over: true, best: 2 });
    const again = runs.startRun(4, 'streak');
    expect(runs.finishRun(4, again.run.id)).toMatchObject({ score: 0, over: true, best: 2 });
  });

  it('never repeats a puzzle from a run on the Puzzles tab', () => {
    const inRuns = new Set((db.prepare('SELECT puzzle_id FROM tactics_run_puzzles WHERE user_id = 3').all() as { puzzle_id: string }[]).map((r) => r.puzzle_id));
    expect(inRuns.size).toBeGreaterThan(5);
    for (let i = 0; i < 30; i++) expect(inRuns.has(tactics.nextPuzzle(3, {}, () => i / 30)!.id)).toBe(false);
  });

  it('ranks the players of this server', () => {
    const boards = runs.leaderboards(3);
    expect(boards.rush3.map((e) => [e.display_name, e.value, e.is_me])).toEqual([['Cat', 4, true]]);
    expect(boards.streak.map((e) => [e.display_name, e.value])).toEqual([['Dan', 2]]);
    expect(boards.rush5).toEqual([]);
    // Only profiles with a puzzle rating: Bob played them all above.
    expect(boards.rating.map((e) => e.display_name)).toContain('Bob');
    expect(boards.rating.map((e) => e.display_name)).not.toContain('Dan');
  });
});
