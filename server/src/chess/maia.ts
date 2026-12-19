// Maia: bots that play like people rather than like a weakened engine.
//
// Maia (CSSLab, GPL-3) is a set of lc0 networks, each trained on Lichess games
// of one rating band to predict the move a player at that rating would make.
// It is played the way its authors play it: one network evaluation per move
// (`go nodes 1`), no search. Searching makes it stronger and less human.
// Hints, the blunder warning and post-game review stay on full-strength
// Stockfish; only the bot's own moves come from Maia.
//
// Optional: the Docker image ships lc0 and the weights under /opt/maia. Where
// either is missing (a dev checkout, nix, CI) the Maia bots are not offered.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { StockfishEngine } from './stockfish.js';
import type { Difficulty, MaiaDifficulty } from '../types.js';

export const MAIA_LEVELS = [1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900] as const;

/** The rating of a Maia difficulty key (`maia-1500` → 1500), else null. */
export function maiaLevel(difficulty: string): number | null {
  const m = /^maia-(\d{4})$/.exec(difficulty);
  if (!m) return null;
  const level = Number(m[1]);
  return (MAIA_LEVELS as readonly number[]).includes(level) ? level : null;
}

export function isMaiaDifficulty(difficulty: string): difficulty is MaiaDifficulty {
  return maiaLevel(difficulty) !== null;
}

export function maiaWeightsPath(level: number, dir: string = config.maiaWeightsDir): string {
  return join(dir, `maia-${level}.pb.gz`);
}

/** Ratings that can be played here: those with weights, and none without lc0. */
export function availableMaiaLevels(
  paths: { lc0: string; weightsDir: string } = { lc0: config.maiaLc0Path, weightsDir: config.maiaWeightsDir },
): number[] {
  if (!existsSync(paths.lc0)) return [];
  return MAIA_LEVELS.filter((level) => existsSync(maiaWeightsPath(level, paths.weightsDir)));
}

/**
 * lc0 flags for Maia. One search thread, like the Stockfish bots, and a small
 * NN cache: at one evaluation per move the default two-million-entry cache is
 * pure overhead for a process that lives for one game. No `--backend`, so lc0
 * takes the best one it was built with (Eigen in the Docker image).
 */
export function maiaArgs(weightsPath: string): string[] {
  return [`--weights=${weightsPath}`, '--threads=1', '--nncache=20000'];
}

export function createMaiaEngine(level: number): StockfishEngine {
  return new StockfishEngine({
    path: config.maiaLc0Path,
    args: maiaArgs(maiaWeightsPath(level)),
    label: 'lc0',
  });
}

/** The opponent's name on a saved bot game. */
export function botOpponentName(difficulty: Difficulty): string {
  const level = maiaLevel(difficulty);
  return level !== null ? `Maia ${level}` : `Stockfish (${difficulty})`;
}

/**
 * How long Maia should seem to think. It answers in milliseconds, which feels
 * nothing like a person. Roughly 1/250 of the starting clock (bullet 0.25 s,
 * blitz 1.2 s, rapid 2.4 s), 1.5 s untimed, jittered by ±50 %, never over 3 s
 * and never more than 3 % of the bot's remaining time, so it can't flag itself.
 */
export function maiaMoveDelayMs(
  timeControl: { initial: number; increment: number } | null,
  remainingMs: number,
  random: () => number = Math.random,
): number {
  const mean = timeControl ? Math.min(2_500, timeControl.initial / 250 + timeControl.increment / 2) : 1_500;
  const jittered = mean * (0.5 + random());
  const clockCap = Number.isFinite(remainingMs) ? Math.max(0, remainingMs) * 0.03 : Infinity;
  return Math.round(Math.min(jittered, 3_000, clockCap));
}
