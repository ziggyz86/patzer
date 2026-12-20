import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { coachMissRequest, frameMarks, missFrames, missSentences, puzzleMateIn, sanOf, type PuzzleMiss } from './puzzleMiss';
import type { TacticsPuzzle } from './tactics';

// Lichess puzzle saPhZ: Black plays Re7, White Rd8+, Black Re8 — and Rxe8#.
const mateInTwo: TacticsPuzzle = {
  id: 'saPhZ', fen: '4r1k1/4Bppp/4p3/1n6/4nP2/8/1PP3PP/3R1RK1 b - - 0 24', moves: ['e8e7', 'd1d8', 'e7e8', 'd8e8'], rating: 400, themes: ['mate'],
};
// 1.e4 e5 2.Qh5 Nc6 — White to move.
const QH5 = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3';

const base: PuzzleMiss = {
  san: 'Qxe5+', reply: { uci: 'c6e5', san: 'Nxe5' }, line: ['c6e5', 'f1c4'], mate: false, mate_in: null,
  material: null, hangs: [], eval_before: null, eval_after: null, cp_before: null, cp_after: null, end: null,
};
const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts) as string;

beforeAll(async () => { await i18n.changeLanguage('en'); });

describe('the boards of a wrong try', () => {
  it('has your move, then each move of the refutation, with its SAN', () => {
    const f = missFrames(QH5, 'h5e5', ['c6e5', 'f1c4']);
    expect(f.map((x) => x.san)).toEqual(['Qxe5+', 'Nxe5', 'Bc4']);
    expect(f[0]!.lastMove).toEqual(['h5', 'e5']);
    expect(f[1]!.turn).toBe('white');
  });

  it('stops at a move that won\'t play', () => {
    expect(missFrames(QH5, 'h5e5', ['a1a8']).length).toBe(1);
    expect(sanOf(QH5, 'a1a8')).toBe('a1a8');
  });

  it('marks your move in red, the opponent\'s answer with a red arrow', () => {
    const [mine, theirs, yoursAgain] = missFrames(QH5, 'h5e5', ['c6e5', 'f1c4']);
    expect(frameMarks(mine!, true, 'white')).toEqual({ squares: { h5: 'puzzle-miss', e5: 'puzzle-miss' }, arrows: [] });
    expect(frameMarks(theirs!, false, 'white')).toEqual({ squares: { c6: 'puzzle-refute', e5: 'puzzle-refute' }, arrows: [{ orig: 'c6', dest: 'e5', brush: 'red' }] });
    expect(frameMarks(yoursAgain!, false, 'white').arrows[0]!.brush).toBe('paleGrey');
  });
});

describe('puzzleMateIn', () => {
  it('counts your moves to the mate at the end of the line', () => {
    expect(puzzleMateIn(mateInTwo, 1)).toBe(2);
    expect(puzzleMateIn(mateInTwo, 3)).toBe(1);
  });

  it('is null when the line doesn\'t mate', () => {
    expect(puzzleMateIn({ ...mateInTwo, moves: ['e8e7', 'd1d8'] }, 1)).toBeNull();
  });
});

describe('missSentences — only what the facts say', () => {
  it('names the piece you lose and what you got for it, and the swing', () => {
    const s = missSentences({ ...base, material: { lost: ['q'], won: ['p'] }, eval_before: 'equal', eval_after: 'losing' }, t, 'white', null);
    expect(s).toEqual([
      'After Qxe5+, Black plays Nxe5 and wins your queen for a pawn.',
      'Before your move you were about level; after it you are losing.',
    ]);
  });

  it('a piece for nothing, several of a kind', () => {
    expect(missSentences({ ...base, material: { lost: ['r', 'p', 'p'], won: [] } }, t, 'black', null)[0])
      .toBe('After Qxe5+, White plays Nxe5 and wins your rook and 2 pawns.');
  });

  it('checkmate first, and no swing next to it', () => {
    expect(missSentences({ ...base, reply: { uci: 'h5f7', san: 'Qxf7#' }, mate: true, mate_in: 1, eval_before: 'equal', eval_after: 'losing' }, t, 'black', null))
      .toEqual(['After Qxe5+, White plays Qxf7# – checkmate.']);
    expect(missSentences({ ...base, mate_in: 3 }, t, 'white', null)[0]).toBe('After Qxe5+, Black plays Nxe5 and can force checkmate in 3 moves.');
  });

  it('just the reply when nothing is lost; the puzzle\'s mate it missed', () => {
    expect(missSentences(base, t, 'white', 2)).toEqual([
      'After Qxe5+, Black’s best answer is Nxe5.',
      'You can force checkmate here in 2 moves – look again.',
    ]);
    expect(missSentences(base, t, 'white', 1, true)[1]).toBe('The puzzle’s move was checkmate in one.');
  });

  it('without an engine: the piece left unprotected, or nothing made up', () => {
    expect(missSentences({ ...base, reply: null, line: [], hangs: [{ type: 'q', square: 'e5' }] }, t, 'white', null))
      .toEqual(['Qxe5+ leaves your queen on e5 unprotected.']);
    expect(missSentences({ ...base, reply: null, line: [] }, t, 'white', null)).toEqual(['That’s not the move here – try again.']);
  });

  it('stalemate', () => {
    expect(missSentences({ ...base, reply: null, end: 'stalemate', eval_before: 'winning', eval_after: 'equal' }, t, 'white', null))
      .toEqual(['Qxe5+ is stalemate – the game ends in a draw.']);
  });
});

describe('coachMissRequest', () => {
  it('asks /explain about your move, with the puzzle\'s move as the better one, evals for White', () => {
    const r = coachMissRequest(mateInTwo, 1, { ...base, san: 'Rd7', cp_before: 10000, cp_after: -50, mate_in: null });
    expect(r.url).toBe('/api/coach/explain');
    expect(r.body).toMatchObject({
      player: 'White', played_san: 'Rd7', best_san: 'Rd8+', classification: 'blunder',
      eval_before_cp: 10000, eval_after_cp: -50, pv_san: ['Rd8+', 'Re8', 'Rxe8#'], user_perspective: true,
    });
  });
});
