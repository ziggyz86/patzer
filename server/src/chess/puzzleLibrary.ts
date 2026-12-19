// The full puzzle library: the whole Lichess puzzle database in its own
// SQLite file (data/puzzles.db, or PUZZLE_DB_PATH), built by puzzleImport.ts.
// When there is none — a fresh install, the tests, dev — the puzzles fall back
// to the few thousand that ship in tacticsSet.json (see tactics.ts).
//
// The file is opened read-only, and only ever replaced whole: a refresh builds
// a new one and renames it over this one (puzzleRefresh.ts), then calls
// closeLibrary() so the next call opens the new file.

import Database from 'better-sqlite3';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { config } from '../config.js';
import { BAND, PUZZLE_DB_FORMAT } from './puzzleImport.js';
import type { TacticsPuzzle } from './tactics.js';

export const puzzleDbPath = process.env.PUZZLE_DB_PATH
  ? resolve(config.projectRoot, process.env.PUZZLE_DB_PATH)
  : join(dirname(config.dbPath), 'puzzles.db');

interface Row { pid: number; id: string; fen: string; moves: string; rating: number; themes: string; openings: string }
interface Lib {
  db: Database.Database;
  maxPid: number;
  tagIds: Map<string, number>;
  /** Pool puzzles per tag. */
  tagSize: Map<number, number>;
  /** The lowest and highest rating band of a tag, looked up once. */
  tagBands: (tag: number) => [number, number] | null;
  byId: Database.Statement;
  byPid: Database.Statement;
  scan: Database.Statement;
  scanAlso: Database.Statement;
}

// undefined: not looked for yet; null: there is none (looked again after closeLibrary).
let lib: Lib | null | undefined;

function open(): Lib | null {
  if (lib !== undefined) return lib;
  lib = null;
  if (!existsSync(puzzleDbPath)) return null;
  let d: Database.Database | null = null;
  try {
    d = new Database(puzzleDbPath, { readonly: true, fileMustExist: true });
    const format = d.prepare(`SELECT value FROM meta WHERE key = 'format'`).get() as { value: string } | undefined;
    if (Number(format?.value) !== PUZZLE_DB_FORMAT) throw new Error(`format ${format?.value ?? 'unknown'}, want ${PUZZLE_DB_FORMAT}`);
    const tags = d.prepare('SELECT tag, kind, name, puzzles FROM tags').all() as { tag: number; kind: string; name: string; puzzles: number }[];
    // Two seeks; MIN() and MAX() together would read every row of the tag.
    const lowest = d.prepare('SELECT band FROM pool WHERE tag = ? ORDER BY band LIMIT 1').pluck();
    const highest = d.prepare('SELECT band FROM pool WHERE tag = ? ORDER BY band DESC LIMIT 1').pluck();
    const bandCache = new Map<number, [number, number] | null>();
    const tagBands = (tag: number) => {
      if (!bandCache.has(tag)) {
        const lo = lowest.get(tag) as number | undefined;
        bandCache.set(tag, lo === undefined ? null : [lo, highest.get(tag) as number]);
      }
      return bandCache.get(tag)!;
    };
    const cols = 'pid, id, fen, moves, rating, themes, openings';
    lib = {
      db: d,
      maxPid: (d.prepare('SELECT MAX(pid) AS n FROM puzzles').get() as { n: number | null }).n ?? 0,
      tagIds: new Map(tags.map((t) => [`${t.kind}:${t.name}`, t.tag])),
      tagSize: new Map(tags.map((t) => [t.tag, t.puzzles])),
      tagBands,
      byId: d.prepare(`SELECT ${cols} FROM puzzles WHERE id = ?`),
      byPid: d.prepare(`SELECT ${cols} FROM puzzles WHERE pid = ?`),
      scan: d.prepare(`
        SELECT z.pid, z.id, z.moves FROM pool p JOIN puzzles z ON z.pid = p.pid
        WHERE p.tag = @tag AND p.band = @band AND p.pid >= @from AND p.pid < @to
        ORDER BY p.pid LIMIT @limit`),
      // The same, for puzzles that also have one of the tags in @also (JSON).
      scanAlso: d.prepare(`
        SELECT z.pid, z.id, z.moves FROM pool p JOIN puzzles z ON z.pid = p.pid
        WHERE p.tag = @tag AND p.band = @band AND p.pid >= @from AND p.pid < @to
          AND EXISTS (SELECT 1 FROM pool q WHERE q.tag IN (SELECT value FROM json_each(@also)) AND q.band = p.band AND q.pid = p.pid)
        ORDER BY p.pid LIMIT @limit`),
    };
  } catch (err) {
    console.warn(`[puzzles] ignoring ${puzzleDbPath}: ${(err as Error).message}`);
    try { d?.close(); } catch { /* ignore */ }
    lib = null;
  }
  return lib;
}

/** Forget the open file, so the next call opens whatever is there now. */
export function closeLibrary(): void {
  if (lib) { try { lib.db.close(); } catch { /* ignore */ } }
  lib = undefined;
}

export function hasLibrary(): boolean {
  return open() !== null;
}

export interface LibraryInfo {
  puzzles: number;
  pool: number;
  themes: number;
  openings: number;
  imported_at: string;
  last_modified: string | null;
  etag: string | null;
  source: string;
  bytes: number;
}

export function libraryInfo(): LibraryInfo | null {
  const l = open();
  if (!l) return null;
  const meta = Object.fromEntries((l.db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  return {
    puzzles: Number(meta.puzzles),
    pool: Number(meta.pool),
    themes: Number(meta.themes),
    openings: Number(meta.openings),
    imported_at: meta.imported_at ?? '',
    last_modified: meta.last_modified || null,
    etag: meta.etag || null,
    source: meta.source ?? '',
    bytes: statSync(puzzleDbPath).size,
  };
}

/** The themes or openings of the pool, most puzzles first. */
export function libraryTags(kind: 'theme' | 'opening'): { name: string; puzzles: number }[] {
  const l = open();
  if (!l) return [];
  return l.db.prepare('SELECT name, puzzles FROM tags WHERE kind = ? AND puzzles > 0 ORDER BY puzzles DESC, name').all(kind) as { name: string; puzzles: number }[];
}

function shape(r: Row): TacticsPuzzle {
  return {
    id: r.id,
    fen: r.fen,
    moves: r.moves.split(' '),
    rating: r.rating,
    themes: r.themes ? r.themes.split(' ') : [],
    ...(r.openings ? { openings: r.openings.split(' ') } : {}),
  };
}

export function libraryPuzzle(id: string): TacticsPuzzle | null {
  const l = open();
  if (!l) return null;
  const r = l.byId.get(id) as Row | undefined;
  return r ? shape(r) : null;
}

export interface LibraryPick {
  /** Lichess themes, any of them; null for every puzzle. */
  themes: string[] | null;
  /** A Lichess opening tag (family or variation). */
  opening: string | null;
  target: number;
  /** Look this far either side of `target` first, then twice as far, … */
  window: number;
  /** Puzzles not to give (the ones you already did). */
  skip: (id: string) => boolean;
  rng: () => number;
  /** Prefer lines of at most this many moves (Rush wants quick ones). */
  maxMoves?: number;
}

const PAGE = 32;
const MAX_PAGES = 20;

/**
 * A random good puzzle close to `target`: the rating bands of the window in
 * random order, and in the first band that has any, a random one of up to 32
 * puzzles from a random place in the band. Each look is an index seek, so this
 * stays fast at six million puzzles. Undefined without a library; null when
 * nothing matches at all.
 */
export function pickFromLibrary(o: LibraryPick): TacticsPuzzle | null | undefined {
  const l = open();
  if (!l) return undefined;
  const themeIds = o.themes ? o.themes.map((t) => l.tagIds.get(`theme:${t}`)).filter((t): t is number => t !== undefined) : [0];
  const openingId = o.opening ? l.tagIds.get(`opening:${o.opening}`) : undefined;
  if (themeIds.length === 0 || (o.opening && openingId === undefined) || l.maxPid === 0) return null;
  // With an opening and a theme, walk the smaller index and check the other.
  let walk = themeIds;
  let also: string | null = null;
  if (openingId !== undefined) {
    const themeSize = o.themes ? themeIds.reduce((n, t) => n + (l.tagSize.get(t) ?? 0), 0) : Infinity;
    if ((l.tagSize.get(openingId) ?? 0) <= themeSize) {
      walk = [openingId];
      also = o.themes ? JSON.stringify(themeIds) : null;
    } else {
      also = JSON.stringify([openingId]);
    }
  }

  // Only the bands the walked tags have.
  let minBand = Infinity, maxBand = -Infinity;
  for (const t of walk) {
    const r = l.tagBands(t);
    if (r) { minBand = Math.min(minBand, r[0]); maxBand = Math.max(maxBand, r[1]); }
  }
  if (minBand > maxBand) return null;

  const tried = new Set<number>();
  for (let window = o.window; ; window *= 2) {
    const lo = Math.max(minBand, Math.floor((o.target - window) / BAND));
    const hi = Math.min(maxBand, Math.floor((o.target + window) / BAND));
    const bands: number[] = [];
    for (let b = lo; b <= hi; b++) if (!tried.has(b)) bands.push(b);
    // Nearest band only, when the window is past the pool on one side.
    if (lo > hi) {
      const b = o.target < minBand * BAND ? minBand : maxBand;
      if (!tried.has(b)) bands.push(b);
    }
    for (let i = bands.length - 1; i > 0; i--) {
      const j = Math.floor(o.rng() * (i + 1));
      [bands[i], bands[j]] = [bands[j]!, bands[i]!];
    }
    for (const band of bands) {
      tried.add(band);
      const found = candidates(l, walk, band, also, o);
      if (found.length > 0) {
        const short = o.maxMoves ? found.filter((c) => c.moves.split(' ').length <= o.maxMoves!) : [];
        const from = short.length > 0 ? short : found;
        return shape(l.byPid.get(from[Math.floor(o.rng() * from.length)]!.pid) as Row);
      }
    }
    if (tried.size >= maxBand - minBand + 1) return null;
  }
}

function candidates(l: Lib, walk: number[], band: number, also: string | null, o: LibraryPick): { pid: number; moves: string }[] {
  const out: { pid: number; moves: string }[] = [];
  const start = 1 + Math.floor(o.rng() * l.maxPid);
  const first = Math.floor(o.rng() * walk.length);
  for (const tag of [...walk.slice(first), ...walk.slice(0, first)]) {
    // From the random start to the end of the band, then from its beginning.
    for (const [from, to] of [[start, l.maxPid + 1], [0, start]] as const) {
      let cursor = from;
      for (let page = 0; page < MAX_PAGES; page++) {
        const params = { tag, band, from: cursor, to, limit: PAGE, ...(also ? { also } : {}) };
        const rows = (also ? l.scanAlso : l.scan).all(params) as { pid: number; id: string; moves: string }[];
        for (const r of rows) if (!o.skip(r.id)) out.push(r);
        if (out.length > 0 || rows.length < PAGE) break;
        cursor = rows.at(-1)!.pid + 1;
      }
      if (out.length > 0) return out;
    }
  }
  return out;
}
