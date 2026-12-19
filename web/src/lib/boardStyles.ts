// Board themes and piece sets. The id lists mirror server/src/appearance.ts
// (boardStyles.test.ts keeps them, and the files under web/public, in step).
// Image boards live in /boards, their two-square swatches in /boards/thumbs,
// piece SVGs in /pieces/<set>/. Credits: THIRD_PARTY_NOTICES.md.

export const BOARD_THEMES = [
  'green', 'wood', 'blue', 'brown', 'purple', 'grey', 'olive', 'sand',
  'wood2', 'wood3', 'wood4', 'maple', 'maple2', 'marble', 'blue-marble',
  'metal', 'leather', 'canvas', 'green-plastic', 'newspaper',
] as const;
export type BoardTheme = (typeof BOARD_THEMES)[number];
export const DEFAULT_BOARD_THEME: BoardTheme = 'green';

export interface BoardThemeInfo {
  /** i18n key for the three original themes; the rest show `label` as-is,
   *  the way lichess names its boards. */
  labelKey?: string;
  label: string;
  light: string;
  dark: string;
  /** File in /boards for image boards; flat boards are drawn from the colours. */
  image?: string;
  /** Two-square swatch in /boards/thumbs (light left, dark right). */
  thumb?: string;
  /** Highlight overrides where the defaults below don't read well. */
  lastMove?: string;
  dest?: string;
  selected?: string;
  /** Coordinate text on light / dark squares; defaults to the other square's colour. */
  coordOnLight?: string;
  coordOnDark?: string;
  /** Text shadow for coordinates on busy textures. */
  coordShadow?: string;
}

const SHADOW_DARK = '0 0 2px rgba(0, 0, 0, 0.7)';
const SHADOW_LIGHT = '0 0 2px rgba(255, 255, 255, 0.8)';

export const BOARD_THEME_INFO: Record<BoardTheme, BoardThemeInfo> = {
  green: { labelKey: 'settings.boardGreen', label: 'Green', light: '#eeeed2', dark: '#769656' },
  wood: { labelKey: 'settings.boardWood', label: 'Wood', light: '#f0d9b5', dark: '#b58863' },
  blue: { labelKey: 'settings.boardBlue', label: 'Blue', light: '#dee3e6', dark: '#788a94' },
  brown: { label: 'Brown', light: '#edd6b0', dark: '#b88762' },
  purple: { label: 'Purple', light: '#efefef', dark: '#8877b7' },
  grey: { label: 'Grey', light: '#e3e3e3', dark: '#9b9b9b' },
  olive: { label: 'Olive', light: '#e8e9d0', dark: '#8f9a5b' },
  sand: { label: 'Sand', light: '#ececec', dark: '#c1c18e', coordOnLight: '#8c8c58', coordOnDark: '#5f5f3c' },
  wood2: { label: 'Wood 2', light: '#977c4e', dark: '#785f30', image: 'wood2.jpg', thumb: 'wood2.jpg',
    coordOnLight: '#f3e6c8', coordOnDark: '#f3e6c8', coordShadow: SHADOW_DARK, dest: 'rgba(0, 0, 0, 0.35)',
    lastMove: 'rgba(255, 235, 59, 0.55)' },
  wood3: { label: 'Wood 3', light: '#b9ac9b', dark: '#815e38', image: 'wood3.jpg', thumb: 'wood3.jpg' },
  wood4: { label: 'Wood 4', light: '#bf9e69', dark: '#865a35', image: 'wood4.jpg', thumb: 'wood4.jpg' },
  maple: { label: 'Maple', light: '#dfbe91', dark: '#b46f3c', image: 'maple.jpg', thumb: 'maple.jpg' },
  maple2: { label: 'Maple 2', light: '#e0c69d', dark: '#ad785e', image: 'maple2.jpg', thumb: 'maple2.jpg' },
  marble: { label: 'Marble', light: '#7e9680', dark: '#617861', image: 'marble.jpg', thumb: 'marble.jpg',
    coordOnLight: '#eef3ee', coordOnDark: '#eef3ee', coordShadow: SHADOW_DARK, dest: 'rgba(0, 0, 0, 0.35)', selected: 'rgba(255, 255, 255, 0.3)' },
  'blue-marble': { label: 'Blue marble', light: '#e4e2db', dark: '#97a0ab', image: 'blue-marble.jpg', thumb: 'blue-marble.jpg',
    coordOnLight: '#5f6b78', coordOnDark: '#f4f2ec' },
  metal: { label: 'Metal', light: '#b1b1b1', dark: '#777777', image: 'metal.jpg', thumb: 'metal.jpg',
    coordOnLight: '#333333', coordOnDark: '#f2f2f2', dest: 'rgba(0, 0, 0, 0.35)' },
  leather: { label: 'Leather', light: '#cdcdc5', dark: '#bf8b13', image: 'leather.jpg', thumb: 'leather.jpg',
    coordOnLight: '#7a5a10', coordOnDark: '#ffffff', coordShadow: SHADOW_DARK, lastMove: 'rgba(120, 220, 60, 0.5)' },
  canvas: { label: 'Canvas', light: '#cacdde', dark: '#72829c', image: 'canvas.jpg', thumb: 'canvas.jpg',
    coordOnLight: '#4b5a72' },
  'green-plastic': { label: 'Green plastic', light: '#f1f5b3', dark: '#58945d', image: 'green-plastic.png', thumb: 'green-plastic.png',
    lastMove: 'rgba(255, 150, 0, 0.45)' },
  newspaper: { label: 'Newspaper', light: '#dcdcdc', dark: '#c9c9c9', image: 'newspaper.svg',
    coordOnLight: '#333333', coordOnDark: '#333333', coordShadow: SHADOW_LIGHT, dest: 'rgba(0, 0, 0, 0.4)', selected: 'rgba(0, 0, 0, 0.2)' },
};

export const PIECE_SETS = [
  'cburnett', 'merida', 'staunty', 'cardinal', 'tatiana', 'maestro', 'fresca',
  'gioco', 'dubrovny', 'icpieces', 'california', 'caliente', 'chessnut',
  'cooke', 'celtic', 'fantasy', 'spatial', 'mpchess', 'firi', 'kiwen-suwi',
  'rhosgfx', 'anarcandy', 'horsey', 'chessboart', 'pirouetti', 'letter',
  'shapes', 'pixel', 'xkcd',
] as const;
export type PieceSet = (typeof PIECE_SETS)[number];
/** Bundled with chessground's CSS, so it needs no extra stylesheet. */
export const DEFAULT_PIECE_SET: PieceSet = 'cburnett';

export const PIECE_SET_LABELS: Record<PieceSet, string> = {
  cburnett: 'Cburnett', merida: 'Merida', staunty: 'Staunty', cardinal: 'Cardinal',
  tatiana: 'Tatiana', maestro: 'Maestro', fresca: 'Fresca', gioco: 'Gioco',
  dubrovny: 'Dubrovny', icpieces: 'ICpieces', california: 'California',
  caliente: 'Caliente', chessnut: 'Chessnut', cooke: 'Cooke', celtic: 'Celtic',
  fantasy: 'Fantasy', spatial: 'Spatial', mpchess: 'MPChess', firi: 'Firi',
  'kiwen-suwi': 'Kiwen-suwi', rhosgfx: 'RhosGFX', anarcandy: 'Anarcandy',
  horsey: 'Horsey', chessboart: 'ChessboArt', pirouetti: 'Pirouetti',
  letter: 'Letter', shapes: 'Shapes', pixel: 'Pixel', xkcd: 'xkcd',
};

export const PIECE_FILES = ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK'] as const;
export type PieceFile = (typeof PIECE_FILES)[number];
const ROLE: Record<string, string> = { P: 'pawn', N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };

export const pieceUrl = (set: PieceSet, piece: PieceFile) => `/pieces/${set}/${piece}.svg`;
export const boardImageUrl = (file: string) => `/boards/${file}`;
export const boardThumbUrl = (file: string) => `/boards/thumbs/${file}`;

export function toBoardTheme(v: string | null | undefined): BoardTheme {
  return (BOARD_THEMES as readonly string[]).includes(v ?? '') ? v as BoardTheme : DEFAULT_BOARD_THEME;
}

export function toPieceSet(v: string | null | undefined): PieceSet {
  return (PIECE_SETS as readonly string[]).includes(v ?? '') ? v as PieceSet : DEFAULT_PIECE_SET;
}

/** One 2×2 tile of a flat board, repeated at 25% × 25% into an 8×8 board. */
export function checkerImage(light: string, dark: string) {
  const enc = (c: string) => c.replace('#', '%23');
  return `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 2 2' shape-rendering='crispEdges'>`
    + `<rect width='2' height='2' fill='${enc(light)}'/><rect x='1' width='1' height='1' fill='${enc(dark)}'/>`
    + `<rect y='1' width='1' height='1' fill='${enc(dark)}'/></svg>")`;
}

/** The CSS variables index.css reads for a board theme. */
export function boardThemeVars(theme: BoardTheme): Record<string, string> {
  const b = BOARD_THEME_INFO[theme];
  const vars: Record<string, string> = {
    '--board-image': b.image ? `url("${boardImageUrl(b.image)}")` : checkerImage(b.light, b.dark),
    '--board-size': b.image ? '100% 100%' : '25% 25%',
    '--coord-on-light': b.coordOnLight ?? b.dark,
    '--coord-on-dark': b.coordOnDark ?? b.light,
    '--coord-shadow': b.coordShadow ?? 'none',
  };
  if (b.lastMove) vars['--hl-last'] = b.lastMove;
  if (b.dest) vars['--hl-dest'] = b.dest;
  if (b.selected) vars['--hl-selected'] = b.selected;
  return vars;
}

const VAR_NAMES = ['--board-image', '--board-size', '--coord-on-light', '--coord-on-dark', '--coord-shadow', '--hl-last', '--hl-dest', '--hl-selected'];

/** Paints every board in the app: the variables go on <html>. */
export function applyBoardTheme(value: string | null | undefined, root: HTMLElement = document.documentElement) {
  const vars = boardThemeVars(toBoardTheme(value));
  for (const name of VAR_NAMES) {
    if (vars[name]) root.style.setProperty(name, vars[name]);
    else root.style.removeProperty(name);
  }
}

/** Swaps the piece images with one generated stylesheet; the default set
 *  needs none because chessground's own CSS already draws it. */
export function applyPieceSet(value: string | null | undefined, doc: Document = document) {
  const set = toPieceSet(value);
  let el = doc.getElementById('piece-set-css');
  if (set === DEFAULT_PIECE_SET) { el?.remove(); return; }
  if (!el) {
    el = doc.createElement('style');
    el.id = 'piece-set-css';
    doc.head.appendChild(el);
  }
  // `html` outranks chessground's `.cg-wrap piece.pawn.white` whatever the
  // stylesheet order (Vite's dev server appends its styles later).
  el.textContent = PIECE_FILES.map((p) =>
    `html .cg-wrap piece.${ROLE[p[1]!]}.${p[0] === 'w' ? 'white' : 'black'}{background-image:url("${pieceUrl(set, p)}")}`,
  ).join('\n');
}
