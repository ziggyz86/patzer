import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';

// Train → Puzzles: why a wrong move fails (coach/puzzleMiss.ts). The trainer
// plays the opponent's reply on the board and says what it costs, so every
// fact here has to be certain: the engine's reply, a mate, the material count
// at a settled point of the line.

const dir = mkdtempSync(join(tmpdir(), 'patzer-puzzle-miss-'));
process.env.DB_PATH = join(dir, 'miss.db');

const at = (moves: string[]) => { const c = new Chess(); for (const m of moves) c.move(m); return c.fen(); };
// 1.e4 e5 2.Qh5 Nc6 — White to move; Qxe5+?? loses the queen to Nxe5.
const QH5 = at(['e4', 'e5', 'Qh5', 'Nc6']);
const AFTER_QXE5 = at(['e4', 'e5', 'Qh5', 'Nc6', 'Qxe5+']);
// The Scholar's mate trap — Black to move; Nf6?? allows Qxf7#.
const SCHOLAR = at(['e4', 'e5', 'Qh5', 'Nc6', 'Bc4']);

type Miss = typeof import('../src/coach/puzzleMiss.js');
type Coaching = typeof import('../src/coach/coaching.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
let miss: Miss;
let coaching: Coaching;
let tactics: Router;
let cookie: string;

// Scores for the side to move, as Stockfish reports them.
const ENGINE: Record<string, { cp: number | null; mate: number | null; pv: string[] }[]> = {
  [AFTER_QXE5]: [{ cp: 820, mate: null, pv: ['c6e5', 'f1c4', 'g8f6'] }],
  [QH5]: [{ cp: 40, mate: null, pv: ['f1c4'] }],
};
let engineCalls: string[] = [];

beforeAll(async () => {
  const dbm = await import('../src/db.js');
  coaching = await import('../src/coach/coaching.js');
  coaching.setCoachEngine(async (fen) => {
    engineCalls.push(fen);
    return ENGINE[fen] ?? null;
  });
  miss = await import('../src/coach/puzzleMiss.js');
  tactics = (await import('../src/routes/tactics.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  dbm.db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'me', 'x', 'user')`).run();
  dbm.db.prepare(`INSERT INTO profiles (user_id, display_name, language, audience) VALUES (1, 'Me', 'en', 'beginner')`).run();
  cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
});

afterAll(async () => {
  try { (await import('../src/db.js')).db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { engineCalls = []; });

describe('materialOverLine — the count at the end of the refutation', () => {
  it('counts the queen lost for a pawn', () => {
    // The quiet Bc4 after it changes nothing and is left out of the line.
    expect(miss.materialOverLine(QH5, 'h5e5', ['c6e5', 'f1c4'])).toEqual({ line: ['c6e5'], lost: ['q'], won: ['p'] });
  });

  it('cancels an even trade', () => {
    const fen = at(['e4', 'd5']);
    expect(miss.materialOverLine(fen, 'e4d5', ['d8d5', 'b1c3'])).toMatchObject({ lost: [], won: [] });
  });

  it('stops before a capture, never mid-exchange', () => {
    // exd5 Qxd5 Nc3 Qxa2: the line ends with the rook ready to take back on
    // a2, so the count is taken before Qxa2 — after Qxd5, an even trade.
    const fen = at(['e4', 'd5']);
    expect(miss.materialOverLine(fen, 'e4d5', ['d8d5', 'b1c3', 'd5a2'])).toEqual({ line: ['d8d5'], lost: [], won: [] });
    // Qxd5 can't be taken back: settled where the line ends.
    expect(miss.materialOverLine(fen, 'e4d5', ['d8d5'])).toEqual({ line: ['d8d5'], lost: [], won: [] });
    // Bxf7+ Kxf7, and the king can't be taken: a bishop for a pawn.
    expect(miss.materialOverLine(at(['e4', 'e5', 'Bc4', 'Nc6']), 'c4f7', ['e8f7'])).toEqual({ line: ['e8f7'], lost: ['b'], won: ['p'] });
  });

  it('rejects an illegal move', () => {
    expect(miss.materialOverLine(QH5, 'h5h8', [])).toBeNull();
  });
});

describe('missFacts', () => {
  it('without an engine, still finds the mating reply on the board', () => {
    const f = miss.missFacts(SCHOLAR, 'g8f6', null, null)!;
    expect(f.san).toBe('Nf6');
    expect(f.reply).toEqual({ uci: 'h5f7', san: 'Qxf7#' });
    expect(f).toMatchObject({ mate: true, mate_in: 1, material: null, eval_after: null, line: ['h5f7'] });
  });

  it('reports a forced mate in N from the engine and no material next to it', () => {
    const f = miss.missFacts(QH5, 'h5e5', { cp: null, mate: 3, pv: ['c6e5'] }, null)!;
    // The engine line is too short to show the mate: just the reply.
    expect(f.line).toEqual(['c6e5']);
    // A long enough one is played to the end (2 × 3 - 1 plies here).
    const g = miss.missFacts(QH5, 'h5e5', { cp: null, mate: 2, pv: ['c6e5', 'f1c4', 'e5c4', 'b1c3'] }, null)!;
    expect(g.line).toEqual(['c6e5', 'f1c4', 'e5c4']);
    expect(f.mate).toBe(false);
    expect(f.mate_in).toBe(3);
    expect(f.material).toBeNull();
    expect(f.eval_after).toBe('losing');
  });

  it('notes a stalemate', () => {
    // White Kb6 Qc1, Black Ka8: Qc7 is stalemate.
    const f = miss.missFacts('k7/8/1K6/8/8/8/8/2Q5 w - - 0 1', 'c1c7', null, null)!;
    expect(f.end).toBe('stalemate');
    expect(f.reply).toBeNull();
  });
});

describe('explainPuzzleMiss — engine, cache', () => {
  it('plays the reply, counts the loss and the eval swing, and caches it', async () => {
    const f = (await miss.explainPuzzleMiss(QH5, 'h5e5'))!;
    expect(f.san).toBe('Qxe5+');
    expect(f.reply).toEqual({ uci: 'c6e5', san: 'Nxe5' });
    expect(f.material).toEqual({ lost: ['q'], won: ['p'] });
    expect(f.eval_before).toBe('equal');
    expect(f.eval_after).toBe('losing');
    expect(f.cp_after).toBe(-820);
    expect(engineCalls).toEqual([AFTER_QXE5, QH5]);

    engineCalls = [];
    expect(await miss.explainPuzzleMiss(QH5, 'h5e5')).toEqual(f);
    // A quick (Rush) request is served from the full answer too.
    expect(await miss.explainPuzzleMiss(QH5, 'h5e5', { quick: true })).toEqual(f);
    expect(engineCalls).toEqual([]);
  });

  it('quick: searches only the reply', async () => {
    const f = (await miss.explainPuzzleMiss(QH5, 'h5d1', { quick: true }))!;
    expect(engineCalls.length).toBe(1);
    expect(f.eval_before).toBeNull();
  });

  it('null for an illegal move', async () => {
    expect(await miss.explainPuzzleMiss(QH5, 'h5h8')).toBeNull();
  });
});

describe('POST /refute', () => {
  async function refute(body: unknown) {
    const res = await tactics.request('/refute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as Record<string, unknown> };
  }

  it('answers with the facts', async () => {
    const r = await refute({ fen: SCHOLAR, uci: 'g8f6' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ san: 'Nf6', reply: { san: 'Qxf7#' }, mate: true });
  });

  it('turns away bad input', async () => {
    expect((await refute({ fen: QH5, uci: 'xx' })).status).toBe(400);
    expect((await refute({ fen: QH5, uci: 'h5h8' })).status).toBe(400);
  });
});
