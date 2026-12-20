// Helpers for the won-game celebration (VictoryOverlay).
import { Chess } from 'chess.js';

/** True when `result` ('1-0', '0-1', '1/2-1/2') is a win for `color`. */
export function isWinFor(result: string | null | undefined, color: 'white' | 'black'): boolean {
  return (result === '1-0' && color === 'white') || (result === '0-1' && color === 'black');
}

/** How the game was won, as a `victory.how.*` key. A reconnect to a finished
 *  game carries no reason, so fall back to the final position. */
export function victoryHow(reason: string | null | undefined, fen?: string | null): string {
  if (reason === 'checkmate' || reason === 'resignation' || reason === 'time' || reason === 'abandoned') return reason;
  if (fen) {
    try { if (new Chess(fen).isCheckmate()) return 'checkmate'; } catch { /* not a position */ }
  }
  return 'win';
}

// One celebration per game: a reload, or opening the game again, stays quiet.
const seenKey = (gameId: number) => `victory-seen:${gameId}`;

export function victorySeen(gameId: number): boolean {
  try { return localStorage.getItem(seenKey(gameId)) === '1'; } catch { return false; }
}

export function markVictorySeen(gameId: number): void {
  try { localStorage.setItem(seenKey(gameId), '1'); } catch { /* private mode: may replay once */ }
}
