import { useEffect, useRef, useState } from 'react';
import { Chessground } from 'chessground';
import type { Api as CgApi } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { Key, Color } from 'chessground/types';
import { Chess } from 'chess.js';
import { captureWeight, detectCapture } from '../lib/captureFx';
import { Check } from 'lucide-react';

interface Props {
  fen: string;
  orientation?: 'white' | 'black';
  movable?: boolean;
  turnColor?: Color;
  onMove?: (uci: string) => void;
  lastMove?: [Key, Key];
  arrows?: { orig: Key; dest: Key; brush?: string }[];
  size?: number;
  /** Bump to force the board to re-sync to the current `fen` prop (e.g. after
   *  a rolled-back blunder warning, or after the server rejects a move). */
  resetKey?: number;
  /** Extra CSS classes per square (e.g. the puzzle trainer's red wrong move). */
  squareClasses?: Record<string, string>;
  /** Slide the next position change in. Off by default (see the mount config);
   *  ignored when the user prefers reduced motion. */
  animate?: boolean;
  /** The losing king tips over and stays down (a won game). Skipped when the
   *  user prefers reduced motion. */
  toppleKing?: 'white' | 'black';
  /** A ✓ badge that pops onto a square's corner (a solved puzzle's last move). */
  solvedSquare?: string;
}

export type PieceLetter = 'q' | 'r' | 'b' | 'n';

export default function ChessBoard({
  fen, orientation = 'white', movable = false, turnColor, onMove,
  lastMove, arrows, size, resetKey, squareClasses, animate = false, toppleKing, solvedSquare,
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<CgApi | null>(null);
  const [promotion, setPromotion] = useState<{ from: string; to: string; color: 'white' | 'black' } | null>(null);
  // Capture bursts on screen; each removes itself when its animation is done.
  const [bursts, setBursts] = useState<{ id: number; square: string; weight: 1 | 2 | 3 | 4 }[]>([]);
  const [shake, setShake] = useState(0);
  const prevFenRef = useRef(fen);
  const burstId = useRef(0);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)); };

  // chessground's events.after closure is fixed at mount, so without these
  // refs `needsPromotion` would see the start FEN every move — a pawn pushing
  // to the 8th rank then looks like a non-promotion move, gets sent as a bare
  // 4-char UCI, and the server rejects it as illegal.
  const fenRef = useRef(fen);
  const onMoveRef = useRef(onMove);
  const turnColorRef = useRef(turnColor);
  fenRef.current = fen;
  onMoveRef.current = onMove;
  turnColorRef.current = turnColor;

  // chessground caches the board's position on screen and only refreshes it on
  // window resize/scroll. Anything that moves the board *without* a resize
  // leaves that cache stale, and from then on every click is mapped to the
  // wrong square — the piece under the cursor never gets selected and the
  // board looks dead. Playing Black in a PvP game hit this every single time:
  // the board mounts while the opponent is still connecting (the "waiting for
  // them to come back" banner is on screen), the banner disappears the moment
  // they arrive, the board slides up by its height, and Black can't move a
  // piece for the rest of the game. A refresh "fixed" it, which is why it
  // looked like a flaky socket.
  const rectRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  function measure() {
    const r = ref.current!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  function syncBounds() {
    if (!ref.current || !apiRef.current) return;
    const now = measure();
    const prev = rectRef.current;
    if (prev
      && Math.abs(prev.x - now.x) < 0.5 && Math.abs(prev.y - now.y) < 0.5
      && Math.abs(prev.w - now.w) < 0.5 && Math.abs(prev.h - now.h) < 0.5) return;
    rectRef.current = now;
    if (prev) apiRef.current.redrawAll();
  }

  function handleAfter(orig: Key, dest: Key) {
    if (needsPromotion(fenRef.current, orig, dest)) {
      // Show our picker instead of auto-promoting
      setPromotion({ from: orig, to: dest, color: turnColorRef.current ?? 'white' });
      // Don't call onMove yet — wait for piece pick
      return;
    }
    onMoveRef.current?.(orig + dest);
  }

  // Mount chessground once
  useEffect(() => {
    if (!ref.current) return;
    const config: Config = {
      fen,
      orientation,
      turnColor,
      coordinates: true,
      // Moves slide (chessground eases in and out); set per sync below.
      animation: { enabled: !reducedMotion(), duration: reducedMotion() ? 0 : SLIDE_MS },
      highlight: { lastMove: true, check: true },
      movable: {
        ...(movable
          ? { color: turnColor, free: false, dests: legalDests(fen), showDests: true }
          : { free: false }),
        // Must be installed regardless of `movable` at mount time — chessground
        // deep-merges `set()` calls, so if the board first mounts while it
        // isn't the player's turn (e.g. playing Black), `events` would
        // otherwise stay `{}` for the life of the board and every drop would
        // be silently swallowed (#3). Harmless when it isn't your turn:
        // chessground only fires `after` for moves it already permitted via
        // `movable.dests`/`movable.color`.
        events: { after: handleAfter },
      },
      // Premoves: chessground queues a move while it's the opponent's turn and
      // auto-plays it (firing `movable.events.after`) when the opponent's move
      // arrives via the next `set()`. Free win for blitz/bullet — the CSS
      // for premove-dest squares was already in place but the config wasn't.
      premovable: { enabled: true, showDests: true, castle: true },
      drawable: { enabled: true, defaultSnapToValidMove: true },
    };
    apiRef.current = Chessground(ref.current, config);
    rectRef.current = measure();
    // Size changes (a collapsing sidebar, a phone rotating) don't reach
    // chessground on their own either — `syncBounds` is cheap, so just call it.
    const ro = new ResizeObserver(() => syncBounds());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      apiRef.current?.destroy();
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Compare by value: the page builds a fresh `lastMove`/`arrows` array every
  // render, and during a timed game it renders ten times a second for the
  // clock. Keyed on identity, every tick re-`set()` the board to the last
  // position the server confirmed — a piece you had just dropped jumped back
  // to its square until the server answered, a drag in progress was reset,
  // and drawn arrows vanished. On bullet that read as input lag.
  const lastMoveKey = lastMove ? lastMove.join('') : '';
  const arrowsKey = arrows ? arrows.map((a) => `${a.orig}${a.dest}${a.brush ?? ''}`).join(',') : '';
  const squaresKey = squareClasses ? Object.entries(squareClasses).map(([k, v]) => `${k}:${v}`).join(',') : '';

  // Sync on prop changes (also when resetKey bumps — used to roll back illegal/cancelled moves)
  useEffect(() => {
    if (!apiRef.current) return;
    const still = reducedMotion();
    // `animate` asks for a slower, easier-to-follow slide (the puzzle refutation).
    const slideMs = still ? 0 : animate ? 320 : SLIDE_MS;
    const capture = still ? null : detectCapture(prevFenRef.current, fen, lastMove);
    prevFenRef.current = fen;
    if (capture) {
      // Burst when the piece lands, not when it sets off.
      const id = ++burstId.current;
      const weight = captureWeight(capture.piece);
      later(() => {
        setBursts((b) => [...b, { id, square: capture.square, weight }]);
        if (weight === 4) setShake(id);
        later(() => setBursts((b) => b.filter((x) => x.id !== id)), 900);
      }, Math.max(0, slideMs - 40));
    }
    apiRef.current.set({
      animation: { enabled: slideMs > 0, duration: slideMs },
      highlight: { custom: new Map(Object.entries(squareClasses ?? {}) as [Key, string][]) },
      fen,
      orientation,
      turnColor,
      lastMove,
      movable: {
        ...(movable
          ? { color: turnColor, free: false, dests: legalDests(fen), showDests: true }
          : { free: false }),
        events: { after: handleAfter },
      },
    });
    if (arrows && arrows.length) {
      apiRef.current.setShapes(arrows.map((a) => ({ orig: a.orig, dest: a.dest, brush: a.brush ?? 'green' })));
    } else {
      apiRef.current.setShapes([]);
    }
    syncBounds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, orientation, turnColor, lastMoveKey, movable, arrowsKey, resetKey, squaresKey, animate]);

  // The toppled king: a class on chessground's own <piece>, put back whenever
  // chessground redraws (a resize rebuilds the board). Its translate is copied
  // into --cg-t so the CSS animation can add the fall after it; see
  // .cg-topple in index.css.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const color = toppleKing && !reducedMotion() ? toppleKing : null;
    const apply = () => {
      root.querySelectorAll<HTMLElement>('piece.cg-topple').forEach((el) => {
        if (!color || !el.classList.contains(color) || !el.classList.contains('king')) el.classList.remove('cg-topple');
      });
      if (!color) return;
      const king = root.querySelector<HTMLElement>(`cg-board piece.king.${color}:not(.ghost)`);
      if (!king) return;
      // Writing --cg-t changes the style attribute too; compare first so the observer settles.
      if (king.style.getPropertyValue('--cg-t') !== king.style.transform) king.style.setProperty('--cg-t', king.style.transform);
      if (!king.classList.contains('cg-topple')) king.classList.add('cg-topple');
    };
    apply();
    if (!color) return;
    const mo = new MutationObserver(apply);
    mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
    return () => mo.disconnect();
  }, [toppleKing]);

  function pickPromotion(piece: PieceLetter) {
    if (!promotion) return;
    onMove?.(promotion.from + promotion.to + piece);
    setPromotion(null);
  }
  function cancelPromotion() {
    if (!promotion) return;
    setPromotion(null);
    // Roll back the chessground visual to the current fen (the piece was moved client-side)
    apiRef.current?.set({ fen });
  }

  const style: React.CSSProperties = size != null
    ? { width: size, height: size }
    : { width: '100%', aspectRatio: '1 / 1' };

  return (
    <div className="relative" dir="ltr">
      {/* The shake goes on a wrapper: chessground owns the classes of its own
          element (cg-wrap, orientation…), and React setting className there
          wiped them, leaving a blank board after a queen capture. */}
      <div className={shake ? 'capture-shake' : undefined} onAnimationEnd={(e) => { if (e.animationName === 'cap-shake') setShake(0); }}>
        <div ref={ref} style={style} />
      </div>
      {solvedSquare && (
        <div className="pointer-events-none absolute left-0 top-0" style={style} aria-hidden="true">
          <div className="square-badge" style={squareAt(solvedSquare, orientation)}>
            <span className="square-badge-solved"><Check strokeWidth={4} className="h-[68%] w-[68%]" /></span>
          </div>
        </div>
      )}
      {bursts.length > 0 && (
        <div className="pointer-events-none absolute left-0 top-0" style={style} aria-hidden="true">
          {bursts.map((b) => <CaptureBurst key={b.id} square={b.square} weight={b.weight} orientation={orientation} />)}
        </div>
      )}
      {promotion && (
        <PromotionPicker
          color={promotion.color}
          square={promotion.to}
          orientation={orientation}
          onPick={pickPromotion}
          onCancel={cancelPromotion}
        />
      )}
    </div>
  );
}

const SLIDE_MS = 240;
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

/** Flash, ring and sparks on a captured piece's square; bigger for bigger pieces. */
function squareAt(square: string, orientation: 'white' | 'black'): React.CSSProperties {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const col = orientation === 'white' ? file : 7 - file;
  const row = orientation === 'white' ? 7 - rank : rank;
  return { left: `${col * 12.5}%`, top: `${row * 12.5}%` };
}

function CaptureBurst({ square, weight, orientation }: { square: string; weight: 1 | 2 | 3 | 4; orientation: 'white' | 'black' }) {
  const sparks = 4 + weight * 2;
  return (
    <div className={`capture-burst capture-w${weight}`} style={squareAt(square, orientation)}>
      <span className="capture-flash" />
      <span className="capture-ring" />
      {weight >= 3 && <span className="capture-ring capture-ring-late" />}
      {Array.from({ length: sparks }, (_, i) => (
        <span key={i} className="capture-spark" style={{ '--a': `${(360 / sparks) * i + (i % 2 ? 8 : -8)}deg` } as React.CSSProperties} />
      ))}
    </div>
  );
}

export function PromotionPicker({ color, square, orientation, onPick, onCancel }:
  { color: 'white' | 'black'; square: string; orientation: 'white' | 'black'; onPick: (p: PieceLetter) => void; onCancel: () => void }) {
  const file = square.charCodeAt(0) - 97;
  const rank = parseInt(square[1]!, 10) - 1;
  const flip = orientation === 'black';
  const colPct = (flip ? 7 - file : file) * 12.5;
  // rowPct = % from the board's top edge to the destination square's top edge.
  const rowPct = (flip ? rank : 7 - rank) * 12.5;
  // Place below when the destination is in the top half of the displayed board,
  // above when in the bottom half — keeps the picker on-screen either way.
  const placeAbove = rowPct >= 50;
  const posStyle: React.CSSProperties = placeAbove
    ? { bottom: `calc(${100 - rowPct}% + 6px)` }
    : { top: `calc(${rowPct + 12.5}% + 6px)` };
  const pieces: PieceLetter[] = ['q', 'r', 'b', 'n'];
  const symbols: Record<PieceLetter, Record<'white' | 'black', string>> = {
    q: { white: '♕', black: '♛' },
    r: { white: '♖', black: '♜' },
    b: { white: '♗', black: '♝' },
    n: { white: '♘', black: '♞' },
  };

  return (
    <>
      <div className="absolute inset-0 z-30 cursor-pointer" onClick={onCancel} />
      <div
        className="absolute z-40 flex gap-1 rounded-xl border border-ink-300 bg-white p-1 shadow-lift dark:border-ink-700 dark:bg-ink-800"
        style={{ left: `calc(${colPct}% - 8px)`, ...posStyle }}
      >
        {pieces.map((p) => (
          <button key={p} onClick={(e) => { e.stopPropagation(); onPick(p); }}
            className="flex h-12 w-12 items-center justify-center rounded-lg text-3xl transition-colors hover:bg-accent-100 dark:hover:bg-accent-700/30"
            title={p.toUpperCase()}>
            {symbols[p][color]}
          </button>
        ))}
      </div>
    </>
  );
}

function legalDests(fen: string): Map<Key, Key[]> {
  const chess = new Chess(fen);
  const map = new Map<Key, Key[]>();
  for (const m of chess.moves({ verbose: true })) {
    const arr = map.get(m.from as Key) ?? [];
    arr.push(m.to as Key);
    map.set(m.from as Key, arr);
  }
  return map;
}

function needsPromotion(fen: string, from: string, to: string): boolean {
  const chess = new Chess(fen);
  const piece = chess.get(from as never);
  if (!piece || piece.type !== 'p') return false;
  return (piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1');
}
