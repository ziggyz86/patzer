import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';

const dir = mkdtempSync(join(tmpdir(), 'patzer-board-styles-'));
let server: Server;
let url: string;
let headers: Record<string, string>;
let closeDb: () => void;

beforeAll(async () => {
  process.env.DB_PATH = join(dir, 'skins.db');
  const { default: setup } = await import('../src/routes/setup.js');
  const { default: settings } = await import('../src/routes/settings.js');
  const { db } = await import('../src/db.js');
  closeDb = () => db.close();
  const app = new Hono();
  app.route('/', setup);
  app.route('/settings', settings);
  server = createServer(getRequestListener(app.fetch));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
  url = `http://127.0.0.1:${address.port}`;
  const response = await fetch(`${url}/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'player', password: 'practice-password', display_name: 'Practice Player' }),
  });
  expect(response.status).toBe(200);
  headers = { Cookie: response.headers.get('set-cookie')!.split(';')[0]!, 'Content-Type': 'application/json' };
});

afterAll(async () => {
  if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  closeDb?.();
  rmSync(dir, { recursive: true, force: true });
});

it('starts on the green board and cburnett, saves a shipped skin and rejects an unknown one', async () => {
  const profileUrl = `${url}/settings/profile`;
  const patch = (body: object) => fetch(profileUrl, { method: 'PATCH', headers, body: JSON.stringify(body) });

  expect(await (await fetch(profileUrl, { headers })).json()).toMatchObject({ profile: { board_theme: 'green', piece_set: 'cburnett' } });

  const ok = await patch({ board_theme: 'blue-marble', piece_set: 'kiwen-suwi' });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ profile: { board_theme: 'blue-marble', piece_set: 'kiwen-suwi' } });

  expect((await patch({ piece_set: 'alpha' })).status).toBe(400);
  expect((await patch({ board_theme: 'horsey' })).status).toBe(400);
  expect(await (await fetch(profileUrl, { headers })).json()).toMatchObject({ profile: { board_theme: 'blue-marble', piece_set: 'kiwen-suwi' } });
});
