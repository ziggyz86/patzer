// Web Push settings: the VAPID public key a browser subscribes with, the
// devices you subscribed, which events notify you, and a test send.
//
//   GET    /api/push/config             { public_key }
//   POST   /api/push/subscribe          a browser PushSubscription (toJSON())
//   POST   /api/push/unsubscribe        { endpoint } — this browser turned it off
//   GET    /api/push/subscriptions      your devices
//   DELETE /api/push/subscriptions/:id  remove one
//   GET    /api/push/prefs              per-event toggles
//   PATCH  /api/push/prefs              change some of them
//   POST   /api/push/test               notify every device you have

import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { vapidDetails } from '../push/vapid.js';
import { sendToUser } from '../push/send.js';
import { APP_NAME } from '../branding.js';
import {
  PUSH_EVENTS, deleteSubscription, deleteSubscriptionByEndpoint, prefsOf, savePrefs, saveSubscription, subscriptionsOf,
} from '../push/store.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/config', (c) => c.json({ public_key: vapidDetails().publicKey }));

const subscribeSchema = z.object({
  endpoint: z.string().url().max(2000).refine((u) => u.startsWith('https://'), 'https only'),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

router.post('/subscribe', async (c) => {
  const me = c.get('user');
  const parsed = subscribeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const ua = (c.req.header('user-agent') ?? '').slice(0, 300) || null;
  const id = saveSubscription(me.id, { endpoint: parsed.data.endpoint, ...parsed.data.keys }, ua);
  return c.json({ id });
});

router.post('/unsubscribe', async (c) => {
  const me = c.get('user');
  const body = await c.req.json().catch(() => null) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== 'string') return c.json({ error: 'invalid_input' }, 400);
  deleteSubscriptionByEndpoint(me.id, body.endpoint);
  return c.json({ ok: true });
});

router.get('/subscriptions', (c) => {
  const me = c.get('user');
  const subscriptions = subscriptionsOf(me.id).map((s) => ({
    id: s.id,
    // The endpoint is a capability URL; the page only needs to recognise its own.
    endpoint: s.endpoint,
    service: hostOf(s.endpoint),
    user_agent: s.user_agent,
    created_at: s.created_at,
    last_success_at: s.last_success_at,
  }));
  return c.json({ subscriptions });
});

router.delete('/subscriptions/:id', (c) => {
  const me = c.get('user');
  const ok = deleteSubscription(me.id, Number(c.req.param('id')));
  return ok ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
});

router.get('/prefs', (c) => c.json({ prefs: prefsOf(c.get('user').id) }));

const prefsSchema = z.object(Object.fromEntries(PUSH_EVENTS.map((k) => [k, z.boolean().optional()]))).strict();

router.patch('/prefs', async (c) => {
  const me = c.get('user');
  const parsed = prefsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  return c.json({ prefs: savePrefs(me.id, parsed.data as Record<string, boolean>) });
});

router.post('/test', async (c) => {
  const me = c.get('user');
  const summary = await sendToUser(me.id, 'test', {
    title: `${APP_NAME} notifications work`,
    body: `This is how a move from a friend will reach you, ${me.profile.display_name}`,
    url: '/settings',
    tag: 'test',
  }, { ttlSeconds: 600 });
  return c.json(summary);
});

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return ''; }
}

export default router;
