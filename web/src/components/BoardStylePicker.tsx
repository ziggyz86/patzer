// Board theme and piece set pickers for Settings. Loaded lazily; every preview
// is a tiny CSS board with lazily loaded piece images, so the choices cost a
// few kilobytes each and nothing until Settings opens.
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Check } from 'lucide-react';
import {
  BOARD_THEMES, BOARD_THEME_INFO, PIECE_SETS, PIECE_SET_LABELS, boardImageUrl, boardThumbUrl, pieceUrl,
  type BoardTheme, type PieceFile, type PieceSet,
} from '../lib/boardStyles';

/** Background for one preview square: the theme's colour or its swatch half.
 *  Image boards without a swatch paint the whole preview instead. */
function squareStyle(theme: BoardTheme, dark: boolean): CSSProperties | undefined {
  const b = BOARD_THEME_INFO[theme];
  if (b.thumb) {
    return { backgroundImage: `url("${boardThumbUrl(b.thumb)}")`, backgroundSize: '200% 100%', backgroundPosition: dark ? '100% 0' : '0 0' };
  }
  return b.image ? undefined : { background: dark ? b.dark : b.light };
}

function MiniBoard({ theme, pieceSet, size, pieces, marks = {} }: {
  theme: BoardTheme;
  pieceSet: PieceSet;
  size: number;
  pieces: Record<number, PieceFile>;
  marks?: Record<number, 'last' | 'dest'>;
}) {
  const b = BOARD_THEME_INFO[theme];
  return (
    <div className="grid aspect-square w-full overflow-hidden rounded-md shadow-inner" aria-hidden
      style={{
        gridTemplateColumns: `repeat(${size}, 1fr)`,
        // The top-left corner of an 8×8 board image.
        ...(b.image && !b.thumb ? { backgroundImage: `url("${boardImageUrl(b.image)}")`, backgroundSize: `${800 / size}%` } : {}),
      }}>
      {Array.from({ length: size * size }, (_, i) => {
        const x = i % size; const y = Math.floor(i / size);
        const piece = pieces[i];
        const mark = marks[i];
        return (
          <div key={i} className="relative" style={squareStyle(theme, (x + y) % 2 === 1)}>
            {mark === 'last' && <div className="absolute inset-0" style={{ background: b.lastMove ?? 'rgba(255, 235, 59, 0.40)' }} />}
            {mark === 'dest' && <div className="absolute inset-0" style={{ background: `radial-gradient(${b.dest ?? 'rgba(20, 85, 30, 0.5)'} 22%, transparent 0)` }} />}
            {piece && <img src={pieceUrl(pieceSet, piece)} alt="" loading="lazy" decoding="async" draggable={false} className="absolute inset-0 h-full w-full" />}
          </div>
        );
      })}
    </div>
  );
}

function Option({ selected, label, onPick, children }: { selected: boolean; label: string; onPick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected} title={label}
      className={`relative min-w-0 rounded-lg border p-1.5 text-[11px] font-medium transition-all
        ${selected ? 'border-ink-900 ring-2 ring-accent-500/30 dark:border-cream' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'}`}>
      {children}
      {selected && (
        <div className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent-500 text-white shadow">
          <Check className="h-2.5 w-2.5" />
        </div>
      )}
      <div className="mt-1 truncate">{label}</div>
    </button>
  );
}

// 4×4 corner of a game: a knight that just moved, one of its next squares.
const BOARD_PREVIEW_PIECES: Record<number, PieceFile> = { 1: 'bQ', 6: 'bP', 9: 'wN', 14: 'wK' };
const BOARD_PREVIEW_MARKS: Record<number, 'last' | 'dest'> = { 9: 'last', 15: 'last', 2: 'dest' };
const SET_PREVIEW_PIECES: Record<number, PieceFile> = { 0: 'wK', 1: 'bQ', 2: 'bN', 3: 'wP' };

export default function BoardStylePicker({ boardTheme, pieceSet, onBoardTheme, onPieceSet }: {
  boardTheme: BoardTheme;
  pieceSet: PieceSet;
  onBoardTheme: (t: BoardTheme) => void;
  onPieceSet: (s: PieceSet) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <label className="label mb-2 block">{t('settings.boardTheme')}</label>
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 lg:grid-cols-7">
          {BOARD_THEMES.map((th) => {
            const b = BOARD_THEME_INFO[th];
            return (
              <Option key={th} selected={boardTheme === th} label={b.labelKey ? t(b.labelKey) : b.label} onPick={() => onBoardTheme(th)}>
                <MiniBoard theme={th} pieceSet={pieceSet} size={4} pieces={BOARD_PREVIEW_PIECES} marks={BOARD_PREVIEW_MARKS} />
              </Option>
            );
          })}
        </div>
      </div>
      <div>
        <label className="label mb-2 block">{t('settings.pieceSet', { defaultValue: 'Piece set' })}</label>
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 lg:grid-cols-7">
          {PIECE_SETS.map((s) => (
            <Option key={s} selected={pieceSet === s} label={PIECE_SET_LABELS[s]} onPick={() => onPieceSet(s)}>
              <MiniBoard theme={boardTheme} pieceSet={s} size={2} pieces={SET_PREVIEW_PIECES} />
            </Option>
          ))}
        </div>
      </div>
    </>
  );
}
