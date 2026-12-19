// Shared PvP plumbing used by both the challenge-accept route and the
// in-game rematch: creating the paired `games` rows (one per player).

import { db } from '../db.js';
import { classifyTimeControl, correspondencePeriodMs, normaliseTimeControl } from './timeClass.js';

export interface GamePairArgs {
  externalId: string;
  whiteUserId: number;
  blackUserId: number;
  whiteName: string;
  blackName: string;
  /** Preset keyword or "<base>+<inc>" string; normalised before storing. */
  timeControl: string;
}

export interface GamePair {
  externalId: string;
  whiteGameId: number;
  blackGameId: number;
  timeControl: string;
  timeClass: string | null;
  rated: boolean;
}

/** Insert the two `games` rows for a PvP game. Each player gets their own row
 *  (own id, own user_id) — the play socket looks a game up by
 *  `WHERE id = ? AND user_id = ?`, so each side must be handed *their* id. */
export function createPvpGamePair(args: GamePairArgs): GamePair {
  // Normalise keywords to a real "<base>+<inc>" seconds string so post-game
  // classification (and chess.com-style time_class) is unambiguous, and so
  // the play socket can rebuild the clocks from the row (resolveTimeControl).
  const tcString = normaliseTimeControl(args.timeControl);
  const tcClass = classifyTimeControl(tcString);
  const rated = tcClass ? 1 : 0; // untimed games are unrated
  // Correspondence: White's first move is due one period from now.
  const period = correspondencePeriodMs(tcString);
  const now = Date.now();
  const deadline = period ? new Date(now + period).toISOString() : null;
  const lastMoveAt = period ? new Date(now).toISOString() : null;

  const insert = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, end_time, user_color, opponent_user_id, rated, time_class, move_deadline, last_move_at)
    VALUES (?, 'pvp', ?, '', ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)
  `);
  const rWhite = insert.run(args.whiteUserId, args.externalId, args.whiteName, args.blackName, tcString, 'white', args.blackUserId, rated, tcClass, deadline, lastMoveAt);
  const rBlack = insert.run(args.blackUserId, args.externalId, args.whiteName, args.blackName, tcString, 'black', args.whiteUserId, rated, tcClass, deadline, lastMoveAt);
  return {
    externalId: args.externalId,
    whiteGameId: Number(rWhite.lastInsertRowid),
    blackGameId: Number(rBlack.lastInsertRowid),
    timeControl: tcString,
    timeClass: tcClass,
    rated: rated === 1,
  };
}
