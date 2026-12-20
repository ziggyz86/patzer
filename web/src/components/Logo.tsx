// Wordmark + glyph. Render at any size.
//
// Usage:
//   <LogoMark size={32} />
//   <LogoLockup size={32} />   // mark + wordmark side by side
import { useId } from 'react';
import { cn } from '../lib/utils';
import { APP_NAME } from '../lib/appName';

interface MarkProps {
  size?: number;
  className?: string;
}

// The Ziggy Chess mark: a gold Z with a rook's battlements on a dark green
// tile (the same drawing as web/public/icon.svg). Gradient ids are per
// instance, since several marks can be on one page.
const Z_PATH = 'M128 110 H176 V140 H232 V110 H280 V140 H336 V110 H384 V206 L228 334 H392 V402 H120 V340 L284 212 H128 Z';

export function LogoMark({ size = 28, className }: MarkProps) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      viewBox="0 0 512 512"
      width={size}
      height={size}
      role="img"
      aria-label={APP_NAME}
      className={cn('shrink-0', className)}
    >
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3a6b45" /><stop offset="1" stopColor="#132a1c" />
        </linearGradient>
        <linearGradient id={`${id}-gold`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffe9a8" /><stop offset=".5" stopColor="#ffc23d" /><stop offset="1" stopColor="#e58e00" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill={`url(#${id}-bg)`} />
      <path d={Z_PATH} transform="translate(6 10)" fill="#000" opacity=".35" />
      <path d={Z_PATH} fill={`url(#${id}-gold)`} stroke="#6b3d00" strokeWidth="10" strokeLinejoin="round" />
      <path d="M146 158 H366" stroke="#fff6d6" strokeWidth="8" strokeLinecap="round" opacity=".6" />
    </svg>
  );
}

interface LockupProps extends MarkProps {
  /** Render only the wordmark text class, no <svg>. Useful for inline contexts. */
  wordmarkOnly?: boolean;
}

export function LogoLockup({ size = 28, className, wordmarkOnly }: LockupProps) {
  return (
    <span className={cn('flex items-center gap-2', className)}>
      {!wordmarkOnly && <LogoMark size={size} />}
      <span
        className="font-semibold tracking-tight text-ink-900 dark:text-cream"
        style={{ fontSize: Math.round(size * 0.62) }}
      >
        {APP_NAME}
      </span>
    </span>
  );
}
