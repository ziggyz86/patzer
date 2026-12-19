import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// public/sw.js runs in a service worker, outside the app bundle. Run it
// against a stand-in `self` and check what it does with a push and a tap.
const code = readFileSync(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8');

function load(tabs: { url: string; focus: ReturnType<typeof vi.fn>; navigate: ReturnType<typeof vi.fn> }[] = []) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const self = {
    location: { origin: 'https://chess.example' },
    addEventListener: (type: string, fn: (e: unknown) => void) => { handlers[type] = fn; },
    skipWaiting: vi.fn(),
    registration: { showNotification: vi.fn(() => Promise.resolve()) },
    clients: { claim: vi.fn(), matchAll: vi.fn(async () => tabs), openWindow: vi.fn(async () => null) },
  };
  new Function('self', code)(self);
  return { self, handlers };
}

async function fire(handler: (e: unknown) => void, extra: Record<string, unknown>) {
  let done: Promise<unknown> = Promise.resolve();
  handler({ waitUntil: (p: Promise<unknown>) => { done = p; }, ...extra });
  await done;
}

describe('service worker', () => {
  it('shows the pushed notification, tagged per game', async () => {
    const { self, handlers } = load();
    const payload = { title: 'Mom moved (Nf3)', body: 'Your turn vs Mom', url: '/play?game=7', tag: 'game-pvp-1' };
    await fire(handlers.push!, { data: { json: () => payload, text: () => JSON.stringify(payload) } });
    expect(self.registration.showNotification).toHaveBeenCalledWith('Mom moved (Nf3)', expect.objectContaining({
      body: 'Your turn vs Mom', tag: 'game-pvp-1', renotify: true, data: { url: '/play?game=7' },
    }));
  });

  it('a tap focuses the tab already on that game', async () => {
    const onGame = { url: 'https://chess.example/play?game=7', focus: vi.fn(), navigate: vi.fn() };
    const other = { url: 'https://chess.example/', focus: vi.fn(), navigate: vi.fn() };
    const { self, handlers } = load([other, onGame]);
    const close = vi.fn();
    await fire(handlers.notificationclick!, { notification: { close, data: { url: '/play?game=7' } } });
    expect(close).toHaveBeenCalled();
    expect(onGame.focus).toHaveBeenCalled();
    expect(other.navigate).not.toHaveBeenCalled();
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it('otherwise reuses an open tab, or opens the game', async () => {
    const other = { url: 'https://chess.example/review', focus: vi.fn(), navigate: vi.fn(async () => null) };
    let sw = load([other]);
    await fire(sw.handlers.notificationclick!, { notification: { close: vi.fn(), data: { url: '/play?game=7' } } });
    expect(other.focus).toHaveBeenCalled();
    expect(other.navigate).toHaveBeenCalledWith('https://chess.example/play?game=7');

    sw = load([]);
    await fire(sw.handlers.notificationclick!, { notification: { close: vi.fn(), data: { url: '/play?game=7' } } });
    expect(sw.self.clients.openWindow).toHaveBeenCalledWith('https://chess.example/play?game=7');
  });
});
