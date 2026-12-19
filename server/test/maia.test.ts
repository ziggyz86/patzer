import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// The engine module reaches for the real database on import.
const dir = mkdtempSync(join(tmpdir(), 'patzer-maia-'));
process.env.DB_PATH = join(dir, 'maia.db');

const FAKE = resolve(import.meta.dirname, 'fixtures/fake-engine.mjs');

type MaiaModule = typeof import('../src/chess/maia.js');
type SfModule = typeof import('../src/chess/stockfish.js');
let Maia: MaiaModule;
let Sf: SfModule;

beforeAll(async () => {
  Maia = await import('../src/chess/maia.js');
  Sf = await import('../src/chess/stockfish.js');
});

afterEach(() => { delete process.env.FAKE_ENGINE_MODE; });

describe('Maia difficulty keys', () => {
  it('reads the rating from a maia key', () => {
    expect(Maia.maiaLevel('maia-1100')).toBe(1100);
    expect(Maia.maiaLevel('maia-1900')).toBe(1900);
  });

  it('rejects ratings there are no weights for, and Stockfish tiers', () => {
    for (const d of ['maia-1000', 'maia-2000', 'maia-1550', 'maia-', 'maia-1500x', 'medium', 'stockfish']) {
      expect(Maia.maiaLevel(d), d).toBeNull();
      expect(Maia.isMaiaDifficulty(d), d).toBe(false);
    }
  });

  it('names the opponent on a saved game', () => {
    expect(Maia.botOpponentName('maia-1500')).toBe('Maia 1500');
    expect(Maia.botOpponentName('medium')).toBe('Stockfish (medium)');
  });
});

describe('availableMaiaLevels', () => {
  it('offers nothing without lc0, however many weights there are', () => {
    const weightsDir = mkdtempSync(join(dir, 'w-'));
    for (const l of Maia.MAIA_LEVELS) writeFileSync(Maia.maiaWeightsPath(l, weightsDir), '');
    expect(Maia.availableMaiaLevels({ lc0: join(dir, 'no-lc0'), weightsDir })).toEqual([]);
  });

  it('offers exactly the ratings whose weights are installed', () => {
    const weightsDir = join(dir, 'partial');
    mkdirSync(weightsDir);
    writeFileSync(join(weightsDir, 'maia-1500.pb.gz'), '');
    writeFileSync(join(weightsDir, 'maia-1100.pb.gz'), '');
    expect(Maia.availableMaiaLevels({ lc0: FAKE, weightsDir })).toEqual([1100, 1500]);
  });

  it('offers nothing when the weights directory is missing', () => {
    expect(Maia.availableMaiaLevels({ lc0: FAKE, weightsDir: join(dir, 'nowhere') })).toEqual([]);
  });
});

describe('maiaArgs', () => {
  it('loads the weights on one thread', () => {
    const args = Maia.maiaArgs('/opt/maia/weights/maia-1500.pb.gz');
    expect(args).toContain('--weights=/opt/maia/weights/maia-1500.pb.gz');
    expect(args).toContain('--threads=1');
  });
});

describe('maiaMoveDelayMs', () => {
  const mid = () => 0.5; // no jitter
  const bullet = { initial: 60_000, increment: 0 };
  const blitz = { initial: 5 * 60_000, increment: 0 };
  const classical = { initial: 30 * 60_000, increment: 0 };

  it('scales with the time control', () => {
    const b = Maia.maiaMoveDelayMs(bullet, 60_000, mid);
    const z = Maia.maiaMoveDelayMs(blitz, 300_000, mid);
    expect(b).toBeGreaterThan(0);
    expect(b).toBeLessThan(z);
    expect(Maia.maiaMoveDelayMs(null, Infinity, mid)).toBe(1_500);
  });

  it('never waits more than three seconds', () => {
    expect(Maia.maiaMoveDelayMs(classical, 1_800_000, () => 0.999)).toBeLessThanOrEqual(3_000);
    expect(Maia.maiaMoveDelayMs(null, Infinity, () => 0.999)).toBeLessThanOrEqual(3_000);
  });

  it('never spends a real share of a low clock', () => {
    expect(Maia.maiaMoveDelayMs(blitz, 5_000, () => 0.999)).toBeLessThanOrEqual(150);
    expect(Maia.maiaMoveDelayMs(blitz, -10, mid)).toBe(0);
  });

  it('jitters so the bot does not answer like a metronome', () => {
    const lo = Maia.maiaMoveDelayMs(blitz, 300_000, () => 0);
    const hi = Maia.maiaMoveDelayMs(blitz, 300_000, () => 0.99);
    expect(hi).toBeGreaterThan(lo * 2);
  });
});

// lc0 goes through the same UCI wrapper as Stockfish: its own binary and
// arguments, `go nodes 1` instead of a depth or time budget.
describe('UCI wrapper with another engine', () => {
  it('spawns the given binary with the given arguments', async () => {
    process.env.FAKE_ENGINE_MODE = 'lc0';
    const e = new Sf.StockfishEngine({ path: FAKE, args: ['--weights=x.pb.gz', '--threads=1'], label: 'lc0' });
    try {
      await e.start();
      expect(await e.name()).toBe('FakeLc0 --weights=x.pb.gz --threads=1');
    } finally {
      await e.quit();
    }
  }, 10_000);

  it('asks for a single node when told to', async () => {
    process.env.FAKE_ENGINE_MODE = 'lc0';
    const e = new Sf.StockfishEngine({ path: FAKE, label: 'lc0' });
    try {
      await e.start();
      await e.newGame();
      const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      expect(await e.bestMove(start, { nodes: 1 })).toBe('e2e4');
      // `nodes` wins over the Stockfish budgets rather than mixing with them.
      expect(await e.bestMove(start, { nodes: 1, movetimeMs: 500, depth: 8 })).toBe('e2e4');
      expect(await e.bestMove(start, { movetimeMs: 500 })).toBeNull();
    } finally {
      await e.quit();
    }
  }, 10_000);
});
