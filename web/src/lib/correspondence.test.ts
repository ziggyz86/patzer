import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import en from '../locales/en.json';
import { correspondenceDays, formatTimeLeft, isCorrespondence, timeControlLabel } from './correspondence';

describe('correspondence time controls', () => {
  it('reads both the challenge keyword and the stored game form', () => {
    expect(correspondenceDays('corr3')).toBe(3);
    expect(correspondenceDays('1/604800')).toBe(7);
    expect(correspondenceDays('600+0')).toBeNull();
    expect(isCorrespondence('rapid')).toBe(false);
    expect(isCorrespondence('1/86400')).toBe(true);
  });

  it('labels days per move with plurals, and live presets as before', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    expect(timeControlLabel(i18n.t, 'corr1')).toBe('1 day per move');
    expect(timeControlLabel(i18n.t, '1/259200')).toBe('3 days per move');
    expect(timeControlLabel(i18n.t, 'blitz')).toBe('Blitz 5+0');
  });

  it('formats time left compactly', () => {
    expect(formatTimeLeft((2 * 24 + 4) * 3_600_000 + 59_000)).toBe('2d 4h');
    expect(formatTimeLeft(5 * 3_600_000 + 10 * 60_000)).toBe('5h 10m');
    expect(formatTimeLeft(12 * 60_000)).toBe('12m');
    expect(formatTimeLeft(-1)).toBe('0m');
  });
});
