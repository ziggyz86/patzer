import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'patzer-hub-'));
process.env.DB_PATH = join(dir, 'hub.db');
process.env.PUBLIC_BASE_URL = 'https://chess.example';

type DbModule = typeof import('../src/db.js');
type Router = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
type Feed = import('../src/hub/types.js').HubFeed;

let db: DbModule['db'];
let hub: Router;
const TOKEN = 'hub-secret';
const auth = { Authorization: `Bearer ${TOKEN}` };

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  hub = (await import('../src/routes/hub.js')).default;
  db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'dave', 'x', 'admin'), (2, 'mack', 'x', 'user'), (3, 'local', 'x', 'user')`).run();
  db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (1, 'Dave'), (2, 'Mackenzie'), (3, 'Password Only')`).run();
  db.prepare(`INSERT INTO oidc_identities (issuer, subject, user_id, last_login_at) VALUES ('https://idp', 'dave@example.com', 1, '2026-12-20T10:00:00.000Z'), ('https://idp', 'mack@example.com', 2, NULL)`).run();
  db.prepare(`INSERT INTO ratings (user_id, time_class, rating, games_played) VALUES (1, 'rapid', 1260.4, 3), (1, 'blitz', 1300, 0), (2, 'rapid', 1140, 3)`).run();
  db.prepare(`INSERT INTO tactics_ratings (user_id, rating, rd, best) VALUES (1, 1501.6, 80, 1550)`).run();

  const game = db.prepare(`INSERT INTO games (id, user_id, source, external_id, pgn, white, black, result, time_control, time_class, end_time, user_color, opponent_user_id)
    VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`);
  // One PvP game, one row per player; Dave (white) won.
  game.run(10, 1, 'pvp', 'p1', 'Dave', 'Mackenzie', 'win', '600+0', 'rapid', '2026-12-19T20:00:00.000Z', 'white', 2);
  game.run(11, 2, 'pvp', 'p1', 'Dave', 'Mackenzie', 'loss', '600+0', 'rapid', '2026-12-19T20:00:00.000Z', 'black', 1);
  // Still going: no events.
  game.run(12, 1, 'pvp', 'p2', 'Dave', 'Mackenzie', null, '1/86400', null, null, 'white', 2);
  game.run(13, 2, 'pvp', 'p2', 'Dave', 'Mackenzie', null, '1/86400', null, null, 'black', 1);
  // Mackenzie drew a bot; the password-only account's game stays out.
  game.run(14, 2, 'played', 'b1', 'Maia 1500', 'Mackenzie', 'draw', '300+3', 'blitz', '2026-12-20T09:00:00.000Z', 'black', null);
  game.run(15, 3, 'played', 'b2', 'Password Only', 'Maia 1100', 'win', '300+3', 'blitz', '2026-12-20T09:30:00.000Z', 'white', null);
  // An old game, before `since` in the windowed request.
  game.run(16, 1, 'played', 'b3', 'Dave', 'Stockfish (easy)', 'loss', 'untimed', null, '2026-11-01T09:00:00.000Z', 'white', null);

  db.prepare(`INSERT INTO tactics_attempts (user_id, puzzle_id, solved, rating_before, rating_after, created_at, daily_on) VALUES
    (1, 'dailyA', 1, 1500, 1510, '2026-12-20 14:00:00', '2026-12-20'),
    (2, 'dailyA', 0, 1200, 1190, '2026-12-20 15:00:00', '2026-12-20'),
    (1, 'plainB', 0, 1510, 1501, '2026-12-20 14:05:00', NULL)`).run();
  db.prepare(`INSERT INTO tactics_runs (id, user_id, mode, score, strikes, started_ms, ended_at) VALUES
    (1, 1, 'rush3', 12, 3, 0, '2026-12-18 10:00:00'),
    (2, 1, 'rush3', 9, 3, 0, '2026-12-19 10:00:00'),
    (3, 1, 'rush3', 15, 3, 0, '2026-12-20 10:00:00')`).run();
});

afterAll(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
  delete process.env.HUB_TOKEN;
});

async function feed(query = '', headers: Record<string, string> = auth): Promise<Response> {
  return hub.request(`/feed${query}`, { headers });
}

describe('GET /api/hub/feed', () => {
  it('is off without HUB_TOKEN and needs the token when on', async () => {
    delete process.env.HUB_TOKEN;
    expect((await feed()).status).toBe(404);
    process.env.HUB_TOKEN = TOKEN;
    expect((await feed('', {})).status).toBe(401);
    expect((await feed('', { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await feed('?since=nonsense')).status).toBe(400);
    expect((await feed()).status).toBe(200);
  });

  it('lists SSO players with their headline stats', async () => {
    const body = (await (await feed()).json()) as Feed;
    expect(body.game).toBe('chess');
    expect(body.players.map((p) => p.sub).sort()).toEqual(['dave@example.com', 'mack@example.com']);
    const dave = body.players.find((p) => p.sub === 'dave@example.com')!;
    expect(dave.name).toBe('Dave');
    expect(dave.lastSeenAt).toBe('2026-12-20T10:00:00.000Z');
    expect(dave.stats).toEqual([
      { key: 'rating', label: 'Rating', value: 1260 },
      { key: 'puzzles', label: 'Puzzle rating', value: 1502 },
      { key: 'games', label: 'Games vs people', value: 1 },
    ]);
    const mack = body.players.find((p) => p.sub === 'mack@example.com')!;
    expect(mack.stats.map((s) => s.key)).toEqual(['rating', 'games']);
  });

  it('gives each side of a PvP game one match event', async () => {
    const body = (await (await feed()).json()) as Feed;
    const pvp = body.events.filter((e) => e.id.startsWith('pvp:'));
    expect(pvp).toHaveLength(2);
    expect(pvp.find((e) => e.sub === 'dave@example.com')).toMatchObject({
      type: 'match', result: 'win', opponents: ['mack@example.com'], field: 2,
      text: 'beat Mackenzie (rapid, 10+0)', url: 'https://chess.example/review/10', at: '2026-12-19T20:00:00.000Z',
    });
    expect(pvp.find((e) => e.sub === 'mack@example.com')).toMatchObject({ result: 'loss', text: 'lost to Dave (rapid, 10+0)', opponents: ['dave@example.com'] });
  });

  it('reports bot games, the puzzle of the day, puzzles and runs', async () => {
    const body = (await (await feed()).json()) as Feed;
    const byId = new Map(body.events.map((e) => [e.id, e]));
    expect(byId.get('bot:14')).toMatchObject({ type: 'match', vsBot: true, result: 'draw', text: 'drew with Maia 1500', sub: 'mack@example.com' });
    expect(byId.has('bot:15')).toBe(false); // no SSO identity
    expect(byId.get('daily:1:2026-12-20')).toMatchObject({ type: 'daily', date: '2026-12-20', score: 1, ranked: false, text: 'solved the puzzle of the day', at: '2026-12-20T14:00:00.000Z' });
    expect(byId.get('daily:2:2026-12-20')).toMatchObject({ score: 0, text: 'tried the puzzle of the day' });
    expect(byId.get('puzzle:1:plainB')).toMatchObject({ type: 'puzzle', solved: false });
    expect(byId.get('run:3')).toMatchObject({ type: 'play', score: 15, text: 'scored 15 in Puzzle Rush (3 min)' });
    expect(byId.has('run-best:1')).toBe(true);  // the first run is a best
    expect(byId.has('run-best:2')).toBe(false); // 9 < 12
    expect(byId.get('run-best:3')).toMatchObject({ type: 'best', score: 15 });
    const ats = body.events.map((e) => e.at);
    expect([...ats].sort()).toEqual(ats);
  });

  it('only returns what happened since `since`', async () => {
    const body = (await (await feed('?since=2026-12-19T12:00:00.000Z')).json()) as Feed;
    const ids = body.events.map((e) => e.id);
    expect(ids).not.toContain('bot:16');
    expect(ids).not.toContain('run:1');
    expect(ids).toContain('pvp:10');
    expect(ids).not.toContain('run:2');
    expect(ids).toContain('run:3');
    expect(body.players).toHaveLength(2);
  });
});
