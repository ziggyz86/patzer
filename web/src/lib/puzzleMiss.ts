// Train → Puzzles: what a wrong move runs into (POST /api/tactics/refute,
// server/src/coach/puzzleMiss.ts). The boards to play the refutation out on,
// and the plain-words explanation — built only from the server's facts and
// the puzzle's own line, so it never says more than is known.

import { Chess } from 'chess.js';
import { playerOf, positionAt, sanAt, type TacticsPuzzle } from './tactics';

type Piece = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
export type EvalState = 'winning' | 'clearly_better' | 'slightly_better' | 'equal' | 'slightly_worse' | 'clearly_worse' | 'losing';

export interface PuzzleMiss {
  san: string;
  reply: { uci: string; san: string } | null;
  line: string[];
  mate: boolean;
  mate_in: number | null;
  material: { lost: Piece[]; won: Piece[] } | null;
  hangs: { type: Piece; square: string }[];
  eval_before: EvalState | null;
  eval_after: EvalState | null;
  cp_before: number | null;
  cp_after: number | null;
  end: 'stalemate' | 'draw' | null;
}

export interface MissFrame { fen: string; lastMove: [string, string]; turn: 'white' | 'black'; uci: string; san: string }

/** The boards after your move, then after each move of the refutation. */
export function missFrames(fen: string, uci: string, line: string[]): MissFrame[] {
  const out: MissFrame[] = [];
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return out;
  }
  for (const u of [uci, ...line]) {
    try {
      const m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4, 5) || undefined });
      out.push({ fen: chess.fen(), lastMove: [m.from, m.to], turn: chess.turn() === 'w' ? 'white' : 'black', uci: u, san: m.san });
    } catch {
      break;
    }
  }
  return out;
}

/** What the board shows of a frame: the move's squares in red (`puzzle-miss`
 *  for your wrong move, `puzzle-refute` for the opponent's answers, see
 *  index.css) and an arrow for each answer. `you`: the side you play. */
export function frameMarks(f: MissFrame, first: boolean, you: 'white' | 'black'): { squares: Record<string, string>; arrows: { orig: string; dest: string; brush: string }[] } {
  const [from, to] = f.lastMove;
  if (first) return { squares: { [from]: 'puzzle-miss', [to]: 'puzzle-miss' }, arrows: [] };
  // After the opponent's move it is your turn again.
  const theirs = f.turn === you;
  return {
    squares: theirs ? { [from]: 'puzzle-refute', [to]: 'puzzle-refute' } : {},
    arrows: [{ orig: from, dest: to, brush: theirs ? 'red' : 'paleGrey' }],
  };
}

/** SAN of `uci` in `fen`, or the UCI itself if it won't play. */
export function sanOf(fen: string, uci: string): string {
  try {
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined }).san;
  } catch {
    return uci;
  }
}

/** When the puzzle's line ends in checkmate: how many of your moves it takes
 *  from move `n` of the line. Null when it doesn't mate. */
export function puzzleMateIn(p: TacticsPuzzle, n: number): number | null {
  if (!new Chess(positionAt(p, p.moves.length).fen).isCheckmate()) return null;
  return Math.ceil((p.moves.length - n) / 2);
}

type T = (key: string, opts?: Record<string, unknown>) => string;
const K = 'train.puzzles.miss.';
const PIECE: Record<Piece, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

function pieces(t: T, ps: Piece[], form: 'lost' | 'won'): string {
  const counts = new Map<Piece, number>();
  for (const p of ps) counts.set(p, (counts.get(p) ?? 0) + 1);
  const words = [...counts].map(([p, count]) => t(`${K}${form}.${PIECE[p]}`, { count }));
  return words.length > 1 ? `${words.slice(0, -1).join(', ')}${t(`${K}and`)}${words.at(-1)}` : words[0] ?? '';
}

/** The explanation, one sentence per fact, strongest first. `you`: the
 *  side you play; `missedMate`: the puzzle's mate in N (puzzleMateIn); `over`:
 *  the puzzle is done, so no "look again". */
export function missSentences(miss: PuzzleMiss, t: T, you: 'white' | 'black', missedMate: number | null, over = false): string[] {
  const out: string[] = [];
  const side = t(`${K}side.${you === 'white' ? 'black' : 'white'}`);
  const v = { move: miss.san, side, reply: miss.reply?.san ?? '' };
  if (miss.end) out.push(t(`${K}${miss.end}`, v));
  else if (miss.reply) {
    if (miss.mate) out.push(t(`${K}mate`, v));
    else if (miss.mate_in) out.push(t(`${K}mateIn`, { ...v, count: miss.mate_in }));
    else if (miss.material && miss.material.won.length) out.push(t(`${K}winsFor`, { ...v, lost: pieces(t, miss.material.lost, 'lost'), won: pieces(t, miss.material.won, 'won') }));
    else if (miss.material) out.push(t(`${K}wins`, { ...v, lost: pieces(t, miss.material.lost, 'lost') }));
    else out.push(t(`${K}reply`, v));
  } else if (miss.hangs[0]) {
    out.push(t(`${K}hangs`, { move: miss.san, piece: pieces(t, [miss.hangs[0].type], 'lost'), square: miss.hangs[0].square }));
  }
  // A mate says it all; the swing would only repeat it.
  if (miss.eval_before && miss.eval_after && miss.eval_before !== miss.eval_after && !miss.end && !miss.mate_in) {
    out.push(t(`${K}swing`, { before: t(`${K}state.${miss.eval_before}`), after: t(`${K}state.${miss.eval_after}`) }));
  }
  if (missedMate) out.push(t(`${K}${over ? 'missedMateOver' : 'missedMate'}`, { count: missedMate }));
  if (!out.length) out.push(t(`${K}none`));
  return out;
}

/** "Explain more": the AI coach's /explain, as Game Review asks it for your
 *  own move — only offered once the puzzle is over, since it names the
 *  better move. */
export function coachMissRequest(p: TacticsPuzzle, n: number, miss: PuzzleMiss): { url: string; body: Record<string, unknown> } {
  const white = playerOf(p) === 'white';
  const pov = (cp: number | null) => (cp === null ? null : white ? cp : -cp);
  const loss = miss.cp_before !== null && miss.cp_after !== null ? Math.max(0, miss.cp_before - miss.cp_after) : 0;
  const solution: string[] = [];
  for (let i = n; i < p.moves.length; i++) solution.push(sanAt(p, i));
  return {
    url: '/api/coach/explain',
    body: {
      fen: positionAt(p, n).fen,
      player: white ? 'White' : 'Black',
      played_san: miss.san,
      best_san: solution[0] ?? null,
      classification: miss.mate_in || loss >= 300 ? 'blunder' : 'mistake',
      cp_loss: Math.min(loss, 10000),
      ...(pov(miss.cp_before) !== null ? { eval_before_cp: pov(miss.cp_before) } : {}),
      ...(pov(miss.cp_after) !== null ? { eval_after_cp: pov(miss.cp_after) } : {}),
      pv_san: solution,
      user_perspective: true,
    },
  };
}

/** "Coach: explain it" on a finished puzzle: the AI coach's /explain on the
 *  key move — your first move of the line, from the position it's played in. */
export function coachSolutionRequest(p: TacticsPuzzle): { url: string; body: Record<string, unknown> } {
  const key = sanAt(p, 1);
  const line: string[] = [];
  for (let i = 1; i < p.moves.length; i++) line.push(sanAt(p, i));
  return {
    url: '/api/coach/explain',
    body: {
      fen: positionAt(p, 1).fen,
      player: playerOf(p) === 'white' ? 'White' : 'Black',
      played_san: key,
      best_san: key,
      classification: 'best',
      cp_loss: 0,
      pv_san: line,
      user_perspective: true,
    },
  };
}
