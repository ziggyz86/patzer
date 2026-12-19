import type { TFunction } from 'i18next';

// Correspondence (days-per-move) time controls. A challenge names them
// `corr<days>`; a game reports the stored form, "1/<seconds per move>".
export const CORRESPONDENCE_TCS = ['corr1', 'corr2', 'corr3', 'corr7'] as const;

/** Days per move, or null for a live time control. */
export function correspondenceDays(tc: string | null | undefined): number | null {
  if (!tc) return null;
  const key = /^corr(\d+)$/.exec(tc);
  if (key) return Number(key[1]);
  const daily = /^1\/(\d+)$/.exec(tc);
  return daily ? Math.round(Number(daily[1]) / 86_400) : null;
}

export const isCorrespondence = (tc: string | null | undefined) => correspondenceDays(tc) !== null;

/** "3 days per move", or the live preset's own label ("Blitz 5+0"). */
export function timeControlLabel(t: TFunction, tc: string): string {
  const days = correspondenceDays(tc);
  if (days !== null) return t('corr.daysPerMove', { count: days });
  return t(`play.tc.${tc}`, { defaultValue: tc });
}

/** Compact time left: "2d 4h", "5h 10m", "12m". */
export function formatTimeLeft(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
