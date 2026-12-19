// Correspondence (days-per-move) PvP: the rules that don't need a socket.
// The live session code in ws/play.ts drives the game; this module decides
// what a missed deadline means, when to warn about one, and lists a user's
// unfinished PvP games for the "Your games" panel.

import { Chess, type Color, type PieceSymbol } from 'chess.js';
import { db } from '../db.js';
import { correspondencePeriodMs, resolveTimeControl } from './timeClass.js';

export type Side = 'white' | 'black';
export type GameResult = '1-0' | '0-1' | '1/2-1/2';

const HOUR = 3_600_000;

/** Can `side` still checkmate, by any legal sequence, in this position? The
 *  FIDE timeout rule: if not, running out of time is a draw instead of a loss.
 *  Covers the cases that occur in practice: a bare king, a lone minor piece
 *  against a bare king, and bishops that all stand on one square colour (no
 *  mate is possible there for either side). */
export function canMate(fen: string, side: Side): boolean {
  const chess = new Chess(fen);
  const mine: PieceSymbol[] = [];
  const theirs: PieceSymbol[] = [];
  const bishopShades = new Set<number>();
  const us: Color = side === 'white' ? 'w' : 'b';
  chess.board().forEach((rank, r) => rank.forEach((sq, f) => {
    if (!sq || sq.type === 'k') return;
    (sq.color === us ? mine : theirs).push(sq.type);
    if (sq.type === 'b') bishopShades.add((r + f) % 2);
  }));
  if (mine.some((p) => p === 'p' || p === 'r' || p === 'q')) return true;
  if (mine.length === 0) return false;
  if (mine.length === 1 && theirs.length === 0) return false;
  // Nothing but bishops on one colour of square, on both sides: a dead position.
  const onlyBishops = [...mine, ...theirs].every((p) => p === 'b');
  if (onlyBishops && bishopShades.size === 1) return false;
  return true;
}

/** Result when `loser` (the side to move) missed the deadline. */
export function timeoutResult(fen: string, loser: Side): GameResult {
  const winner: Side = loser === 'white' ? 'black' : 'white';
  if (!canMate(fen, winner)) return '1/2-1/2';
  return winner === 'white' ? '1-0' : '0-1';
}

/** How long before the deadline the side to move gets one reminder: 12 hours,
 *  or a quarter of the period when that is shorter (a 1-day game warns at 6 h). */
export function warnThresholdMs(periodMs: number): number {
  return Math.min(12 * HOUR, periodMs / 4);
}

/** "2 days", "11 h", "40 min" — for notification text. */
export function formatTimeLeft(ms: number): string {
  const m = Math.max(0, ms);
  if (m >= 2 * 86_400_000) {
    // Never round up: "3 days" must not be said with 2 days 23 h to go.
    const days = Math.floor(m / 86_400_000);
    const hours = Math.floor((m % 86_400_000) / HOUR);
    return hours ? `${days} days ${hours} h` : `${days} days`;
  }
  if (m >= HOUR) return `${Math.floor(m / HOUR)} h`;
  return `${Math.max(1, Math.floor(m / 60_000))} min`;
}

export interface OngoingGame {
  game_id: number;
  opponent: string;
  opponent_user_id: number | null;
  user_color: Side;
  time_control: string;
  correspondence: boolean;
  your_turn: boolean;
  /** Time the side to move has left, in ms: the deadline for correspondence,
   *  the clock for a timed game, null when untimed. */
  time_left_ms: number | null;
  deadline: string | null;
  ply: number;
  last_san: string | null;
  /** An offer from the opponent that is waiting on you. */
  pending: 'draw' | 'takeback' | null;
  updated_at: string;
}

interface OngoingRow {
  id: number; white: string; black: string; user_color: Side; opponent_user_id: number | null;
  time_control: string | null; pgn: string; last_move_at: string | null; created_at: string;
  move_deadline: string | null; white_time_ms: number | null; black_time_ms: number | null;
  draw_offer: string | null; takeback_request: string | null;
}

// A live or untimed game nobody has touched in this long is abandoned, not ongoing.
const STALE_LIVE_DAYS = 14;

/** Every unfinished PvP game of `userId`, the ones waiting on their move first
 *  (soonest deadline first), then the rest by most recent activity. */
export function listOngoingGames(userId: number, now = Date.now()): OngoingGame[] {
  const rows = db.prepare(`
    SELECT id, white, black, user_color, opponent_user_id, time_control, pgn, last_move_at, created_at,
           move_deadline, white_time_ms, black_time_ms, draw_offer, takeback_request
    FROM games
    WHERE user_id = ? AND source = 'pvp' AND end_time IS NULL
  `).all(userId) as OngoingRow[];

  const out: OngoingGame[] = [];
  for (const row of rows) {
    const chess = new Chess();
    try {
      if (row.pgn && row.pgn.trim()) chess.loadPgn(row.pgn, { strict: false });
    } catch {
      continue;
    }
    if (chess.isGameOver()) continue;
    const corr = correspondencePeriodMs(row.time_control) !== null;
    const updatedAt = row.last_move_at ?? sqliteToIso(row.created_at);
    const toMove: Side = chess.turn() === 'w' ? 'white' : 'black';

    let timeLeft: number | null = null;
    if (corr) {
      timeLeft = row.move_deadline ? Math.max(0, Date.parse(row.move_deadline) - now) : null;
    } else {
      if (now - Date.parse(updatedAt) > STALE_LIVE_DAYS * 86_400_000) continue;
      const tc = resolveTimeControl(row.time_control);
      if (tc) {
        const stored = toMove === 'white' ? row.white_time_ms : row.black_time_ms;
        const elapsed = row.last_move_at ? Math.max(0, now - Date.parse(row.last_move_at)) : 0;
        timeLeft = (stored ?? tc.initial) - elapsed;
        // Flagged with nobody there to claim it: nothing left to play.
        if (row.last_move_at && timeLeft <= 0) continue;
      }
    }

    const opponentColor: Side = row.user_color === 'white' ? 'black' : 'white';
    const history = chess.history();
    out.push({
      game_id: row.id,
      opponent: row.user_color === 'white' ? row.black : row.white,
      opponent_user_id: row.opponent_user_id,
      user_color: row.user_color,
      time_control: row.time_control ?? 'untimed',
      correspondence: corr,
      your_turn: toMove === row.user_color,
      time_left_ms: timeLeft,
      deadline: corr ? row.move_deadline : null,
      ply: history.length,
      last_san: history[history.length - 1] ?? null,
      pending: row.draw_offer === opponentColor ? 'draw' : row.takeback_request === opponentColor ? 'takeback' : null,
      updated_at: updatedAt,
    });
  }

  out.sort((a, b) => {
    if (a.your_turn !== b.your_turn) return a.your_turn ? -1 : 1;
    if (a.your_turn) {
      const ta = a.time_left_ms ?? Infinity;
      const tb = b.time_left_ms ?? Infinity;
      if (ta !== tb) return ta - tb;
    }
    return b.updated_at.localeCompare(a.updated_at);
  });
  return out;
}

// SQLite's datetime('now') has no zone marker; it is UTC.
function sqliteToIso(s: string): string {
  return s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
}
