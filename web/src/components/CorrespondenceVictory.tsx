import { useEffect, useState } from 'react';
import { Chess } from 'chess.js';
import VictoryOverlay from './VictoryOverlay';
import { isCorrespondence } from '../lib/correspondence';
import { markVictorySeen, victoryHow, victorySeen } from '../lib/victory';

const RECENT_MS = 14 * 24 * 3600 * 1000;

interface SavedGame {
  id: number; pgn: string; white: string; black: string; result: string;
  user_color: 'white' | 'black' | null;
  source?: string; time_control?: string | null; end_time?: string | null;
  rated?: number | null; user_rating_before?: number | null; user_rating_after?: number | null;
}

/** A correspondence win that landed while you were away (its push opens the
 *  review): celebrated once, the first time you look at it. */
export default function CorrespondenceVictory({ game }: { game: SavedGame }) {
  const [open, setOpen] = useState(false);
  const fresh = game.source === 'pvp' && game.result === 'win' && isCorrespondence(game.time_control)
    && !!game.end_time && Date.now() - Date.parse(game.end_time) < RECENT_MS;

  useEffect(() => {
    if (!fresh || victorySeen(game.id)) return;
    markVictorySeen(game.id);
    setOpen(true);
  }, [fresh, game.id]);

  if (!fresh) return null;
  let finalFen: string | null = null;
  try {
    const c = new Chess();
    c.loadPgn(game.pgn);
    finalFen = c.fen();
  } catch { /* no reason line beyond "You won" */ }
  const delta = game.rated && game.user_rating_before != null && game.user_rating_after != null
    ? Math.round(game.user_rating_after - game.user_rating_before) : null;
  return (
    <VictoryOverlay
      open={open}
      how={victoryHow(null, finalFen)}
      opponent={game.user_color === 'black' ? game.white : game.black}
      ratingDelta={delta}
      onDismiss={() => setOpen(false)}
    />
  );
}
