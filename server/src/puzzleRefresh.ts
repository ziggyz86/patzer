// Importing and refreshing the full puzzle library (Admin → System).
//
// An import runs in a worker thread (chess/puzzleImportWorker.ts): building a
// six-million-row SQLite file takes minutes of CPU, and the game clocks and
// WebSockets on this thread must not notice. The worker builds into
// `<puzzles.db>.importing`; only when it has finished does this thread close
// the live library, rename the new file over it and let the next request open
// it. One import at a time.
//
// The automatic monthly refresh (PUZZLE_AUTO_REFRESH, or the admin toggle when
// that isn't set) looks twice a day whether Lichess has published a newer file
// (its Last-Modified) and imports it when it has.

import { Worker } from 'node:worker_threads';
import { existsSync, rmSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSetting, setSetting } from './db.js';
import { buildPuzzleDb, swapPuzzleDb, type ImportProgress, type ImportResult } from './chess/puzzleImport.js';
import { closeLibrary, libraryInfo, puzzleDbPath } from './chess/puzzleLibrary.js';

export const PUZZLE_SOURCE = process.env.PUZZLE_DB_SOURCE?.trim() || 'https://database.lichess.org/lichess_db_puzzle.csv.zst';

export interface ImportJob {
  state: 'running' | 'done' | 'error' | 'cancelled';
  trigger: 'admin' | 'auto';
  started_at: string;
  finished_at: string | null;
  progress: ImportProgress | null;
  result: ImportResult | null;
  error: string | null;
}

let job: ImportJob | null = null;
let cancel: (() => void) | null = null;

export function importJob(): ImportJob | null {
  return job;
}

/** PUZZLE_AUTO_REFRESH when set (true/false), else the admin toggle. */
export function autoRefreshEnv(): boolean | null {
  const raw = process.env.PUZZLE_AUTO_REFRESH?.trim();
  if (!raw) return null;
  return /^(1|true|yes|on)$/i.test(raw);
}

export function autoRefreshEnabled(): boolean {
  return autoRefreshEnv() ?? getSetting('puzzle_auto_refresh') === '1';
}

export function setAutoRefresh(on: boolean): void {
  setSetting('puzzle_auto_refresh', on ? '1' : '0');
}

type Runner = (source: string, out: string, onProgress: (p: ImportProgress) => void) => { done: Promise<ImportResult>; cancel: () => void };

/** Build in a worker thread: the compiled .js in the image. Under
 *  `npm run dev` it is the .ts file, and the worker registers tsx itself. */
const workerRunner: Runner = (source, out, onProgress) => {
  const ext = extname(fileURLToPath(import.meta.url));
  const entry = new URL(`./chess/puzzleImportWorker${ext}`, import.meta.url);
  const worker = ext === '.ts'
    ? new Worker(`import('tsx/esm/api').then((tsx) => { tsx.register(); return import(${JSON.stringify(entry.href)}); });`, { eval: true, workerData: { source, out } })
    : new Worker(entry, { workerData: { source, out } });
  const done = new Promise<ImportResult>((resolve, reject) => {
    worker.on('message', (m: { type: 'progress'; progress: ImportProgress } | { type: 'done'; result: ImportResult } | { type: 'error'; error: string }) => {
      if (m.type === 'progress') onProgress(m.progress);
      else if (m.type === 'done') resolve(m.result);
      else reject(new Error(m.error));
    });
    worker.on('error', reject);
    worker.on('exit', (code) => reject(new Error(`import stopped (exit ${code})`)));
  });
  return { done, cancel: () => { void worker.terminate(); } };
};

/** Build on this thread — for the tests, which have no compiled worker. */
export const inProcessRunner: Runner = (source, out, onProgress) => {
  const ac = new AbortController();
  return { done: buildPuzzleDb({ source, out, onProgress, signal: ac.signal }), cancel: () => ac.abort() };
};

/** Start an import unless one is running. Resolves when it has ended. */
export function startImport(trigger: ImportJob['trigger'] = 'admin', runner: Runner = workerRunner, source = PUZZLE_SOURCE): { started: boolean; done: Promise<void> } {
  if (job?.state === 'running') return { started: false, done: Promise.resolve() };
  const out = `${puzzleDbPath}.importing`;
  const current: ImportJob = { state: 'running', trigger, started_at: new Date().toISOString(), finished_at: null, progress: null, result: null, error: null };
  job = current;
  let cancelled = false;
  const run = runner(source, out, (p) => { current.progress = p; });
  cancel = () => { cancelled = true; run.cancel(); };
  const done = run.done.then((result) => {
    if (cancelled) throw new Error('cancelled');
    closeLibrary();
    swapPuzzleDb(out, puzzleDbPath);
    current.result = result;
    current.state = 'done';
    console.log(`[puzzles] imported ${result.puzzles} puzzles (${result.pool} in the pool) in ${Math.round(result.ms / 1000)} s`);
  }).catch((err: Error) => {
    rmSync(out, { force: true });
    rmSync(`${out}.scratch`, { force: true });
    current.state = cancelled ? 'cancelled' : 'error';
    current.error = cancelled ? null : err.message;
    if (!cancelled) console.warn(`[puzzles] import failed: ${err.message}`);
  }).finally(() => {
    current.finished_at = new Date().toISOString();
    cancel = null;
  });
  return { started: true, done };
}

export function cancelImport(): boolean {
  if (job?.state !== 'running' || !cancel) return false;
  cancel();
  return true;
}

/** Is there a newer file than the library we have? Unknown counts as no,
 *  except when there is no library at all. */
export async function sourceIsNewer(source = PUZZLE_SOURCE): Promise<boolean> {
  const info = libraryInfo();
  if (!info) return true;
  let stamp: string | null;
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { method: 'HEAD' });
    if (!res.ok) return false;
    stamp = res.headers.get('last-modified');
  } else {
    const path = source.startsWith('file://') ? fileURLToPath(source) : source;
    stamp = existsSync(path) ? statSync(path).mtime.toUTCString() : null;
  }
  return stamp !== null && stamp !== info.last_modified;
}

const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;

/** The automatic refresh: a first look a few minutes after start, then twice
 *  a day. Does nothing while it is off. */
export function startPuzzleAutoRefresh(): void {
  const check = async () => {
    if (!autoRefreshEnabled() || job?.state === 'running') return;
    try {
      if (await sourceIsNewer()) startImport('auto');
    } catch (err) {
      console.warn(`[puzzles] refresh check failed: ${(err as Error).message}`);
    }
  };
  setTimeout(check, 5 * 60 * 1000).unref();
  setInterval(check, CHECK_EVERY_MS).unref();
}
