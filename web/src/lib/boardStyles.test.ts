// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as server from '../../../server/src/appearance';
import {
  BOARD_THEMES, BOARD_THEME_INFO, DEFAULT_BOARD_THEME, DEFAULT_PIECE_SET, PIECE_FILES, PIECE_SETS,
  applyBoardTheme, applyPieceSet, toBoardTheme, toPieceSet,
} from './boardStyles';

const publicDir = resolve(import.meta.dirname, '../../public') + '/';
const notices = readFileSync(resolve(import.meta.dirname, '../../../THIRD_PARTY_NOTICES.md'), 'utf8');

// The server validates against its own lists; a set the client offers but the
// server rejects (or the other way round) would break saving.
describe('board and piece lists', () => {
  it('match the server enums and defaults', () => {
    expect([...BOARD_THEMES]).toEqual([...server.BOARD_THEMES]);
    expect([...PIECE_SETS]).toEqual([...server.PIECE_SETS]);
    expect(DEFAULT_BOARD_THEME).toBe(server.DEFAULT_BOARD_THEME);
    expect(DEFAULT_PIECE_SET).toBe(server.DEFAULT_PIECE_SET);
  });

  it('ship all twelve pieces of every set, and no set that is not listed', () => {
    for (const set of PIECE_SETS) {
      for (const p of PIECE_FILES) expect(existsSync(`${publicDir}pieces/${set}/${p}.svg`), `${set}/${p}.svg`).toBe(true);
    }
    expect(readdirSync(`${publicDir}pieces`).sort()).toEqual([...PIECE_SETS].sort());
  });

  it('ship every board image and swatch, and nothing unused', () => {
    const images = BOARD_THEMES.flatMap((t) => BOARD_THEME_INFO[t].image ?? []);
    const thumbs = BOARD_THEMES.flatMap((t) => BOARD_THEME_INFO[t].thumb ?? []);
    const files = readdirSync(`${publicDir}boards`).filter((f) => f !== 'thumbs');
    expect(files.sort()).toEqual([...images].sort());
    expect(readdirSync(`${publicDir}boards/thumbs`).sort()).toEqual([...thumbs].sort());
  });

  it('credit every piece set in THIRD_PARTY_NOTICES.md', () => {
    const table = notices.slice(notices.indexOf('## Board themes and piece sets'));
    for (const set of PIECE_SETS) expect(table, set).toMatch(new RegExp(`\\b${set}\\b`));
  });

  it('carry no scripts, event handlers or external references in the SVGs', () => {
    const svgs = [
      ...PIECE_SETS.flatMap((s) => PIECE_FILES.map((p) => `${publicDir}pieces/${s}/${p}.svg`)),
      ...BOARD_THEMES.flatMap((t) => BOARD_THEME_INFO[t].image?.endsWith('.svg') ? [`${publicDir}boards/${BOARD_THEME_INFO[t].image}`] : []),
    ];
    for (const f of svgs) {
      const svg = readFileSync(f, 'utf8');
      expect(svg, f).not.toMatch(/<script|<foreignObject|\son[a-z]+\s*=|javascript:|@import/i);
      for (const m of svg.matchAll(/(?:href|src)\s*=\s*["']([^"']*)["']|url\(\s*["']?([^)"']*)/gi)) {
        const ref = m[1] ?? m[2] ?? '';
        expect(ref.startsWith('#'), `${f}: ${ref}`).toBe(true);
      }
    }
  });
});

describe('applying a skin', () => {
  it('falls back to the defaults for unknown values', () => {
    expect(toBoardTheme('nope')).toBe(DEFAULT_BOARD_THEME);
    expect(toBoardTheme(undefined)).toBe(DEFAULT_BOARD_THEME);
    expect(toPieceSet('nope')).toBe(DEFAULT_PIECE_SET);
    expect(toPieceSet('merida')).toBe('merida');
  });

  it('sets the board variables on <html>, clearing tuning a previous theme left', () => {
    applyBoardTheme('newspaper');
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--board-image')).toContain('/boards/newspaper.svg');
    expect(style.getPropertyValue('--hl-dest')).not.toBe('');
    applyBoardTheme('wood');
    expect(style.getPropertyValue('--board-image')).toContain('data:image/svg+xml');
    expect(style.getPropertyValue('--hl-dest')).toBe('');
  });

  it('adds one stylesheet for a non-default set and drops it for the default', () => {
    applyPieceSet('merida');
    const css = document.getElementById('piece-set-css')?.textContent ?? '';
    expect(css).toContain('piece.knight.white{background-image:url("/pieces/merida/wN.svg")}');
    expect(css.split('\n')).toHaveLength(12);
    applyPieceSet('staunty');
    expect(document.querySelectorAll('#piece-set-css')).toHaveLength(1);
    applyPieceSet('cburnett');
    expect(document.getElementById('piece-set-css')).toBeNull();
  });
});
