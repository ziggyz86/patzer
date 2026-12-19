// Readable names for the Lichess puzzle themes and opening tags of
// Train → Puzzles. Themes have translations under `puzzleThemes`; one Lichess
// adds later falls back to its camelCase key split into words. Opening tags
// are the opening's English name with underscores (as on Lichess).

import type { TFunction } from 'i18next';

export function humanize(key: string): string {
  const words = key.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

export function themeName(t: TFunction, key: string): string {
  return t(`puzzleThemes.${key}`, { defaultValue: humanize(key) });
}

export function openingName(tag: string): string {
  return tag.replace(/_/g, ' ');
}
