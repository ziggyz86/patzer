import { Chess, type PieceSymbol } from "chess.js";
import { cpToWinPct } from "../chess/classifier.js";
import { coachLines, type EngineBudget, type EngineLine } from "./coaching.js";
import { getEvalStateKey, type EvalStateKey } from "./facts-utils.js";
import { moveMotifs, VALUE, type PieceRef } from "./tactics.js";

// Why a wrong move in a puzzle doesn't work (POST /api/tactics/refute): the
// opponent's best answer and what it leads to, for the trainer to play out on
// the board and say in plain words. Only facts that can be established for
// certain: the engine's reply and its evaluation, a forced mate, the material
// count at the end of the refutation, and what chess.js sees on the board.
// Language-neutral like tactics.ts: the page turns it into sentences.
//
// Cheap on purpose: one short search on the coach's one-process engine batch
// (well under a second), at most MAX_RUNNING at a time, cached per position
// and move. A busy server answers from chess.js alone.

export interface PuzzleMiss {
  /** Your move, in SAN. */
  san: string;
  /** The opponent's best answer: the engine's, or without one the mating
   *  reply chess.js finds. */
  reply: { uci: string; san: string } | null;
  /** The refutation in UCI, reply first, to play out on the board: a forced
   *  mate to the end, else up to the last capture the material count takes
   *  in, else just the reply. */
  line: string[];
  /** The reply is checkmate. */
  mate: boolean;
  /** The opponent can force mate in this many moves, the reply included. */
  mate_in: number | null;
  /** Material over your move and `line`: your pieces lost and theirs won,
   *  even trades cancelled out. Null when you don't come out behind, or the
   *  line ends mid-exchange. */
  material: { lost: PieceSymbol[]; won: PieceSymbol[] } | null;
  /** Your pieces the move leaves attacked and not safe (chess.js). */
  hangs: PieceRef[];
  /** How the position stood for you before and after the move, in words. */
  eval_before: EvalStateKey | null;
  eval_after: EvalStateKey | null;
  /** The same in centipawns for you (a mate is ±10000), for the AI coach. */
  cp_before: number | null;
  cp_after: number | null;
  /** The move ended the game without a mate. */
  end: "stalemate" | "draw" | null;
}

const MAX_LINE = 6;
const FULL: EngineBudget = { depth: 12, timeoutMs: 1000 };
// Puzzle Rush and Streak: the clock runs, so only the reply, and faster.
const QUICK: EngineBudget = { depth: 10, timeoutMs: 700 };
const MAX_RUNNING = 2;
const CACHE_SIZE = 500;

type Move = ReturnType<Chess["move"]>;

function play(chess: Chess, uci: string): Move | null {
  try {
    return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined });
  } catch {
    return null;
  }
}

/** Material over `uci` and the engine line after it, at the last point
 *  within MAX_LINE plies where the exchanges are over — a count taken
 *  mid-exchange would report a piece as lost that is about to be won back.
 *  Promotions are left out: they change material without a capture. */
export function materialOverLine(fen: string, uci: string, pv: string[]): { line: string[]; lost: PieceSymbol[]; won: PieceSymbol[] } | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const me = chess.turn();
  const first = play(chess, uci);
  if (!first || first.promotion) return null;
  const lost: PieceSymbol[] = [];
  const won: PieceSymbol[] = first.captured ? [first.captured] : [];
  // snaps[k]: the count after k plies of the line; captures[k]: ply k takes;
  // open[k]: after k plies the piece that just captured can be taken back.
  const snaps = [{ lost: [...lost], won: [...won] }];
  const captures: boolean[] = [];
  const open: boolean[] = [!!first.captured && chess.attackers(first.to, chess.turn()).length > 0];
  for (const u of pv.slice(0, MAX_LINE + 1)) {
    const m = play(chess, u);
    if (!m) break;
    if (m.promotion) return null;
    captures.push(!!m.captured);
    open.push(!!m.captured && chess.attackers(m.to, chess.turn()).length > 0);
    if (m.captured) (m.color === me ? won : lost).push(m.captured);
    snaps.push({ lost: [...lost], won: [...won] });
  }
  // Settled: the line goes on with a quiet move, or it ends and nothing can
  // be taken back.
  const settled = (k: number) => (k < captures.length ? !captures[k] : !open[k]);
  let k = Math.min(MAX_LINE, captures.length);
  while (k >= 0 && !settled(k)) k--;
  if (k < 0) return null;
  const at = snaps[k]!;
  // An even trade is no loss: cancel equal pieces on both sides.
  const l = [...at.lost];
  const w: PieceSymbol[] = [];
  for (const p of at.won) {
    const i = l.indexOf(p);
    if (i >= 0) l.splice(i, 1);
    else w.push(p);
  }
  const byValue = (a: PieceSymbol, b: PieceSymbol) => VALUE[b] - VALUE[a];
  // The quiet moves after the last capture change nothing; leave them out.
  const last = captures.slice(0, k).lastIndexOf(true);
  return { line: pv.slice(0, last + 1), lost: l.sort(byValue), won: w.sort(byValue) };
}

/** Score for the side to move of the line's position; a mate is ±10000. */
const cpOf = (l: EngineLine) => (l.mate != null ? (l.mate > 0 ? 10000 : -10000) : (l.cp ?? 0));
const state = (cp: number | null) => (cp === null ? null : getEvalStateKey(cpToWinPct(cp)));

/** The facts, from the engine lines (null when there were none). Engine
 *  scores are for the side to move, as Stockfish and engine.ts report them. */
export function missFacts(fen: string, uci: string, after: EngineLine | null, before: EngineLine | null): PuzzleMiss | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const m = play(chess, uci);
  if (!m) return null;
  const motifs = moveMotifs(fen, m.san);
  const end = chess.isStalemate() ? "stalemate" : chess.isDraw() ? "draw" : null;

  let reply: PuzzleMiss["reply"] = null;
  let pv = after?.pv ?? [];
  if (pv[0]) {
    const r = play(new Chess(chess.fen()), pv[0]);
    if (r) reply = { uci: pv[0], san: r.san };
    else pv = [];
  }
  if (!reply && motifs?.allowsMate) {
    const r = new Chess(chess.fen()).move(motifs.allowsMate);
    reply = { uci: r.from + r.to + (r.promotion ?? ""), san: r.san };
    pv = [reply.uci];
  }
  const mate = !!reply?.san.endsWith("#");
  const mateIn = after?.mate != null && after.mate > 0 ? after.mate : mate ? 1 : null;

  const count = reply ? materialOverLine(fen, uci, pv) : null;
  const net = count ? count.won.reduce((s, p) => s + VALUE[p], 0) - count.lost.reduce((s, p) => s + VALUE[p], 0) : 0;
  const material = count && mateIn === null && count.lost.length && net < 0 ? { lost: count.lost, won: count.won } : null;
  // The line to replay: a short forced mate all the way, else the captures.
  const mateLine = mateIn !== null && mateIn * 2 - 1 <= MAX_LINE && pv.length >= mateIn * 2 - 1 ? pv.slice(0, mateIn * 2 - 1) : null;
  const line = !reply ? [] : mateLine ?? (count?.line.length ? count.line : [reply.uci]);

  const cpBefore = before ? cpOf(before) : null;
  const cpAfter = after ? -cpOf(after) : null;
  return {
    san: m.san,
    reply,
    line,
    mate,
    mate_in: mateIn,
    material,
    hangs: motifs?.hangs ?? [],
    eval_before: state(cpBefore),
    eval_after: state(cpAfter),
    cp_before: cpBefore,
    cp_after: cpAfter,
    end,
  };
}

const cache = new Map<string, PuzzleMiss>();
const inflight = new Map<string, Promise<PuzzleMiss | null>>();
let running = 0;

function remember(key: string, value: PuzzleMiss) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

/** Why `uci` fails in the puzzle position `fen`. Null for an illegal move.
 *  `quick` searches only the reply, on a shorter budget. */
export async function explainPuzzleMiss(fen: string, uci: string, opts: { quick?: boolean } = {}): Promise<PuzzleMiss | null> {
  const quick = !!opts.quick;
  const key = `${fen}|${uci}`;
  const hit = cache.get(`F|${key}`) ?? (quick ? cache.get(`Q|${key}`) : undefined);
  if (hit) return hit;
  const ck = `${quick ? "Q" : "F"}|${key}`;
  const pending = inflight.get(ck);
  if (pending) return pending;

  let fenAfter: string;
  try {
    const c = new Chess(fen);
    if (!play(c, uci)) return null;
    if (c.isGameOver()) return missFacts(fen, uci, null, null);
    fenAfter = c.fen();
  } catch {
    return null;
  }
  // Too many searches at once: the board facts alone, not cached.
  if (running >= MAX_RUNNING) return missFacts(fen, uci, null, null);

  const work = (async () => {
    running++;
    try {
      const reqs = [{ fen: fenAfter, n: 1 }];
      if (!quick) reqs.push({ fen, n: 1 });
      const lines = await coachLines(reqs, quick ? QUICK : FULL);
      const facts = missFacts(fen, uci, lines[0]?.[0] ?? null, quick ? null : lines[1]?.[0] ?? null);
      // Only a complete answer is worth keeping; a timed-out search may do
      // better next time.
      if (facts && lines[0]?.[0] && (quick || lines[1]?.[0])) remember(ck, facts);
      return facts;
    } finally {
      running--;
      inflight.delete(ck);
    }
  })();
  inflight.set(ck, work);
  return work;
}
