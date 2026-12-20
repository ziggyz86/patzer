import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { animate, AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Trophy } from 'lucide-react';
import { celebrate, stopCelebration } from '../lib/confetti';
import { playSound } from '../lib/sounds';

const AUTO_DISMISS_MS = 6000;

interface Props {
  open: boolean;
  /** A `victory.how.*` key (see lib/victory). */
  how: string;
  /** Who you beat: a player's name or a bot ("Maia 1500"). */
  opponent?: string | null;
  /** Rating change of a rated game, once known. */
  ratingDelta?: number | null;
  /** How long it stays up on its own; the fireworks stop a second before. */
  autoDismissMs?: number;
  onDismiss: () => void;
}

/** A won game: fireworks, a fanfare and a "Victory!" card over the game-over
 *  panel. Any tap, Esc or six seconds (2.5 s for a puzzle) puts it away. Announced politely and
 *  never takes focus. */
export default function VictoryOverlay({ open, how, opponent, ratingDelta, autoDismissMs = AUTO_DISMISS_MS, onDismiss }: Props) {
  const { t } = useTranslation();
  const still = !!useReducedMotion();
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    if (!still) void celebrate('victory', Math.min(3600, Math.max(800, autoDismissMs - 1000)));
    playSound('victory');
    const timer = window.setTimeout(() => dismissRef.current(), autoDismissMs);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismissRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
      stopCelebration();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="victory"
          data-testid="victory-overlay"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}
          onClick={() => dismissRef.current()}
          className="fixed inset-0 z-[70] flex cursor-pointer items-center justify-center bg-black/65 p-6"
        >
          <motion.div
            role="status"
            aria-live="polite"
            initial={still ? false : { scale: 0.55, y: 24, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1, transition: { type: 'spring', stiffness: 260, damping: 17 } }}
            exit={still ? undefined : { scale: 0.9, opacity: 0 }}
            className="flex max-w-md flex-col items-center text-center"
          >
            <motion.div
              initial={still ? false : { scale: 0, rotate: -30 }}
              animate={{ scale: 1, rotate: 0, transition: { type: 'spring', stiffness: 320, damping: 11, delay: 0.12 } }}
              className={`victory-trophy relative mb-2 flex h-24 w-24 items-center justify-center ${still ? '' : 'victory-glow'}`}
              aria-hidden="true"
            >
              <Trophy className="relative h-16 w-16 text-[#ffd766] drop-shadow-[0_2px_8px_rgba(255,190,40,0.6)]" strokeWidth={1.75} />
            </motion.div>
            <h2 className={`victory-title text-6xl font-black tracking-tight sm:text-7xl ${still ? '' : 'victory-shimmer'}`}>
              {t('victory.title', { defaultValue: 'Victory!' })}
            </h2>
            <p className="mt-3 text-lg font-semibold text-white">{t(`victory.how.${how}`, { defaultValue: t('victory.how.win', { defaultValue: 'You won the game' }) })}</p>
            {opponent && (
              <p className="mt-0.5 text-sm text-white/80">{t('victory.beat', { name: opponent, defaultValue: 'You beat {{name}}' })}</p>
            )}
            {ratingDelta != null && <RatingDelta delta={ratingDelta} still={still} />}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); dismissRef.current(); }}
              className="mt-6 rounded-full px-3 py-1 text-xs text-white/65 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/70"
            >
              {t('victory.continue', { defaultValue: 'Tap anywhere to continue' })}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** "+14", counting up from zero. */
function RatingDelta({ delta, still }: { delta: number; still: boolean }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(still ? delta : 0);
  useEffect(() => {
    if (still) { setShown(delta); return; }
    const c = animate(0, delta, { duration: 1.1, delay: 0.35, ease: 'easeOut', onUpdate: (v) => setShown(Math.round(v)) });
    return () => c.stop();
  }, [delta, still]);
  const sign = shown > 0 ? '+' : shown < 0 ? '−' : '±';
  return (
    <p className="mt-3 flex items-baseline gap-2 text-white/80">
      <span className={`font-mono text-3xl font-bold tabular-nums ${delta >= 0 ? 'text-[#a3d977]' : 'text-[#ff8a7a]'}`}>{sign}{Math.abs(shown)}</span>
      <span className="text-sm">{t('victory.rating', { defaultValue: 'rating' })}</span>
    </p>
  );
}
