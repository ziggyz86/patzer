// The name this server goes by, from <meta name="application-name">, which the
// server fills in from APP_NAME. "Patzer" when unset.
export const APP_NAME =
  (typeof document !== 'undefined' && document.querySelector('meta[name="application-name"]')?.getAttribute('content')?.trim()) || 'Patzer';

// Sections about the Patzer project itself (GitHub star, release notices) keep its name.
const KEEP = new Set(['github', 'update']);

/** English strings with "Patzer" swapped for the server's name. Only English:
 *  in German, for one, "Patzer" is also the word for a blunder. */
export function brandStrings<T>(strings: T, name = APP_NAME): T {
  if (name === 'Patzer') return strings;
  const walk = (v: unknown, top: boolean): unknown => {
    if (typeof v === 'string') return v.replace(/\bPatzer\b/g, name);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, top && KEEP.has(k) ? x : walk(x, false)]));
    }
    return v;
  };
  return walk(strings, true) as T;
}
