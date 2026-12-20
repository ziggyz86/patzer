// Which piece the last move took, if any, so the board can play its capture
// burst. Works from the two FENs and the move, so it covers every page that
// passes `lastMove` without each one having to say "that was a capture".

export interface Capture {
  /** Square the taken piece stood on (differs from the move's `to` for en passant). */
  square: string;
  /** The taken piece as a FEN letter: P N B R Q white, lower case black. */
  piece: string;
}

function placement(fen: string): Map<string, string> {
  const board = new Map<string, string>();
  fen.split(' ')[0]!.split('/').forEach((row, i) => {
    let file = 0;
    for (const ch of row) {
      if (ch >= '1' && ch <= '8') file += Number(ch);
      else board.set('abcdefgh'[file++]! + (8 - i), ch);
    }
  });
  return board;
}

const isWhite = (p: string) => p === p.toUpperCase();

export function detectCapture(prevFen: string, nextFen: string, lastMove?: readonly [string, string]): Capture | null {
  if (!lastMove || prevFen === nextFen) return null;
  const [from, to] = lastMove;
  const prev = placement(prevFen);
  const next = placement(nextFen);
  // Only one move apart (a jump through the move list is not a capture to celebrate).
  let changed = 0;
  for (const sq of new Set([...prev.keys(), ...next.keys()])) if (prev.get(sq) !== next.get(sq)) changed++;
  if (changed > 4) return null;
  const mover = prev.get(from);
  const landed = next.get(to);
  if (!mover || !landed || isWhite(mover) !== isWhite(landed)) return null;
  const victim = prev.get(to);
  if (victim) return isWhite(victim) !== isWhite(mover) ? { square: to, piece: victim } : null;
  if (mover.toLowerCase() === 'p' && from[0] !== to[0]) {
    const sq = to[0]! + from[1]!;
    const taken = prev.get(sq);
    if (taken && !next.get(sq) && isWhite(taken) !== isWhite(mover)) return { square: sq, piece: taken };
  }
  return null;
}

/** 1 pawn … 4 queen: how big the burst is. */
export function captureWeight(piece: string): 1 | 2 | 3 | 4 {
  const p = piece.toLowerCase();
  return p === 'q' ? 4 : p === 'r' ? 3 : p === 'n' || p === 'b' ? 2 : 1;
}
