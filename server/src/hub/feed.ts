// The Ziggy Games feed: who plays here and what they did, in the shape of hub/types.ts. Only accounts with
// an SSO identity take part; their OIDC subject is what ties them to the same person in the other games.
import { db, getSetting } from '../db.js';
import type { HubEvent, HubFeed, HubPlayer, HubStat } from './types.js';

interface Person { userId: number; sub: string; name: string; lastLogin: string | null }

// Patzer keeps two kinds of time: ISO strings from JS and `datetime('now')` (UTC, no zone).
export function isoOf(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = Date.parse(/[TZ]/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
const sqlTime = (iso: string) => iso.replace('T', ' ').slice(0, 19);

function baseUrl(): string | null {
  const b = getSetting('public_base_url') || process.env.PUBLIC_BASE_URL || '';
  return b ? b.replace(/\/+$/, '') : null;
}

// "600+0" -> "10+0", "1/86400" -> "1 day a move".
export function timeControlLabel(tc: string | null, timeClass: string | null): string {
  if (!tc || tc === 'untimed') return 'untimed';
  const corr = /^1\/(\d+)$/.exec(tc);
  if (corr) {
    const days = Math.round(Number(corr[1]) / 86400);
    return `${days} day${days === 1 ? '' : 's'} a move`;
  }
  const m = /^(\d+)\+(\d+)$/.exec(tc);
  if (!m) return timeClass ?? tc;
  const base = Number(m[1]) / 60;
  const pretty = `${Number.isInteger(base) ? base : base.toFixed(1)}+${m[2]}`;
  return timeClass ? `${timeClass}, ${pretty}` : pretty;
}

const RUN_NAMES: Record<string, string> = { rush3: 'Puzzle Rush (3 min)', rush5: 'Puzzle Rush (5 min)', streak: 'Puzzle Streak' };

function people(): Map<number, Person> {
  const rows = db.prepare(`
    SELECT o.user_id AS userId, o.subject AS sub, p.display_name AS name, o.last_login_at AS lastLogin
    FROM oidc_identities o JOIN profiles p ON p.user_id = o.user_id
    ORDER BY o.last_login_at IS NULL, o.last_login_at DESC
  `).all() as Person[];
  const out = new Map<number, Person>();
  for (const r of rows) if (!out.has(r.userId)) out.set(r.userId, r); // one identity per account
  return out;
}

function statsOf(userId: number): HubStat[] {
  const stats: HubStat[] = [];
  const game = db.prepare('SELECT MAX(rating) AS r FROM ratings WHERE user_id = ? AND games_played > 0').get(userId) as { r: number | null };
  if (game.r !== null) stats.push({ key: 'rating', label: 'Rating', value: Math.round(game.r) });
  const puzzles = db.prepare('SELECT rating FROM tactics_ratings WHERE user_id = ?').get(userId) as { rating: number } | undefined;
  if (puzzles) stats.push({ key: 'puzzles', label: 'Puzzle rating', value: Math.round(puzzles.rating) });
  const pvp = db.prepare(`SELECT COUNT(*) AS n FROM games WHERE user_id = ? AND source = 'pvp' AND end_time IS NOT NULL AND result IN ('win','loss','draw')`).get(userId) as { n: number };
  stats.push({ key: 'games', label: 'Games vs people', value: pvp.n });
  return stats;
}

const VERB = { win: 'beat', loss: 'lost to', draw: 'drew with' } as const;
type Result = keyof typeof VERB;

export function buildFeed(since: Date): HubFeed {
  const who = people();
  const base = baseUrl();
  const link = (path: string) => (base ? `${base}${path}` : undefined);
  const sinceIso = since.toISOString();
  const sinceSql = sqlTime(sinceIso);
  const sinceDay = new Date(since.getTime() - 86_400_000).toISOString().slice(0, 10); // daily_on is the player's local day
  const events: HubEvent[] = [];

  const players: HubPlayer[] = [...who.values()].map((p) => ({
    sub: p.sub,
    name: p.name,
    avatar: null,
    lastSeenAt: isoOf(p.lastLogin),
    stats: statsOf(p.userId),
  }));

  // Games against people: one row per player, result from that row's side.
  const pvp = db.prepare(`
    SELECT g.id, g.user_id, g.opponent_user_id, g.result, g.end_time, g.time_control, g.time_class, g.white, g.black, g.user_color,
           op.display_name AS opp_name
    FROM games g LEFT JOIN profiles op ON op.user_id = g.opponent_user_id
    WHERE g.source = 'pvp' AND g.end_time IS NOT NULL AND g.result IN ('win','loss','draw') AND g.end_time >= ?
  `).all(sinceIso) as {
    id: number; user_id: number; opponent_user_id: number | null; result: Result; end_time: string; time_control: string | null;
    time_class: string | null; white: string | null; black: string | null; user_color: string | null; opp_name: string | null;
  }[];
  for (const g of pvp) {
    const me = who.get(g.user_id);
    const at = isoOf(g.end_time);
    if (!me || !at) continue;
    const opp = g.opponent_user_id !== null ? who.get(g.opponent_user_id) : undefined;
    const oppName = g.opp_name ?? (g.user_color === 'white' ? g.black : g.white) ?? 'someone';
    events.push({
      id: `pvp:${g.id}`,
      at,
      sub: me.sub,
      type: 'match',
      text: `${VERB[g.result]} ${oppName} (${timeControlLabel(g.time_control, g.time_class)})`,
      url: link(`/review/${g.id}`),
      result: g.result,
      field: 2,
      opponents: opp ? [opp.sub] : [],
    });
  }

  // Games against the computer.
  const bots = db.prepare(`
    SELECT id, user_id, result, end_time, white, black, user_color FROM games
    WHERE source = 'played' AND end_time IS NOT NULL AND result IN ('win','loss','draw') AND end_time >= ?
  `).all(sinceIso) as { id: number; user_id: number; result: Result; end_time: string; white: string | null; black: string | null; user_color: string | null }[];
  for (const g of bots) {
    const me = who.get(g.user_id);
    const at = isoOf(g.end_time);
    if (!me || !at) continue;
    const bot = (g.user_color === 'white' ? g.black : g.white) ?? 'the computer';
    events.push({
      id: `bot:${g.id}`,
      at,
      sub: me.sub,
      type: 'match',
      text: `${VERB[g.result]} ${bot}`,
      url: link(`/review/${g.id}`),
      result: g.result,
      field: 2,
      opponents: [],
      vsBot: true,
    });
  }

  // Puzzles: the puzzle of the day, and every other first try.
  const daily = db.prepare(`
    SELECT user_id, solved, created_at, daily_on FROM tactics_attempts WHERE daily_on IS NOT NULL AND daily_on >= ?
  `).all(sinceDay) as { user_id: number; solved: number; created_at: string; daily_on: string }[];
  for (const a of daily) {
    const me = who.get(a.user_id);
    if (!me) continue;
    // A puzzle first tried on the Puzzles tab counts for the day later on; date it on that day then.
    const tried = isoOf(a.created_at);
    const at = tried && tried.slice(0, 10) >= a.daily_on ? tried : `${a.daily_on}T12:00:00.000Z`;
    events.push({
      id: `daily:${a.user_id}:${a.daily_on}`,
      at,
      sub: me.sub,
      type: 'daily',
      text: a.solved ? 'solved the puzzle of the day' : 'tried the puzzle of the day',
      url: link('/'),
      date: a.daily_on,
      score: a.solved ? 1 : 0,
      better: 'higher',
      ranked: false,
    });
  }
  const tries = db.prepare(`
    SELECT user_id, puzzle_id, solved, created_at FROM tactics_attempts WHERE daily_on IS NULL AND created_at >= ?
  `).all(sinceSql) as { user_id: number; puzzle_id: string; solved: number; created_at: string }[];
  for (const a of tries) {
    const me = who.get(a.user_id);
    const at = isoOf(a.created_at);
    if (!me || !at) continue;
    events.push({
      id: `puzzle:${a.user_id}:${a.puzzle_id}`,
      at,
      sub: me.sub,
      type: 'puzzle',
      text: a.solved ? 'solved a puzzle' : 'missed a puzzle',
      url: link('/puzzles'),
      solved: !!a.solved,
    });
  }

  // Puzzle Rush and Streak runs, and a best when one beats the player's earlier runs in that mode.
  const runs = db.prepare(`
    SELECT id, user_id, mode, score, ended_at FROM tactics_runs WHERE ended_at IS NOT NULL AND ended_at >= ? ORDER BY ended_at, id
  `).all(sinceSql) as { id: number; user_id: number; mode: string; score: number; ended_at: string }[];
  const prevBest = db.prepare(`
    SELECT MAX(score) AS s FROM tactics_runs
    WHERE user_id = ? AND mode = ? AND ended_at IS NOT NULL AND (ended_at < ? OR (ended_at = ? AND id < ?))
  `);
  for (const r of runs) {
    const me = who.get(r.user_id);
    const at = isoOf(r.ended_at);
    if (!me || !at) continue;
    const name = RUN_NAMES[r.mode] ?? 'a puzzle run';
    events.push({ id: `run:${r.id}`, at, sub: me.sub, type: 'play', text: `scored ${r.score} in ${name}`, url: link('/puzzles'), score: r.score });
    const before = (prevBest.get(r.user_id, r.mode, r.ended_at, r.ended_at, r.id) as { s: number | null }).s ?? 0;
    if (r.score > before) {
      events.push({ id: `run-best:${r.id}`, at, sub: me.sub, type: 'best', text: `set a new best in ${name}: ${r.score}`, url: link('/puzzles'), score: r.score });
    }
  }

  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return { game: 'chess', players, events };
}
