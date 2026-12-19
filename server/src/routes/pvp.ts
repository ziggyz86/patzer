// "Your games": every unfinished PvP game, the ones waiting on your move first.
//
//   GET /api/pvp/ongoing   { games, your_turn }  — your_turn drives the nav badge

import { Hono } from 'hono';
import { requireAuth } from '../auth/middleware.js';
import { listOngoingGames } from '../chess/correspondence.js';

const router = new Hono();
router.use('*', requireAuth);

router.get('/ongoing', (c) => {
  const games = listOngoingGames(c.get('user').id);
  return c.json({ games, your_turn: games.filter((g) => g.your_turn).length });
});

export default router;
