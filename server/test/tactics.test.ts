import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

// The module under test opens the real database on import, so point it at a
// throwaway file first.
const dir = mkdtempSync(join(tmpdir(), 'patzer-tactics-'));
process.env.DB_PATH = join(dir, 'tactics.db');

type TacticsModule = typeof import('../src/chess/tactics.js');
let tactics: TacticsModule;
let db: typeof import('../src/db.js')['db'];

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  tactics = await import('../src/chess/tactics.js');
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user'), (2, 'other', 'x', 'user')`).run();
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('the puzzle set', () => {
  it('has thousands of legal puzzles over the whole rating range, each id once', () => {
    const all = tactics.allPuzzles();
    expect(all.length).toBeGreaterThan(3000);
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    expect(all[0]!.rating).toBeLessThan(500);
    expect(all.at(-1)!.rating).toBeGreaterThan(2400);
    for (const p of all) {
      const chess = new Chess(p.fen);
      for (const uci of p.moves) {
        // Throws on an illegal move.
        chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined });
      }
      // The opponent moves first, the line ends with yours.
      expect(p.moves.length % 2, p.id).toBe(0);
    }
  }, 30_000); // replays ~20,000 moves — slow on a busy machine

  it('ships as one JSON file under 1 MB and leaves out the Learn puzzles', () => {
    const file = fileURLToPath(new URL('../src/chess/tacticsSet.json', import.meta.url));
    expect(statSync(file).size).toBeLessThan(1024 * 1024);
    // scripts/build-tactics-set.mjs skips the puzzles the lessons use — after
    // new lessons, run it again.
    const lessons = fileURLToPath(new URL('../../web/src/learn/content', import.meta.url));
    const inLessons = new Set<string>();
    for (const f of readdirSync(lessons).filter((n) => n.endsWith('.json'))) {
      for (const m of readFileSync(join(lessons, f), 'utf8').matchAll(/"src":\s*"([^"]+)"/g)) inLessons.add(m[1]!);
    }
    expect(inLessons.size).toBeGreaterThan(0);
    expect(tactics.allPuzzles().filter((p) => inLessons.has(p.id)).map((p) => p.id)).toEqual([]);
  });

  it('has puzzles for every theme filter', () => {
    for (const [theme, tags] of Object.entries(tactics.THEME_FILTERS)) {
      const n = tactics.allPuzzles().filter((p) => p.themes.some((t) => tags.includes(t))).length;
      expect(n, theme).toBeGreaterThan(100);
    }
  });
});

describe('picking and rating', () => {
  it('starts you at 1200 and picks a puzzle close to it', () => {
    expect(tactics.statsOf(1)).toMatchObject({ rating: 1200, provisional: true, played: 0, solved: 0 });
    const p = tactics.nextPuzzle(1, {}, () => 0)!;
    expect(Math.abs(p.rating - 1200)).toBeLessThanOrEqual(75);
  });

  it('only picks puzzles of the chosen theme', () => {
    const p = tactics.nextPuzzle(1, { theme: 'fork' }, () => 0.5)!;
    expect(p.themes).toContain('fork');
  });

  it('rates the first try only, up for a solve and down for a miss', () => {
    const [a, b] = tactics.allPuzzles().filter((p) => p.rating > 1150 && p.rating < 1250);
    const won = tactics.recordAttempt(1, a!.id, true)!;
    expect(won.rated).toBe(true);
    expect(won.rating_after).toBeGreaterThan(won.rating_before);
    // A second go at the same puzzle changes nothing.
    const again = tactics.recordAttempt(1, a!.id, false)!;
    expect(again).toEqual({ rated: false, rating_before: won.rating_after, rating_after: won.rating_after });
    const lost = tactics.recordAttempt(1, b!.id, false)!;
    expect(lost.rating_after).toBeLessThan(lost.rating_before);
    expect(tactics.statsOf(1)).toMatchObject({ played: 2, solved: 1, best: Math.round(won.rating_after) });
    expect(tactics.statsOf(1).recent.map((r) => r.solved)).toEqual([false, true]);
    // Other profiles are untouched.
    expect(tactics.statsOf(2)).toMatchObject({ rating: 1200, played: 0 });
  });

  it('gives a solve with one hint a quarter of the gain', () => {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (5, 'hinted', 'x', 'user'), (6, 'clean', 'x', 'user')`).run();
    const [a, b] = tactics.allPuzzles().filter((p) => p.rating > 1150 && p.rating < 1250 && !db.prepare('SELECT 1 FROM tactics_attempts WHERE puzzle_id = ?').get(p.id));
    const hinted = tactics.recordAttempt(5, a!.id, true, null, true)!;
    const gain = hinted.rating_after - hinted.rating_before;
    expect(gain).toBeGreaterThan(0);
    const clean = tactics.recordAttempt(6, a!.id, true)!;
    expect(gain).toBeCloseTo((clean.rating_after - clean.rating_before) * tactics.HINT_SHARE, 6);
    expect(tactics.statsOf(5)).toMatchObject({ played: 1, solved: 1 });
    // A hint with a miss is just a miss.
    const lost = tactics.recordAttempt(5, b!.id, false, null, true)!;
    expect(lost.rating_after).toBeLessThan(lost.rating_before);
  });

  it('never gives you a puzzle you already tried', () => {
    const tried = new Set((db.prepare('SELECT puzzle_id FROM tactics_attempts WHERE user_id = 1').all() as { puzzle_id: string }[]).map((r) => r.puzzle_id));
    for (let i = 0; i < 20; i++) expect(tried.has(tactics.nextPuzzle(1, {}, () => i / 20)!.id)).toBe(false);
  });

  it('moves the pick with the difficulty, and filters by any Lichess theme', () => {
    const easier = tactics.nextPuzzle(2, { difficulty: 'easier' }, () => 0)!;
    const harder = tactics.nextPuzzle(2, { difficulty: 'harder' }, () => 0)!;
    expect(Math.abs(easier.rating - 900)).toBeLessThanOrEqual(75);
    expect(Math.abs(harder.rating - 1500)).toBeLessThanOrEqual(75);
    expect(tactics.nextPuzzle(2, { tag: 'skewer' }, () => 0.5)!.themes).toContain('skewer');
    // The bundled set has no openings.
    expect(tactics.nextPuzzle(2, { opening: 'Sicilian_Defense' })).toBeNull();
  });

  it('refuses a puzzle that does not exist', () => {
    expect(tactics.recordAttempt(1, 'nope!', true)).toBeNull();
  });
});

describe('the puzzle of the day', () => {
  // Users 3 and 4 start fresh; "today" is a fixed calendar day.
  const today = '2026-10-07';
  beforeAll(() => {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (3, 'daily', 'x', 'user'), (4, 'daily2', 'x', 'user')`).run();
  });

  it('is the same puzzle for everyone, all day', () => {
    const first = tactics.dailyPuzzle(today)!;
    expect(first).not.toBeNull();
    expect(Math.abs(first.rating - 1500)).toBeLessThanOrEqual(150);
    // Solving others moves your rating, not the puzzle of the day.
    for (let i = 0; i < 3; i++) tactics.recordAttempt(3, tactics.nextPuzzle(3)!.id, true);
    expect(tactics.dailyPuzzle(today)!.id).toBe(first.id);
    expect(tactics.dailyDone(3, today)).toBeNull();
    // Kept whole, so it is still there when the puzzles it came from change.
    const kept = db.prepare('SELECT puzzle FROM daily_puzzles WHERE day = ?').get(today) as { puzzle: string };
    expect(JSON.parse(kept.puzzle)).toEqual(first);
  });

  it('is a different puzzle on another day, never an earlier day\'s', () => {
    const days = ['2026-10-08', '2026-10-09', '2026-10-10'].map((d) => tactics.dailyPuzzle(d)!.id);
    expect(new Set([...days, tactics.dailyPuzzle(today)!.id]).size).toBe(4);
  });

  it('counts only when it really is the day\'s puzzle', () => {
    const other = tactics.nextPuzzle(4)!;
    const daily = tactics.dailyPuzzle(today)!;
    if (other.id !== daily.id) {
      tactics.recordAttempt(4, other.id, true, today);
      expect(tactics.dailyDone(4, today)).toBeNull();
    }
    tactics.recordAttempt(4, daily.id, false, today);
    expect(tactics.dailyDone(4, today)).toEqual({ solved: false });
    expect(tactics.dailyStreak(4, today)).toBe(1);
  });

  it('still counts a puzzle you already tried earlier today', () => {
    const daily = tactics.dailyPuzzle(today)!;
    tactics.recordAttempt(3, daily.id, true);           // on the Puzzles tab first
    expect(tactics.dailyDone(3, today)).toBeNull();
    const r = tactics.recordAttempt(3, daily.id, false, today)!;
    expect(r.rated).toBe(false);                         // rated once, as always
    expect(tactics.dailyDone(3, today)).toEqual({ solved: true });
  });

  it('counts days in a row, and keeps yesterday\'s streak while today is open', () => {
    const add = (id: string, day: string) => db.prepare(
      `INSERT INTO tactics_attempts (user_id, puzzle_id, solved, rating_before, rating_after, created_at, daily_on) VALUES (4, ?, 1, 1200, 1200, ?, ?)`,
    ).run(id, `${day} 08:00:00`, day);
    add('x1', '2026-10-04'); // a gap on the 5th breaks the run
    add('x2', '2026-10-06');
    expect(tactics.dailyStreak(4, today)).toBe(2);       // the 6th + today
    expect(tactics.dailyStreak(4, '2026-10-08')).toBe(2); // tomorrow, not done yet
    expect(tactics.dailyStreak(4, '2026-10-09')).toBe(0); // missed a day
  });

  it('finds the previous day across months and years', () => {
    expect(tactics.dayBefore('2026-10-01')).toBe('2026-09-30');
    expect(tactics.dayBefore('2027-01-01')).toBe('2026-12-31');
  });
});
