// A stand-in for framer-motion in component tests: happy-dom can't run its
// animations, so motion.* are plain elements with the motion props dropped
// and `animate()` jumps straight to its end value.
//   vi.mock('framer-motion', () => import('../testing/plainMotion'));
import { createElement, forwardRef, Fragment, type ReactNode } from 'react';

const MOTION_ONLY = new Set(['initial', 'animate', 'exit', 'transition', 'drag', 'dragControls', 'dragListener', 'dragConstraints', 'dragElastic', 'dragMomentum', 'onDragEnd', 'whileTap', 'whileHover', 'layout', 'variants']);
const cache = new Map<string, unknown>();
function plain(tag: string) {
  if (!cache.has(tag)) {
    cache.set(tag, forwardRef<HTMLElement, Record<string, unknown>>((props, ref) =>
      createElement(tag, { ...Object.fromEntries(Object.entries(props).filter(([k]) => !MOTION_ONLY.has(k))), ref })));
  }
  return cache.get(tag);
}

export const motion = new Proxy({}, { get: (_t, tag: string) => plain(tag) });
export const AnimatePresence = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
export const useReducedMotion = () => false;
export const useDragControls = () => ({ start: () => undefined });
export function animate(_from: number, to: number, o: { onUpdate?: (v: number) => void }) {
  o.onUpdate?.(to);
  return { stop: () => undefined };
}
