// Board themes and piece sets a profile can pick. web/src/lib/boardStyles.ts
// mirrors both lists with the colours and labels; a test keeps the two lists
// and the files in web/public in step, so a missing asset fails CI.
export const BOARD_THEMES = [
  // Flat colours
  'green', 'wood', 'blue', 'brown', 'purple', 'grey', 'olive', 'sand',
  // Images
  'wood2', 'wood3', 'wood4', 'maple', 'maple2', 'marble', 'blue-marble',
  'metal', 'leather', 'canvas', 'green-plastic', 'newspaper',
] as const;
export type BoardTheme = (typeof BOARD_THEMES)[number];
export const DEFAULT_BOARD_THEME: BoardTheme = 'green';

export const PIECE_SETS = [
  'cburnett', 'merida', 'staunty', 'cardinal', 'tatiana', 'maestro', 'fresca',
  'gioco', 'dubrovny', 'icpieces', 'california', 'caliente', 'chessnut',
  'cooke', 'celtic', 'fantasy', 'spatial', 'mpchess', 'firi', 'kiwen-suwi',
  'rhosgfx', 'anarcandy', 'horsey', 'chessboart', 'pirouetti', 'letter',
  'shapes', 'pixel', 'xkcd',
] as const;
export type PieceSet = (typeof PIECE_SETS)[number];
export const DEFAULT_PIECE_SET: PieceSet = 'cburnett';
