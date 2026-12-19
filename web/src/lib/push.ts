import { api } from '../api';

// Web Push on this device: the service worker (public/sw.js) shows what the
// server sends; this file subscribes the browser and tells the server.

export type PushSupport = 'ok' | 'insecure' | 'ios-install' | 'unsupported';

/** iPhone / iPad, including iPadOS that reports itself as a Mac. */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  // Safari on iOS only offers Web Push to an app added to the Home Screen.
  if (isIos() && !isStandalone()) return 'ios-install';
  return capable ? 'ok' : 'unsupported';
}

function urlBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Ask for permission, subscribe this browser and register it with the
 *  server. Call it from a tap: iOS only shows the prompt for a user gesture,
 *  which is why the permission request comes before anything else. */
export async function enablePush(): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('denied');
  const reg = await registration();
  const { public_key } = await api.get<{ public_key: string }>('/api/push/config');
  const key = urlBase64ToBytes(public_key);
  let sub = await reg.pushManager.getSubscription();
  // Made with another server key (keys replaced): it can't be used any more.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api.post('/api/push/subscribe', sub.toJSON());
  return sub;
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe().catch(() => false);
}

/** On start-up: if this browser is subscribed, tell the server again, so the
 *  device follows whoever is signed in here and a pruned row comes back. */
export async function resyncPushSubscription(): Promise<void> {
  try {
    if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
    const sub = await currentSubscription();
    if (sub) await api.post('/api/push/subscribe', sub.toJSON());
  } catch { /* best effort */ }
}

/** On sign-out: stop sending this account's notifications here. The browser
 *  keeps its subscription, and the next account to sign in takes it over. */
export async function detachPushSubscription(): Promise<void> {
  try {
    const sub = await currentSubscription();
    if (sub) await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint });
  } catch { /* best effort */ }
}

/** "iPhone · Safari" from a stored user agent. */
export function describeDevice(ua: string | null): string {
  if (!ua) return '?';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, browser].filter(Boolean).join(' · ') || ua.slice(0, 40);
}
