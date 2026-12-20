// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/sounds', () => ({ playSound: vi.fn() }));
vi.mock('../lib/confetti', () => ({ celebrate: vi.fn(), stopCelebration: vi.fn() }));
vi.mock('framer-motion', () => import('../testing/plainMotion'));

import i18n from '../i18n';
import CorrespondenceVictory from './CorrespondenceVictory';

beforeAll(async () => {
  await i18n.changeLanguage('en');
});
beforeEach(() => localStorage.clear());
afterEach(cleanup);

const game = (over: Record<string, unknown> = {}) => ({
  id: 9, pgn: '1. f3 e5 2. g4 Qh4# 0-1', white: 'Grandpa', black: 'Dad', result: 'win',
  user_color: 'black' as const, source: 'pvp', time_control: 'corr3', end_time: new Date().toISOString(),
  rated: 1, user_rating_before: 1500, user_rating_after: 1509, ...over,
});

describe('CorrespondenceVictory (the review of a game won while away)', () => {
  it('celebrates the first look at a recent correspondence win, once', () => {
    render(<CorrespondenceVictory game={game()} />);
    const o = screen.getByTestId('victory-overlay');
    expect(o.textContent).toContain('Checkmate');
    expect(o.textContent).toContain('You beat Grandpa');
    expect(o.textContent).toContain('+9');
    cleanup();
    render(<CorrespondenceVictory game={game()} />);
    expect(screen.queryByTestId('victory-overlay')).toBeNull();
  });

  it.each([
    ['a loss', { result: 'loss' }],
    ['a draw', { result: 'draw' }],
    ['a live game', { time_control: '300+0' }],
    ['a bot game', { source: 'played' }],
    ['an old win', { end_time: '2025-01-01T00:00:00Z' }],
  ])('stays quiet for %s', (_name, over) => {
    render(<CorrespondenceVictory game={game(over)} />);
    expect(screen.queryByTestId('victory-overlay')).toBeNull();
  });
});
