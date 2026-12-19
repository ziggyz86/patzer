// Deliver a notification to every device a user subscribed. The payload is
// what the service worker (web/public/sw.js) shows: title, body, the page to
// open on a tap, and a tag — a newer notification with the same tag (one per
// game) replaces the older one instead of stacking up.

import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { vapidDetails } from './vapid.js';
import { markDelivered, prefsOf, pruneSubscription, subscriptionsOf, type PushEvent } from './store.js';

export interface PushMessage {
  title: string;
  body: string;
  /** Same-origin path to open when the notification is tapped. */
  url: string;
  tag: string;
}

export interface SendOptions {
  /** How long the push service may hold it for an offline device. */
  ttlSeconds?: number;
}

export type PushTransport = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { TTL: number; topic: string; urgency: 'normal' | 'high' },
) => Promise<{ statusCode: number }>;

const webPushTransport: PushTransport = (sub, payload, options) =>
  webpush.sendNotification(sub, payload, { ...options, vapidDetails: vapidDetails() });

let transport: PushTransport = webPushTransport;

/** Tests swap the network out. Pass null to restore web-push. */
export function setPushTransport(t: PushTransport | null): void {
  transport = t ?? webPushTransport;
}

// The push service also collapses undelivered messages by Topic, so a phone
// that was off all night gets the latest move per game, not each one. A topic
// is at most 32 URL-safe base64 characters.
export function requestOptions(tag: string, ttlSeconds = 2 * 86_400): { TTL: number; topic: string; urgency: 'normal' } {
  return { TTL: ttlSeconds, topic: createHash('sha256').update(tag).digest('base64url').slice(0, 32), urgency: 'normal' };
}

export interface SendSummary { sent: number; pruned: number; failed: number }

/** Send to every subscription of `userId`, unless they turned `event` off.
 *  `test` ignores the toggles. Never throws: a push failure must not break
 *  the move or challenge that triggered it. */
export async function sendToUser(userId: number, event: PushEvent | 'test', msg: PushMessage, opts: SendOptions = {}): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, pruned: 0, failed: 0 };
  try {
    if (event !== 'test' && !prefsOf(userId)[event]) return summary;
    const subs = subscriptionsOf(userId);
    if (subs.length === 0) return summary;
    const payload = JSON.stringify(msg);
    const options = requestOptions(msg.tag, opts.ttlSeconds);
    await Promise.all(subs.map(async (s) => {
      try {
        await transport({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, options);
        markDelivered(s.id);
        summary.sent++;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          pruneSubscription(s.id);
          summary.pruned++;
        } else {
          summary.failed++;
          console.warn(`[push] delivery to subscription ${s.id} failed`, status ?? (err as Error).message);
        }
      }
    }));
  } catch (err) {
    console.warn('[push] send failed', err);
  }
  return summary;
}
