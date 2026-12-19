import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, BellOff, Send, Trash2, Smartphone } from 'lucide-react';
import { api } from '../api';
import { currentSubscription, describeDevice, disablePush, enablePush, pushSupport } from '../lib/push';

// Settings → Notifications. Saves on every change, unlike the profile form
// above it: a subscription lives in the browser and on the server at once,
// and there is nothing for a Save button to batch.

const EVENTS = ['challenge', 'move', 'deadline', 'offer', 'game_over'] as const;
type Event = typeof EVENTS[number];
type Prefs = Record<Event, boolean>;

interface Device { id: number; endpoint: string; service: string; user_agent: string | null; created_at: string; last_success_at: string | null }

export default function NotificationSettings() {
  const { t } = useTranslation();
  const support = pushSupport();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [p, d] = await Promise.all([
        api.get<{ prefs: Prefs }>('/api/push/prefs'),
        api.get<{ subscriptions: Device[] }>('/api/push/subscriptions'),
      ]);
      if (p?.prefs) setPrefs(p.prefs);
      if (d?.subscriptions) setDevices(d.subscriptions);
    } catch { /* leave the section empty */ }
    try { setEndpoint((await currentSubscription())?.endpoint ?? null); } catch { setEndpoint(null); }
  }
  useEffect(() => { void load(); }, []);

  const enabledHere = !!endpoint && devices.some((d) => d.endpoint === endpoint);

  async function enable() {
    setBusy(true); setError(null); setNote(null);
    try {
      await enablePush();
      await load();
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg === 'denied' || (typeof Notification !== 'undefined' && Notification.permission === 'denied')
        ? t('push.denied') : t('push.error', { message: msg }));
    } finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true); setNote(null);
    try { await disablePush(); await load(); } finally { setBusy(false); }
  }

  async function sendTest() {
    setBusy(true); setNote(null); setError(null);
    try {
      const r = await api.post<{ sent: number }>('/api/push/test');
      setNote(r.sent > 0 ? t('push.testSent', { count: r.sent }) : t('push.testNone'));
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  }

  async function toggle(k: Event, v: boolean) {
    setPrefs((p) => (p ? { ...p, [k]: v } : p));
    try {
      const r = await api.patch<{ prefs: Prefs }>('/api/push/prefs', { [k]: v });
      if (r?.prefs) setPrefs(r.prefs);
    } catch { void load(); }
  }

  async function remove(d: Device) {
    // Removing this browser also unsubscribes it, or it would just come back.
    if (d.endpoint === endpoint) await disablePush();
    else await api.del(`/api/push/subscriptions/${d.id}`).catch(() => undefined);
    await load();
  }

  return (
    <section className="card overflow-hidden" data-testid="notification-settings">
      <div className="section-header">
        <div className="section-icon bg-green-500/15 text-green-600"><Bell className="h-4 w-4" /></div>
        <div>
          <div className="section-title">{t('push.title')}</div>
          <div className="section-desc">{t('push.desc')}</div>
        </div>
      </div>
      <div className="space-y-4 p-5">
        {/* Said on every device: you may be setting up for a phone you'll pick up later. */}
        {support === 'ios-install'
          ? <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">{t('push.iosHint')}</p>
          : <p className="text-xs text-ink-500">{t('push.iosHint')}</p>}
        {support === 'insecure' && <p className="text-sm text-ink-500">{t('push.insecure')}</p>}
        {support === 'unsupported' && <p className="text-sm text-ink-500">{t('push.unsupported')}</p>}
        {support === 'ok' && (
          <div className="flex flex-wrap items-center gap-2">
            {enabledHere ? (
              <>
                <span className="text-sm text-green-600">{t('push.enabledHere')}</span>
                <button onClick={disable} disabled={busy} className="btn-ghost text-sm"><BellOff className="h-4 w-4" />{t('push.disable')}</button>
              </>
            ) : (
              <button onClick={enable} disabled={busy} className="btn-primary text-sm"><Bell className="h-4 w-4" />{t('push.enable')}</button>
            )}
          </div>
        )}
        {(devices.length > 0 || support === 'ok') && (
          <button onClick={sendTest} disabled={busy || devices.length === 0} className="btn-secondary text-sm"><Send className="h-4 w-4" />{t('push.test')}</button>
        )}
        {note && <p className="text-sm text-accent-600" aria-live="polite">{note}</p>}
        {error && <p className="text-sm text-bad" aria-live="polite">{error}</p>}

        {prefs && (
          <div>
            <div className="label mb-2">{t('push.events')}</div>
            <div className="space-y-1.5">
              {EVENTS.map((k) => (
                <label key={k} className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={prefs[k]} onChange={(e) => void toggle(k, e.target.checked)} />
                  <span className="text-sm">{t(`push.event.${k}`)}</span>
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-500">{t('push.liveNote')}</p>
          </div>
        )}

        <div>
          <div className="label mb-2">{t('push.devices')}</div>
          {devices.length === 0 ? <p className="text-sm text-ink-500">{t('push.noDevices')}</p> : (
            <ul className="space-y-1.5">
              {devices.map((d) => (
                <li key={d.id} className="flex items-center gap-3 text-sm">
                  <Smartphone className="h-4 w-4 shrink-0 text-chesscom-500" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {describeDevice(d.user_agent)}{d.endpoint === endpoint && <span className="font-normal text-ink-500"> ({t('push.thisDevice')})</span>}
                    </div>
                    <div className="text-xs text-ink-500">
                      {d.last_success_at ? t('push.lastDelivered', { when: fmtDate(d.last_success_at) }) : t('push.neverDelivered')}
                    </div>
                  </div>
                  <button onClick={() => void remove(d)} className="btn-ghost shrink-0 text-xs"><Trash2 className="h-3.5 w-3.5" />{t('push.remove')}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

// SQLite datetime('now') is UTC without a zone marker.
function fmtDate(s: string): string {
  const d = new Date(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
