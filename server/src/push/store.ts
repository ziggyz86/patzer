// Push subscriptions (one per browser) and per-user event toggles.

import { db } from '../db.js';

export const PUSH_EVENTS = ['challenge', 'move', 'deadline', 'offer', 'game_over'] as const;
export type PushEvent = typeof PUSH_EVENTS[number];
export type PushPrefs = Record<PushEvent, boolean>;

export interface StoredSubscription {
  id: number;
  user_id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string;
  last_success_at: string | null;
}

/** Save a browser's subscription for `userId`. The endpoint is unique per
 *  browser, so a second account signing in on the same device takes it over. */
export function saveSubscription(userId: number, sub: { endpoint: string; p256dh: string; auth: string }, userAgent: string | null): number {
  db.prepare(`
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      user_agent = excluded.user_agent
  `).run(userId, sub.endpoint, sub.p256dh, sub.auth, userAgent);
  const row = db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(sub.endpoint) as { id: number };
  return row.id;
}

export function subscriptionsOf(userId: number): StoredSubscription[] {
  return db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at, id').all(userId) as StoredSubscription[];
}

export function deleteSubscription(userId: number, id: number): boolean {
  return db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

export function deleteSubscriptionByEndpoint(userId: number, endpoint: string): boolean {
  return db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId).changes > 0;
}

/** The push service says this subscription is gone (404 / 410). */
export function pruneSubscription(id: number): void {
  db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
}

export function markDelivered(id: number): void {
  db.prepare(`UPDATE push_subscriptions SET last_success_at = datetime('now') WHERE id = ?`).run(id);
}

const DEFAULT_PREFS: PushPrefs = { challenge: true, move: true, deadline: true, offer: true, game_over: true };

export function prefsOf(userId: number): PushPrefs {
  const row = db.prepare('SELECT prefs_json FROM push_prefs WHERE user_id = ?').get(userId) as { prefs_json: string } | undefined;
  let stored: Partial<Record<string, unknown>> = {};
  try { stored = row ? JSON.parse(row.prefs_json) : {}; } catch { /* treat as defaults */ }
  const out = { ...DEFAULT_PREFS };
  for (const k of PUSH_EVENTS) if (typeof stored[k] === 'boolean') out[k] = stored[k] as boolean;
  return out;
}

export function savePrefs(userId: number, patch: Partial<PushPrefs>): PushPrefs {
  const next = { ...prefsOf(userId) };
  for (const k of PUSH_EVENTS) if (typeof patch[k] === 'boolean') next[k] = patch[k]!;
  db.prepare(`INSERT INTO push_prefs (user_id, prefs_json) VALUES (?, ?)
              ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json`)
    .run(userId, JSON.stringify(next));
  return next;
}
