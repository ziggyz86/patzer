// End-to-end drive of correspondence PvP and its notifications against a real
// server on a throwaway database: a challenge to someone who is offline, moves
// made with the other side away, offers that outlive the session, "your
// games", the deadline sweep, and which events push (and which are skipped
// because the game is open in front of you). The push services are replaced
// by a recorder in this process. Not part of `npm test` — run it with
// `npx tsx server/test/e2e/correspondence.ts`.

import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const PORT = Number(process.env.PORT ?? 8896);
const BASE = `http://127.0.0.1:${PORT}`;
process.env.PORT = String(PORT);
process.env.HOST = '127.0.0.1';
const dbPath = process.env.DB_PATH ?? join(tmpdir(), `patzer-e2e-corr-${process.pid}.db`);
process.env.DB_PATH = dbPath;
for (const suffix of ['', '-wal', '-shm']) { try { rmSync(dbPath + suffix, { force: true }); } catch { /* ignore */ } }

let failures = 0;
function check(cond: unknown, label: string) {
  if (cond) console.log(`  ok   ${label}`);
  else { failures++; console.log(`  FAIL ${label}`); }
}

async function api(path: string, body?: unknown, cookie?: string, method?: string): Promise<{ status: number; json: any; cookie?: string }> {
  const res = await fetch(BASE + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'patzer', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie') ?? undefined;
  let json: any = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

class Client {
  msgs: any[] = [];
  ws: WebSocket;
  constructor(path: string, cookie: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: { Cookie: cookie } });
    this.ws.on('message', (raw) => this.msgs.push(JSON.parse(raw.toString())));
  }
  open() { return new Promise<void>((res, rej) => { this.ws.once('open', () => res()); this.ws.once('error', rej); }); }
  send(type: string, extra: Record<string, unknown> = {}) { this.ws.send(JSON.stringify({ type, ...extra })); }
  async wait(type: string, timeoutMs = 4000): Promise<any> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const i = this.msgs.findIndex((m) => m.type === type);
      if (i >= 0) return this.msgs.splice(i, 1)[0];
      await sleep(25);
    }
    throw new Error(`timeout waiting for ${type}; have ${JSON.stringify(this.msgs)}`);
  }
  async close() { this.ws.close(); await sleep(100); }
}

const pushes: { endpoint: string; title: string; body: string; url: string; tag: string }[] = [];
const pushesTo = (who: string) => pushes.filter((p) => p.endpoint.endsWith(`/${who}`));
function takePushes() { const out = pushes.splice(0); return out; }

async function main() {
  const { setPushTransport } = await import('../../src/push/send.js');
  setPushTransport(async (sub, payload) => {
    pushes.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
    return { statusCode: 201 };
  });
  await import('../../src/index.js');
  const { db } = await import('../../src/db.js');
  const play = await import('../../src/ws/play.js');
  await sleep(800);

  console.log('setup: alice and bob, both with a subscribed phone');
  const admin = await api('/api/setup/init', { username: 'alice', password: 'alicepassword1', display_name: 'Alice' });
  const aliceCookie = admin.cookie!;
  await api('/api/admin/users', { username: 'bob', password: 'bobpassword12', display_name: 'Bob', role: 'user' }, aliceCookie);
  const bobLogin = await api('/api/auth/login', { username: 'bob', password: 'bobpassword12' });
  const bobCookie = bobLogin.cookie!;
  const bobId = bobLogin.json?.user?.id;
  const keys = { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' };
  const subA = await api('/api/push/subscribe', { endpoint: 'https://push.example/alice', keys }, aliceCookie);
  const subB = await api('/api/push/subscribe', { endpoint: 'https://push.example/bob', keys }, bobCookie);
  check(subA.status === 200 && subB.status === 200, 'both subscribe');
  check((await api('/api/push/config', undefined, aliceCookie)).json?.public_key?.length > 60, 'a VAPID public key is served');
  const test = await api('/api/push/test', {}, aliceCookie);
  check(test.json?.sent === 1 && pushesTo('alice').length === 1, 'test notification reaches alice only');
  takePushes();

  console.log('correspondence challenge to bob, who is offline');
  const ch = await api('/api/challenges', { to_user_id: bobId, color: 'black', time_control: 'corr3' }, aliceCookie);
  check(ch.status === 200, 'alice challenges bob to 3 days per move');
  let p = takePushes();
  check(p.length === 1 && p[0]!.endpoint.endsWith('/bob') && p[0]!.title === 'Alice challenges you' && p[0]!.body.startsWith('3 days per move'),
    `bob is notified (${p[0]?.title} / ${p[0]?.body})`);
  // Still there long after a live challenge would have expired.
  db.prepare(`UPDATE challenges SET created_at = datetime('now','-2 hours') WHERE id = ?`).run(ch.json.challenge.id);
  check((await api('/api/challenges/incoming', undefined, bobCookie)).json.challenges.length === 1, 'a correspondence challenge outlives the 15-minute expiry');
  const acc = await api(`/api/challenges/${ch.json.challenge.id}/accept`, {}, bobCookie);
  check(acc.status === 200 && acc.json.your_color === 'black', 'bob accepts later, plays black');
  const bobGame = acc.json.game_id as number;
  const aliceGame = (db.prepare(`SELECT id FROM games WHERE external_id = ? AND user_color = 'white'`).get(acc.json.external_id) as { id: number }).id;
  p = takePushes();
  check(p.length === 1 && p[0]!.endpoint.endsWith('/alice') && p[0]!.title === 'Bob accepted your challenge' && p[0]!.url === `/play?game=${aliceGame}`,
    'alice hears it was accepted, with a link to her game');
  const row = db.prepare('SELECT time_control, time_class, rated, move_deadline FROM games WHERE id = ?').get(aliceGame) as any;
  check(row.time_control === '1/259200' && row.time_class === 'daily' && row.rated === 1, 'stored as 1/259200, rated in the daily pool');

  console.log('alice moves while bob is away');
  const A = new Client(`/ws/play?game=${aliceGame}`, aliceCookie);
  await A.open();
  const helloA = await A.wait('pvp_hello');
  check(helloA.correspondence?.period_ms === 3 * 86_400_000 && helloA.correspondence.deadline > Date.now() + 2.9 * 86_400_000,
    'pvp_hello carries the period and White\'s deadline');
  check(helloA.opponent.online === false, 'bob is not connected');
  A.send('move', { uci: 'e2e4' });
  const mvA = await A.wait('move_made');
  check(mvA.san === 'e4' && mvA.deadline > Date.now() + 2.9 * 86_400_000, 'the move is accepted with nobody on the other side');
  await sleep(100);
  p = takePushes();
  check(p.length === 1 && p[0]!.endpoint.endsWith('/bob') && p[0]!.title === 'Alice moved (e4)' && p[0]!.body.startsWith('Your turn vs Alice')
    && p[0]!.tag === `game-${acc.json.external_id}` && p[0]!.url === `/play?game=${bobGame}`, `bob gets "${p[0]?.title} — ${p[0]?.body}"`);
  const bobList = await api('/api/pvp/ongoing', undefined, bobCookie);
  check(bobList.json.your_turn === 1 && bobList.json.games[0]?.game_id === bobGame && bobList.json.games[0]?.last_san === 'e4'
    && bobList.json.games[0]?.time_left_ms > 2.9 * 86_400_000, 'bob\'s games list: his move, ~3 days left');
  check((await api('/api/pvp/ongoing', undefined, aliceCookie)).json.your_turn === 0, 'alice has nothing waiting');
  await A.close();

  console.log('bob replies and offers a draw while alice is away; the session is dropped');
  const B = new Client(`/ws/play?game=${bobGame}`, bobCookie);
  await B.open();
  const helloB = await B.wait('pvp_hello');
  check(helloB.history.join(' ') === 'e4' && helloB.opponent.online === false, 'bob sees e4, alice away');
  B.send('move', { uci: 'e7e5' }); await B.wait('move_made');
  B.send('offer_draw'); await B.wait('draw_offered');
  await sleep(100);
  p = takePushes();
  check(p.map((x) => x.title).join(' | ') === 'Bob moved (e5) | Bob offers a draw' && p.every((x) => x.endpoint.endsWith('/alice')),
    `alice gets the move and the offer (${p.map((x) => x.title).join(' | ')})`);
  await B.close();
  play.evictIdlePvpSessions(Date.now() + 86_400_000);
  check((await api('/api/pvp/ongoing', undefined, aliceCookie)).json.games[0]?.pending === 'draw', 'the open offer shows in alice\'s list');

  console.log('alice comes back the next day: the offer is still there');
  const A2 = new Client(`/ws/play?game=${aliceGame}`, aliceCookie);
  await A2.open();
  const helloA2 = await A2.wait('pvp_hello');
  check(helloA2.draw_offer === 'black' && helloA2.history.join(' ') === 'e4 e5', 'rehydrated with the draw offer and both moves');
  A2.send('decline_draw'); await A2.wait('draw_declined');
  check((db.prepare('SELECT draw_offer FROM games WHERE id = ?').get(bobGame) as any).draw_offer === null, 'declining clears it on both rows');

  console.log('notifications are skipped while the game is in front of you');
  const B2 = new Client(`/ws/play?game=${bobGame}`, bobCookie);
  await B2.open(); await B2.wait('pvp_hello');
  takePushes();
  A2.send('move', { uci: 'g1f3' }); await A2.wait('move_made'); await B2.wait('move_made');
  await sleep(100);
  check(takePushes().length === 0, 'bob is watching: no push for Nf3');
  B2.send('visibility', { visible: false });
  await sleep(50);
  A2.send('request_takeback'); await A2.wait('takeback_requested'); await B2.wait('takeback_requested');
  await sleep(100);
  p = takePushes();
  check(p.length === 1 && p[0]!.endpoint.endsWith('/bob') && p[0]!.title === 'Alice asks to take back a move', 'bob\'s tab went to the background: the takeback request is pushed');
  B2.send('visibility', { visible: true });
  B2.send('accept_takeback');
  const tb = await A2.wait('takeback_applied');
  check(tb.history.join(' ') === 'e4 e5' && tb.deadline > Date.now() + 2.9 * 86_400_000, 'takeback applied; alice gets a fresh period to replay');
  await B2.wait('takeback_applied');
  await A2.close(); await B2.close();

  console.log('the deadline: one reminder, then the sweep ends it on time');
  takePushes();
  const soon = new Date(Date.now() + 5 * 3_600_000).toISOString();
  db.prepare('UPDATE games SET move_deadline = ? WHERE external_id = ?').run(soon, acc.json.external_id);
  play.evictIdlePvpSessions(Date.now() + 86_400_000);
  let sweep = await play.sweepCorrespondenceGames();
  p = takePushes();
  check(sweep.warned === 1 && p.length === 1 && p[0]!.endpoint.endsWith('/alice') && /^[45] h left vs Bob$/.test(p[0]!.title), `alice is reminded (${p[0]?.title})`);
  sweep = await play.sweepCorrespondenceGames();
  check(sweep.warned === 0 && takePushes().length === 0, 'only once');
  sweep = await play.sweepCorrespondenceGames(Date.now() + 6 * 3_600_000);
  check(sweep.ended === 1, 'the sweep ends the game');
  await sleep(100);
  p = takePushes();
  check(p.map((x) => `${x.endpoint.split('/').pop()}: ${x.title}`).sort().join(' | ') === 'alice: You lost vs Bob | bob: You won vs Alice',
    `both are told (${p.map((x) => x.title).join(' | ')})`);
  const done = db.prepare('SELECT user_color, result, end_time FROM games WHERE external_id = ? ORDER BY user_color').all(acc.json.external_id) as any[];
  check(done.length === 2 && done.every((r) => r.end_time) && done.find((r) => r.user_color === 'white').result === 'loss', 'white lost on time, on both rows');
  const ratings = db.prepare(`SELECT time_class FROM ratings`).all() as any[];
  check(ratings.length === 2 && ratings.every((r) => r.time_class === 'daily'), 'rated in the daily pool');
  check((await api('/api/pvp/ongoing', undefined, aliceCookie)).json.games.length === 0, 'gone from your games');
  const A3 = new Client(`/ws/play?game=${aliceGame}`, aliceCookie);
  await A3.open(); await A3.wait('pvp_hello');
  const over = await A3.wait('game_over');
  check(over.result === '0-1', 'opening the finished game shows the result, not a playable board');
  await A3.close();

  console.log('live challenges: pushed only without a visible app page');
  const lobby = new Client('/ws/lobby', bobCookie);
  await lobby.open(); await lobby.wait('lobby_hello');
  takePushes();
  await api('/api/challenges', { to_user_id: bobId, color: 'random', time_control: 'blitz' }, aliceCookie);
  await sleep(100);
  check(takePushes().length === 0 && !!(await lobby.wait('challenge_received')), 'bob has Patzer open: in-app only');
  lobby.send('visibility', { visible: false });
  await sleep(50);
  await api('/api/challenges', { to_user_id: bobId, color: 'random', time_control: 'blitz' }, aliceCookie);
  await sleep(100);
  p = takePushes();
  check(p.length === 1 && p[0]!.endpoint.endsWith('/bob') && p[0]!.body.startsWith('Blitz'), 'bob\'s page is in the background: pushed');
  await lobby.close();
  const declinedLive = await api('/api/challenges/incoming', undefined, bobCookie);
  await api(`/api/challenges/${declinedLive.json.challenges[0].id}/decline`, {}, bobCookie);
  await sleep(100);
  check(takePushes().length === 0, 'declining a live challenge is not pushed');

  console.log('preferences and devices');
  await api('/api/push/prefs', { challenge: false }, bobCookie, 'PATCH');
  await api('/api/challenges', { to_user_id: bobId, color: 'random', time_control: 'corr1' }, aliceCookie);
  await sleep(100);
  check(takePushes().length === 0, 'challenge notifications switched off');
  const devices = await api('/api/push/subscriptions', undefined, bobCookie);
  check(devices.json.subscriptions.length === 1 && devices.json.subscriptions[0].last_success_at, 'bob\'s device is listed with its last delivery');
  const del = await api(`/api/push/subscriptions/${devices.json.subscriptions[0].id}`, undefined, bobCookie, 'DELETE');
  check(del.status === 200 && (await api('/api/push/subscriptions', undefined, bobCookie)).json.subscriptions.length === 0, 'and can be removed');

  console.log(failures === 0 ? '\nALL OK' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
