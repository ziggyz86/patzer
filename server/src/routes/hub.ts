// GET /api/hub/feed?since=<ISO>: the Ziggy Games dashboard reads players and activity here over the
// internal network. Bearer HUB_TOKEN, no session; off (404) when HUB_TOKEN is unset.
import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { buildFeed } from '../hub/feed.js';

const router = new Hono();
const digest = (s: string) => createHash('sha256').update(s).digest();

router.get('/feed', (c) => {
  const token = (process.env.HUB_TOKEN ?? '').trim();
  if (!token) return c.json({ error: 'not_found' }, 404);
  const header = c.req.header('authorization') ?? '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!timingSafeEqual(digest(given), digest(token))) return c.json({ error: 'unauthorized' }, 401);
  const q = c.req.query('since');
  const since = q ? new Date(q) : new Date(0);
  if (Number.isNaN(since.getTime())) return c.json({ error: 'bad_since' }, 400);
  return c.json(buildFeed(since));
});

export default router;
