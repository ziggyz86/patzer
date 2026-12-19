// VAPID identity for Web Push. Like the session secret, the key pair is made
// on first use and kept next to the database (`.vapid-keys.json`), so every
// browser subscription keeps working across restarts and upgrades — a new
// key pair would silently orphan all of them. Environment overrides:
//   VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY  both, or neither
//   VAPID_SUBJECT                         mailto: or https: contact for the push services

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import webpush from 'web-push';
import { config } from '../config.js';
import { getSetting } from '../db.js';

export interface VapidDetails { subject: string; publicKey: string; privateKey: string }

let cached: VapidDetails | null = null;

function loadKeys(): { publicKey: string; privateKey: string } {
  const pub = (process.env.VAPID_PUBLIC_KEY ?? '').trim();
  const priv = (process.env.VAPID_PRIVATE_KEY ?? '').trim();
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  if (pub || priv) console.warn('[push] VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together; using the stored key pair');

  const file = resolve(dirname(config.dbPath), '.vapid-keys.json');
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as { publicKey?: string; privateKey?: string };
      if (stored.publicKey && stored.privateKey) return { publicKey: stored.publicKey, privateKey: stored.privateKey };
    } catch { /* unreadable: fall through and replace it */ }
    console.warn('[push] .vapid-keys.json is unreadable; generating a new key pair (existing subscriptions will stop receiving)');
  }
  const keys = webpush.generateVAPIDKeys();
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

// Push services (Apple's in particular) want a real contact: a mailto: or an
// https: URL, never localhost. The public site address is the natural one.
function loadSubject(): string {
  const env = (process.env.VAPID_SUBJECT ?? '').trim();
  if (env) return env;
  const base = (getSetting('public_base_url') ?? process.env.PUBLIC_BASE_URL ?? '').trim();
  if (/^https:\/\//i.test(base) && !/^https:\/\/localhost\b/i.test(base)) return base.replace(/\/+$/, '');
  console.warn('[push] set VAPID_SUBJECT (mailto:you@example.org) or an https PUBLIC_BASE_URL; Apple devices may reject pushes without one');
  return 'mailto:patzer@example.com';
}

export function vapidDetails(): VapidDetails {
  if (!cached) cached = { ...loadKeys(), subject: loadSubject() };
  return cached;
}
