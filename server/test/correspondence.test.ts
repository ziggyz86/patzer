import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import { classifyTimeControl, correspondencePeriodMs, normaliseTimeControl, resolveTimeControl } from '../src/chess/timeClass.js';

// correspondence.ts (and everything after it) opens the real database on
// import, so point it at a throwaway file first and import it dynamically.
const dir = mkdtempSync(join(tmpdir(), 'patzer-corr-'));
process.env.DB_PATH = join(dir, 'corr.db');
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
const corr = await import('../src/chess/correspondence.js');
const { canMate, formatTimeLeft, timeoutResult, warnThresholdMs } = corr;

const DAY = 86_400_000;
const HOUR = 3_600_000;

describe('correspondence time controls', () => {
  it('parses the challenge keywords and the stored daily format', () => {
    expect(correspondencePeriodMs('corr1')).toBe(DAY);
    expect(correspondencePeriodMs('corr7')).toBe(7 * DAY);
    expect(correspondencePeriodMs('1/259200')).toBe(3 * DAY);
    expect(correspondencePeriodMs('corr5')).toBeNull(); // not an offered choice
    expect(correspondencePeriodMs('600+0')).toBeNull();
    expect(correspondencePeriodMs('untimed')).toBeNull();
    expect(correspondencePeriodMs(null)).toBeNull();
  });
  it('stores corrN as 1/<seconds>, rated in its own daily pool, with no clock', () => {
    for (const d of [1, 2, 3, 7]) {
      const stored = normaliseTimeControl(`corr${d}`);
      expect(stored).toBe(`1/${d * 86_400}`);
      expect(classifyTimeControl(stored)).toBe('daily');
      expect(resolveTimeControl(stored)).toBeNull();
      expect(correspondencePeriodMs(stored)).toBe(d * DAY);
    }
    // Live presets are untouched.
    expect(normaliseTimeControl('rapid')).toBe('600+0');
  });
});

describe('timeout result', () => {
  it('the side that ran out loses when the winner can still mate', () => {
    expect(timeoutResult(new Chess().fen(), 'white')).toBe('0-1');
    expect(timeoutResult(new Chess().fen(), 'black')).toBe('1-0');
  });
  it('is a draw when the winner has a bare king', () => {
    // White (to move, flagged) has a queen; black has only its king.
    const fen = '4k3/8/8/8/8/8/8/3QK3 w - - 0 1';
    expect(canMate(fen, 'black')).toBe(false);
    expect(timeoutResult(fen, 'white')).toBe('1/2-1/2');
  });
  it('is a draw for a lone minor piece against a bare king', () => {
    const fen = '4k3/8/8/8/8/8/8/2N1K3 b - - 0 1';
    expect(canMate(fen, 'white')).toBe(false);
    expect(timeoutResult(fen, 'black')).toBe('1/2-1/2');
  });
  it('a lone knight still wins when the loser has material that can block', () => {
    const fen = '4k3/4p3/8/8/8/8/8/2N1K3 b - - 0 1';
    expect(canMate(fen, 'white')).toBe(true);
    expect(timeoutResult(fen, 'black')).toBe('1-0');
  });
  it('is a draw when only same-coloured bishops are left', () => {
    // c1 and f4 are both dark squares; e7 too.
    const fen = '8/4b3/3k4/8/5B2/8/8/2B1K3 b - - 0 1';
    expect(canMate(fen, 'white')).toBe(false);
    expect(timeoutResult(fen, 'black')).toBe('1/2-1/2');
  });
  it('pawns, rooks and two knights can all still mate', () => {
    expect(canMate('4k3/8/8/8/8/8/4P3/4K3 b - - 0 1', 'white')).toBe(true);
    expect(canMate('4k3/8/8/8/8/8/8/R3K3 b - - 0 1', 'white')).toBe(true);
    expect(canMate('4k3/8/8/8/8/8/8/1NN1K3 b - - 0 1', 'white')).toBe(true);
  });
});

describe('deadline reminder threshold', () => {
  it('is 12 hours, or a quarter of a short period', () => {
    expect(warnThresholdMs(DAY)).toBe(6 * HOUR);
    expect(warnThresholdMs(2 * DAY)).toBe(12 * HOUR);
    expect(warnThresholdMs(7 * DAY)).toBe(12 * HOUR);
  });
  it('formats time left for notifications', () => {
    expect(formatTimeLeft(3 * DAY)).toBe('3 days');
    expect(formatTimeLeft(3 * DAY - 60_000)).toBe('2 days 23 h');
    expect(formatTimeLeft(11 * HOUR + 59 * 60_000)).toBe('11 h');
    expect(formatTimeLeft(40 * 60_000)).toBe('40 min');
    expect(formatTimeLeft(-5)).toBe('1 min');
  });
});

// ---- DB-backed: games list, sweep, push ----

type Db = typeof import('../src/db.js')['db'];
let db: Db;
let pvp: typeof import('../src/chess/pvpGames.js');
let play: typeof import('../src/ws/play.js');
let push: typeof import('../src/push/send.js');
let store: typeof import('../src/push/store.js');
let vapid: typeof import('../src/push/vapid.js');

const MOM = 1;
const KID = 2;
const sent: { endpoint: string; payload: { title: string; body: string; url: string; tag: string } }[] = [];
let failWith: number | null = null;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  pvp = await import('../src/chess/pvpGames.js');
  play = await import('../src/ws/play.js');
  push = await import('../src/push/send.js');
  store = await import('../src/push/store.js');
  vapid = await import('../src/push/vapid.js');
  for (const [id, name] of [[MOM, 'Mom'], [KID, 'Kid']] as const) {
    db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')`).run(id, name.toLowerCase());
    db.prepare(`INSERT INTO profiles (user_id, display_name) VALUES (?, ?)`).run(id, name);
  }
  push.setPushTransport(async (sub, payload) => {
    if (failWith) throw Object.assign(new Error('push failed'), { statusCode: failWith });
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    return { statusCode: 201 };
  });
});

afterAll(async () => {
  push.setPushTransport(null);
  // Let the post-game analysis the timeouts queued give up before the DB closes.
  await new Promise((r) => setTimeout(r, 200));
  try { db.close(); } catch { /* ignore */ }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  sent.length = 0;
  failWith = null;
  db.prepare('DELETE FROM push_subscriptions').run();
  db.prepare('DELETE FROM push_prefs').run();
});

function subscribe(userId: number, endpoint: string) {
  return store.saveSubscription(userId, { endpoint, p256dh: 'p', auth: 'a' }, 'test-agent');
}

function newGame(tc: string, moves: string[] = []) {
  const pair = pvp.createPvpGamePair({
    externalId: `pvp-test-${Math.random().toString(36).slice(2)}`,
    whiteUserId: MOM, blackUserId: KID, whiteName: 'Mom', blackName: 'Kid', timeControl: tc,
  });
  if (moves.length) {
    const chess = new Chess();
    for (const m of moves) chess.move(m);
    db.prepare(`UPDATE games SET pgn = ? WHERE external_id = ?`).run(chess.pgn(), pair.externalId);
  }
  return pair;
}

function setDeadline(externalId: string, at: number) {
  db.prepare(`UPDATE games SET move_deadline = ?, last_move_at = ? WHERE external_id = ?`)
    .run(new Date(at).toISOString(), new Date(at - DAY).toISOString(), externalId);
}

const rowOf = (id: number) => db.prepare('SELECT * FROM games WHERE id = ?').get(id) as Record<string, unknown>;

describe('correspondence game pair', () => {
  it('starts White on a full period and rates it in the daily pool', () => {
    const before = Date.now();
    const pair = newGame('corr3');
    const row = rowOf(pair.whiteGameId);
    expect(row.time_control).toBe('1/259200');
    expect(row.time_class).toBe('daily');
    expect(row.rated).toBe(1);
    const deadline = Date.parse(row.move_deadline as string);
    expect(deadline).toBeGreaterThanOrEqual(before + 3 * DAY);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 3 * DAY);
    expect(rowOf(pair.blackGameId).move_deadline).toBe(row.move_deadline);
  });
});

describe('your games list', () => {
  it('puts games waiting on you first, soonest deadline first, with the opponent offer', () => {
    db.prepare(`DELETE FROM games`).run();
    const now = Date.now();
    const waitingOnKid = newGame('corr1', ['e4']);          // Kid (black) to move
    setDeadline(waitingOnKid.externalId, now + 20 * HOUR);
    const urgent = newGame('corr3', ['d4']);                 // Kid to move, sooner
    setDeadline(urgent.externalId, now + 2 * HOUR);
    db.prepare(`UPDATE games SET draw_offer = 'white' WHERE external_id = ?`).run(urgent.externalId);
    const waitingOnMom = newGame('corr7');                   // Mom (white) to move
    const live = newGame('rapid', ['e4', 'e5']);             // live game, Mom to move

    const kid = corr.listOngoingGames(KID, now);
    expect(kid.map((g) => g.game_id).slice(0, 2)).toEqual([urgent.blackGameId, waitingOnKid.blackGameId]);
    expect(kid.slice(2).map((g) => g.game_id).sort()).toEqual([live.blackGameId, waitingOnMom.blackGameId].sort());
    expect(kid.slice(0, 2).every((g) => g.your_turn)).toBe(true);
    expect(kid[0]!.game_id).toBe(urgent.blackGameId);
    expect(kid[0]!.pending).toBe('draw');
    expect(kid[0]!.correspondence).toBe(true);
    expect(kid[0]!.time_left_ms).toBe(2 * HOUR);
    expect(kid[0]!.opponent).toBe('Mom');
    expect(kid[0]!.last_san).toBe('d4');
    expect(kid.slice(2).some((g) => g.your_turn)).toBe(false);
    expect(kid).toHaveLength(4);

    const mom = corr.listOngoingGames(MOM, now);
    expect(mom.filter((g) => g.your_turn).map((g) => g.game_id).sort())
      .toEqual([waitingOnMom.whiteGameId, live.whiteGameId].sort());
    // The live game has its clock as time left.
    expect(mom.find((g) => g.game_id === live.whiteGameId)!.time_left_ms).toBe(600_000);
  });

  it('leaves out finished games and long-abandoned live ones', () => {
    db.prepare(`DELETE FROM games`).run();
    const done = newGame('corr1');
    db.prepare(`UPDATE games SET end_time = ?, result = 'draw' WHERE external_id = ?`).run(new Date().toISOString(), done.externalId);
    const stale = newGame('untimed', ['e4']);
    db.prepare(`UPDATE games SET last_move_at = ? WHERE external_id = ?`).run(new Date(Date.now() - 30 * DAY).toISOString(), stale.externalId);
    expect(corr.listOngoingGames(MOM)).toEqual([]);
  });
});

describe('correspondence sweep', () => {
  it('reminds the side to move once, then ends the game on time and rates it', async () => {
    db.prepare(`DELETE FROM games`).run();
    db.prepare(`DELETE FROM ratings`).run();
    subscribe(KID, 'https://push.example/kid');
    subscribe(MOM, 'https://push.example/mom');
    const now = Date.now();
    const game = newGame('corr2', ['e4']); // Kid (black) to move
    setDeadline(game.externalId, now + 10 * HOUR);

    // 10 h left on a 2-day period: inside the 12 h window.
    expect(await play.sweepCorrespondenceGames(now)).toEqual({ ended: 0, warned: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.endpoint).toBe('https://push.example/kid');
    expect(sent[0]!.payload.title).toBe('10 h left vs Mom');
    expect(sent[0]!.payload.url).toBe(`/play?game=${game.blackGameId}`);
    expect(sent[0]!.payload.tag).toBe(`game-${game.externalId}`);
    // Once only, and it survives a restart (it's on the row).
    expect(rowOf(game.whiteGameId).deadline_warned).toBe(1);
    expect(await play.sweepCorrespondenceGames(now + HOUR)).toEqual({ ended: 0, warned: 0 });
    expect(sent).toHaveLength(1);

    sent.length = 0;
    expect(await play.sweepCorrespondenceGames(now + 11 * HOUR)).toEqual({ ended: 1, warned: 0 });
    const white = rowOf(game.whiteGameId);
    const black = rowOf(game.blackGameId);
    expect(white.result).toBe('win');
    expect(black.result).toBe('loss');
    expect(white.end_time).toBeTruthy();
    expect(String(white.pgn)).toContain('[Result "1-0"]');
    const ratings = db.prepare(`SELECT user_id, time_class, rating FROM ratings ORDER BY user_id`).all() as { user_id: number; time_class: string; rating: number }[];
    expect(ratings.map((r) => r.time_class)).toEqual(['daily', 'daily']);
    expect(ratings[0]!.rating).toBeGreaterThan(1200);
    // Both players hear about it; the tag replaces the move notifications.
    expect(sent.map((s) => s.payload.title).sort()).toEqual(['You lost vs Mom', 'You won vs Kid']);
    expect(sent.every((s) => s.payload.tag === `game-${game.externalId}`)).toBe(true);
    expect(sent.find((s) => s.endpoint.endsWith('/kid'))!.payload.body).toContain('on time');

    // Nothing left to sweep.
    expect(await play.sweepCorrespondenceGames(now + 2 * DAY)).toEqual({ ended: 0, warned: 0 });
    expect(corr.listOngoingGames(KID, now)).toEqual([]);
  });

  it('draws on time when the winner has nothing left to mate with', async () => {
    db.prepare(`DELETE FROM games`).run();
    const game = newGame('corr1');
    // White to move (and out of time) with a queen; Black has a bare king.
    const start = '4k3/8/8/8/8/8/8/3QK3 w - - 0 1';
    const chess = new Chess(start);
    chess.header('SetUp', '1');
    chess.header('FEN', start);
    db.prepare(`UPDATE games SET pgn = ? WHERE external_id = ?`).run(chess.pgn(), game.externalId);
    setDeadline(game.externalId, Date.now() - 1000);
    expect((await play.sweepCorrespondenceGames()).ended).toBe(1);
    expect(rowOf(game.whiteGameId).result).toBe('draw');
    expect(rowOf(game.blackGameId).result).toBe('draw');
  });

  it('leaves live games alone', async () => {
    db.prepare(`DELETE FROM games`).run();
    newGame('blitz', ['e4']);
    expect(await play.sweepCorrespondenceGames(Date.now() + 30 * DAY)).toEqual({ ended: 0, warned: 0 });
  });
});

describe('push delivery', () => {
  it('respects the per-event toggles, except for the test notification', async () => {
    subscribe(MOM, 'https://push.example/a');
    store.savePrefs(MOM, { move: false });
    expect(store.prefsOf(MOM)).toMatchObject({ move: false, challenge: true, game_over: true });
    const msg = { title: 't', body: 'b', url: '/', tag: 'x' };
    expect(await push.sendToUser(MOM, 'move', msg)).toEqual({ sent: 0, pruned: 0, failed: 0 });
    expect(await push.sendToUser(MOM, 'test', msg)).toEqual({ sent: 1, pruned: 0, failed: 0 });
    expect(await push.sendToUser(MOM, 'challenge', msg)).toEqual({ sent: 1, pruned: 0, failed: 0 });
  });

  it('records delivery and prunes subscriptions the push service has dropped', async () => {
    const a = subscribe(KID, 'https://push.example/gone');
    const msg = { title: 't', body: 'b', url: '/', tag: 'x' };
    await push.sendToUser(KID, 'test', msg);
    expect(store.subscriptionsOf(KID)[0]!.last_success_at).toBeTruthy();

    failWith = 410;
    expect(await push.sendToUser(KID, 'test', msg)).toEqual({ sent: 0, pruned: 1, failed: 0 });
    expect(store.subscriptionsOf(KID)).toEqual([]);

    subscribe(KID, 'https://push.example/flaky');
    failWith = 500;
    expect(await push.sendToUser(KID, 'test', msg)).toEqual({ sent: 0, pruned: 0, failed: 1 });
    expect(store.subscriptionsOf(KID)).toHaveLength(1); // a server error is not a dead subscription
    expect(a).toBeGreaterThan(0);
  });

  it('builds a real, encrypted Web Push request with VAPID headers', async () => {
    // What web-push would POST to the push service for our options: everything
    // but the network hop to Google/Mozilla/Apple.
    const webpush = (await import('web-push')).default;
    const { createECDH, randomBytes } = await import('node:crypto');
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const sub = {
      endpoint: 'https://fcm.googleapis.com/wp/abc',
      keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
    };
    const msg = { title: 'Kid moved (Nf3)', body: 'Your turn vs Kid', url: '/play?game=1', tag: 'game-pvp-1-2' };
    const req = webpush.generateRequestDetails(sub, JSON.stringify(msg), { ...push.requestOptions(msg.tag), vapidDetails: vapid.vapidDetails() });
    const h = req.headers as Record<string, string | number>;
    expect(req.endpoint).toBe(sub.endpoint);
    expect(h['Content-Encoding']).toBe('aes128gcm');
    expect(String(h.Authorization)).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    expect(String(h.Authorization)).toContain(`k=${vapid.vapidDetails().publicKey}`);
    expect(Number(h.TTL)).toBe(2 * 86_400);
    expect(String(h.Topic)).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(h.Urgency).toBe('normal');
    // Encrypted, not plain text.
    expect(Buffer.isBuffer(req.body)).toBe(true);
    expect((req.body as Buffer).toString('utf8')).not.toContain('Nf3');
  });

  it('moves a browser to whoever subscribed it last', () => {
    subscribe(MOM, 'https://push.example/shared-tablet');
    subscribe(KID, 'https://push.example/shared-tablet');
    expect(store.subscriptionsOf(MOM)).toEqual([]);
    expect(store.subscriptionsOf(KID).map((s) => s.endpoint)).toEqual(['https://push.example/shared-tablet']);
  });
});

describe('VAPID keys', () => {
  it('are generated once and kept next to the database', () => {
    const file = join(dir, '.vapid-keys.json');
    const first = vapid.vapidDetails();
    expect(existsSync(file)).toBe(true);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    expect(stored.publicKey).toBe(first.publicKey);
    expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(first.subject).toMatch(/^(mailto:|https:)/);
  });
});
