// Admin → System → Puzzle library: import the whole Lichess puzzle database
// and keep it fresh (see puzzleRefresh.ts).
//
//   GET   /api/admin/puzzles          the library, the running or last import, the refresh toggle
//   POST  /api/admin/puzzles/import   start an import (409 while one runs)
//   POST  /api/admin/puzzles/cancel   stop the running import; the old library stays
//   PATCH /api/admin/puzzles          { auto_refresh }

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAdmin } from '../auth/middleware.js';
import { libraryInfo, puzzleDbPath } from '../chess/puzzleLibrary.js';
import { PUZZLE_SOURCE, autoRefreshEnabled, autoRefreshEnv, cancelImport, importJob, setAutoRefresh, startImport } from '../puzzleRefresh.js';

const router = new Hono();
router.use('*', requireAdmin);

function status() {
  return {
    library: libraryInfo(),
    path: puzzleDbPath,
    source: PUZZLE_SOURCE,
    job: importJob(),
    auto_refresh: autoRefreshEnabled(),
    // Set by PUZZLE_AUTO_REFRESH: the toggle can't change it.
    auto_refresh_env: autoRefreshEnv() !== null,
  };
}

router.get('/', (c) => c.json(status()));

router.post('/import', (c) => {
  const { started } = startImport('admin');
  if (!started) return c.json({ error: 'already_running', ...status() }, 409);
  return c.json(status());
});

router.post('/cancel', (c) => {
  cancelImport();
  return c.json(status());
});

const patchSchema = z.object({ auto_refresh: z.boolean() });

router.patch('/', async (c) => {
  const parsed = patchSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  setAutoRefresh(parsed.data.auto_refresh);
  return c.json(status());
});

export default router;
