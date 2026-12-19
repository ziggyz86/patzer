// Worker-thread entry of a puzzle library import (see puzzleRefresh.ts): builds
// the file and reports progress, leaving the server's own thread free.

import { parentPort, workerData } from 'node:worker_threads';
import { buildPuzzleDb } from './puzzleImport.js';

const { source, out } = workerData as { source: string; out: string };

buildPuzzleDb({ source, out, onProgress: (progress) => parentPort!.postMessage({ type: 'progress', progress }) })
  .then((result) => parentPort!.postMessage({ type: 'done', result }))
  .catch((err: Error) => parentPort!.postMessage({ type: 'error', error: err.message }));
