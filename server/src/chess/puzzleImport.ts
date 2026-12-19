// Builds the full puzzle library (data/puzzles.db) from the Lichess puzzle
// database (https://database.lichess.org/#puzzles, CC0): about six million
// puzzles in one zstd-compressed CSV, refreshed every month.
//
// The file is streamed — download, zstd, CSV, SQLite — so memory stays flat
// whatever its size. It goes into a new file next to the live one; only a
// finished build is renamed over it (swapPuzzleDb), so a failed or cancelled
// refresh leaves the old library in place.
//
// zstd is decoded in JavaScript (fzstd) rather than by Debian's `zstd`: the
// same code then works in the Docker image, a bare `npm start` and the tests,
// with no binary to install. The import spends its time in SQLite anyway.
//
// Every puzzle is kept (for lookups by id), but only the good ones are in
// `pool`, the table the picker reads: popular, played often enough, and with
// a settled rating. `pool` holds one row per (tag, rating band, puzzle), where
// a tag is "all", a Lichess theme or an opening, and is sorted that way — a
// random puzzle of a theme near a rating is one index seek (chess/puzzleLibrary.ts).
//
// Deliberately free of db.ts and config.ts: it also runs in a worker thread
// (puzzleImportWorker.ts), which must not open the main database.

import { createReadStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { Decompress } from 'fzstd';

/** Bumped when the layout of puzzles.db changes; an older file is ignored. */
export const PUZZLE_DB_FORMAT = 1;
/** Rating band width of `pool`. */
export const BAND = 50;
/** Which puzzles the picker may serve: Lichess "Popularity" (votes, -100 to
 *  100), number of plays and rating deviation. */
export const MIN_POPULARITY = 80;
export const MIN_PLAYS = 250;
export const MAX_RD = 90;

export interface ImportProgress {
  phase: 'download' | 'index' | 'finish';
  /** Compressed bytes read so far, and the file size when known. */
  bytes: number;
  total: number | null;
  rows: number;
}

export interface ImportResult {
  puzzles: number;
  pool: number;
  themes: number;
  openings: number;
  /** The source's Last-Modified / ETag (or file mtime), for the refresh check. */
  lastModified: string | null;
  etag: string | null;
  ms: number;
}

interface Source { chunks: AsyncIterable<Uint8Array>; total: number | null; lastModified: string | null; etag: string | null }

async function openSource(source: string, signal?: AbortSignal): Promise<Source> {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { signal });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length'));
    return {
      chunks: res.body as unknown as AsyncIterable<Uint8Array>,
      total: Number.isFinite(len) && len > 0 ? len : null,
      lastModified: res.headers.get('last-modified'),
      etag: res.headers.get('etag'),
    };
  }
  const path = source.startsWith('file://') ? fileURLToPath(source) : source;
  const st = statSync(path);
  return { chunks: createReadStream(path, { highWaterMark: 1 << 20, signal }), total: st.size, lastModified: st.mtime.toUTCString(), etag: null };
}

/** A zstd frame, or a skippable frame (0x184D2A5?), which the Lichess file
 *  starts with. */
function isZstd(b: Uint8Array): boolean {
  if (b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd) return true;
  return (b[0]! & 0xf0) === 0x50 && b[1] === 0x2a && b[2] === 0x4d && b[3] === 0x18;
}

/** The source's text, decompressed when it is zstd (told by its magic bytes). */
async function* textOf(src: Source, onBytes: (n: number) => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let zstd: Decompress | null = null;
  let out: string[] = [];
  let first = true;
  for await (const chunk of src.chunks) {
    onBytes(chunk.length);
    if (first) {
      first = false;
      if (isZstd(chunk)) zstd = new Decompress((data) => { out.push(decoder.decode(data, { stream: true })); });
    }
    if (zstd) {
      zstd.push(chunk);
      if (out.length) { yield out.join(''); out = []; }
    } else {
      yield decoder.decode(chunk, { stream: true });
    }
  }
  if (zstd) zstd.push(new Uint8Array(0), true);
  out.push(decoder.decode());
  const rest = out.join('');
  if (rest) yield rest;
}

/** CSV lines, header first. */
async function* linesOf(text: AsyncIterable<string>): AsyncGenerator<string> {
  let carry = '';
  for await (const part of text) {
    const lines = (carry + part).split('\n');
    carry = lines.pop()!;
    for (const line of lines) yield line.endsWith('\r') ? line.slice(0, -1) : line;
  }
  if (carry) yield carry;
}

const SCHEMA = `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- pid is the row's place in the file. Lichess ids are random, and the file
  -- is sorted by id, so pid order is random with respect to rating and theme.
  CREATE TABLE puzzles (
    pid INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    fen TEXT NOT NULL,
    moves TEXT NOT NULL,
    rating INTEGER NOT NULL,
    rd INTEGER NOT NULL,
    popularity INTEGER NOT NULL,
    plays INTEGER NOT NULL,
    themes TEXT NOT NULL,
    openings TEXT NOT NULL,
    game TEXT NOT NULL
  );
  CREATE TABLE tags (
    tag INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('all', 'theme', 'opening')),
    name TEXT NOT NULL,
    puzzles INTEGER NOT NULL,
    UNIQUE(kind, name)
  );
  CREATE TABLE pool (
    tag INTEGER NOT NULL,
    band INTEGER NOT NULL,
    pid INTEGER NOT NULL,
    PRIMARY KEY (tag, band, pid)
  ) WITHOUT ROWID;
`;

/**
 * Build a puzzle library at `out` (replaced if it exists) from `source`: an
 * http(s) URL or a file path, zstd-compressed or plain CSV.
 */
export async function buildPuzzleDb(opts: {
  source: string;
  out: string;
  onProgress?: (p: ImportProgress) => void;
  signal?: AbortSignal;
}): Promise<ImportResult> {
  const started = Date.now();
  const scratchPath = `${opts.out}.scratch`;
  for (const f of [opts.out, `${opts.out}-journal`, scratchPath, `${scratchPath}-journal`]) rmSync(f, { force: true });

  const out = new Database(opts.out);
  try {
    // A half-built file is thrown away, never opened: no journal needed.
    out.pragma('journal_mode = OFF');
    out.pragma('synchronous = OFF');
    out.pragma('cache_size = -262144'); // 256 MB
    out.pragma('temp_store = FILE');
    out.exec(SCHEMA);
    out.prepare('ATTACH DATABASE ? AS scratch').run(scratchPath);
    out.exec('PRAGMA scratch.journal_mode = OFF; PRAGMA scratch.synchronous = OFF');
    out.exec('CREATE TABLE scratch.pool (tag INTEGER NOT NULL, band INTEGER NOT NULL, pid INTEGER NOT NULL)');

    const src = await openSource(opts.source, opts.signal);
    const progress: ImportProgress = { phase: 'download', bytes: 0, total: src.total, rows: 0 };
    let lastReport = 0;
    const report = (force = false) => {
      const now = Date.now();
      if (!force && now - lastReport < 500) return;
      lastReport = now;
      opts.onProgress?.({ ...progress });
    };

    const insertPuzzle = out.prepare('INSERT INTO puzzles (pid, id, fen, moves, rating, rd, popularity, plays, themes, openings, game) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const insertPool = out.prepare('INSERT INTO scratch.pool (tag, band, pid) VALUES (?, ?, ?)');
    // Tag ids are handed out as names turn up; 0 is "all".
    const tagIds = new Map<string, number>([['all:', 0]]);
    const tagCounts: number[] = [0];
    const tagOf = (kind: string, name: string) => {
      const key = `${kind}:${name}`;
      let id = tagIds.get(key);
      if (id === undefined) { id = tagIds.size; tagIds.set(key, id); tagCounts.push(0); }
      return id;
    };

    let col: Record<string, number> | null = null;
    let pid = 0, pooled = 0;
    let batch: string[][] = [];
    const flush = out.transaction((rows: string[][]) => {
      for (const f of rows) {
        const rating = Number(f[col!.Rating!]), rd = Number(f[col!.RatingDeviation!]);
        const popularity = Number(f[col!.Popularity!]), plays = Number(f[col!.NbPlays!]);
        const id = f[col!.PuzzleId!], fen = f[col!.FEN!], moves = f[col!.Moves!];
        if (!id || !fen || !moves || !Number.isFinite(rating)) continue;
        const themes = f[col!.Themes!] ?? '', openings = f[col!.OpeningTags!] ?? '';
        const game = (f[col!.GameUrl!] ?? '').replace(/^https?:\/\/lichess\.org\//, '');
        pid++;
        insertPuzzle.run(pid, id, fen, moves, rating, rd || 0, popularity || 0, plays || 0, themes, openings, game);
        // Even-length lines only: the opponent's move first, the line ends with yours.
        if (popularity < MIN_POPULARITY || plays < MIN_PLAYS || rd > MAX_RD || moves.split(' ').length % 2 !== 0) continue;
        const band = Math.floor(rating / BAND);
        pooled++;
        tagCounts[0]!++;
        insertPool.run(0, band, pid);
        for (const name of themes.split(' ')) {
          if (!name) continue;
          const t = tagOf('theme', name);
          tagCounts[t]!++;
          insertPool.run(t, band, pid);
        }
        for (const name of openings.split(' ')) {
          if (!name) continue;
          const t = tagOf('opening', name);
          tagCounts[t]!++;
          insertPool.run(t, band, pid);
        }
      }
    });

    for await (const line of linesOf(textOf(src, (n) => { progress.bytes += n; }))) {
      if (!col) {
        const header = line.split(',');
        col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
        for (const need of ['PuzzleId', 'FEN', 'Moves', 'Rating', 'RatingDeviation', 'Popularity', 'NbPlays', 'Themes', 'GameUrl', 'OpeningTags']) {
          if (!(need in col)) throw new Error(`not a Lichess puzzle CSV: no ${need} column in "${line.slice(0, 80)}"`);
        }
        continue;
      }
      if (!line) continue;
      // No field contains a comma: themes and opening tags are space-separated.
      batch.push(line.split(','));
      if (batch.length >= 5000) {
        flush(batch);
        batch = [];
        progress.rows = pid;
        report();
      }
    }
    flush(batch);
    progress.rows = pid;
    if (pid === 0) throw new Error('the file has no puzzles');

    progress.phase = 'index';
    report(true);
    out.exec('CREATE UNIQUE INDEX puzzles_id ON puzzles(id)');
    // Sorted, so the WITHOUT ROWID tree is packed full.
    out.exec('INSERT INTO pool (tag, band, pid) SELECT tag, band, pid FROM scratch.pool ORDER BY tag, band, pid');
    out.exec('DETACH DATABASE scratch');
    rmSync(scratchPath, { force: true });

    const insertTag = out.prepare('INSERT INTO tags (tag, kind, name, puzzles) VALUES (?, ?, ?, ?)');
    out.transaction(() => {
      for (const [key, id] of tagIds) {
        const [kind, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        insertTag.run(id, kind, name, tagCounts[id]);
      }
    })();

    progress.phase = 'finish';
    report(true);
    const themes = [...tagIds.keys()].filter((k) => k.startsWith('theme:')).length;
    const openings = [...tagIds.keys()].filter((k) => k.startsWith('opening:')).length;
    const meta: Record<string, string> = {
      format: String(PUZZLE_DB_FORMAT),
      imported_at: new Date().toISOString(),
      source: opts.source,
      last_modified: src.lastModified ?? '',
      etag: src.etag ?? '',
      puzzles: String(pid),
      pool: String(pooled),
      themes: String(themes),
      openings: String(openings),
    };
    const insertMeta = out.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(meta)) insertMeta.run(k, v);
    out.exec('ANALYZE');
    // Readers open it read-only; DELETE mode means no -wal file next to it.
    out.pragma('journal_mode = DELETE');
    out.close();
    return { puzzles: pid, pool: pooled, themes, openings, lastModified: src.lastModified, etag: src.etag, ms: Date.now() - started };
  } catch (err) {
    try { out.close(); } catch { /* ignore */ }
    for (const f of [opts.out, scratchPath]) rmSync(f, { force: true });
    throw err;
  }
}

/** Put a finished build live: an atomic rename over the old file. Close any
 *  open handle on `live` first and reopen it after. */
export function swapPuzzleDb(built: string, live: string): void {
  if (!existsSync(built)) throw new Error('no built puzzle library to swap in');
  // A journal left by the old file must not be applied to the new one.
  for (const f of [`${live}-journal`, `${live}-wal`, `${live}-shm`]) rmSync(f, { force: true });
  renameSync(built, live);
}
