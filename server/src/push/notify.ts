// The notifications themselves: short, specific text, and one tag per game so
// the newest replaces what came before. Callers decide whether the user is
// already looking (ws/play.ts by game socket, routes/challenges.ts by lobby);
// these only word and send. Every send is fire-and-forget.

import { correspondencePeriodMs, classifyTimeControl } from '../chess/timeClass.js';
import { formatTimeLeft } from '../chess/correspondence.js';
import { sendToUser } from './send.js';

const gameTag = (externalId: string) => `game-${externalId}`;
const gameUrl = (gameId: number) => `/play?game=${gameId}`;

/** "3 days per move", "Blitz", "Untimed". */
export function describeTimeControl(tc: string): string {
  const period = correspondencePeriodMs(tc);
  if (period) {
    const days = Math.round(period / 86_400_000);
    return days === 1 ? '1 day per move' : `${days} days per move`;
  }
  if (tc === 'classical') return 'Classical';
  const cls = classifyTimeControl(tc);
  return cls ? cls[0]!.toUpperCase() + cls.slice(1) : 'Untimed';
}

export function pushChallengeReceived(toUserId: number, challengeId: number, fromName: string, tc: string): void {
  const corr = correspondencePeriodMs(tc) !== null;
  void sendToUser(toUserId, 'challenge', {
    title: `${fromName} challenges you`,
    body: `${describeTimeControl(tc)} — tap to answer`,
    url: '/play',
    tag: `challenge-${challengeId}`,
  // A live challenge is gone in 15 minutes; a late notification is only noise.
  }, { ttlSeconds: corr ? 7 * 86_400 : 15 * 60 });
}

export function pushChallengeAnswered(toUserId: number, args: {
  challengeId: number; byName: string; accepted: boolean; gameId?: number; externalId?: string; yourColor?: 'white' | 'black';
}): void {
  if (args.accepted && args.gameId && args.externalId) {
    const yourMove = args.yourColor === 'white';
    void sendToUser(toUserId, 'challenge', {
      title: `${args.byName} accepted your challenge`,
      body: yourMove ? `You have White — your move vs ${args.byName}` : `You have Black — ${args.byName} moves first`,
      url: gameUrl(args.gameId),
      tag: gameTag(args.externalId),
    });
    return;
  }
  void sendToUser(toUserId, 'challenge', {
    title: `${args.byName} declined your challenge`,
    body: 'Maybe another time',
    url: '/play',
    tag: `challenge-${args.challengeId}`,
  });
}

export function pushOpponentMoved(toUserId: number, args: {
  gameId: number; externalId: string; byName: string; san: string; timeLeftMs: number | null;
}): void {
  const left = args.timeLeftMs !== null ? ` · ${formatTimeLeft(args.timeLeftMs)} left` : '';
  void sendToUser(toUserId, 'move', {
    title: `${args.byName} moved (${args.san})`,
    body: `Your turn vs ${args.byName}${left}`,
    url: gameUrl(args.gameId),
    tag: gameTag(args.externalId),
  });
}

export function pushDeadlineSoon(toUserId: number, args: {
  gameId: number; externalId: string; opponentName: string; timeLeftMs: number;
}): void {
  void sendToUser(toUserId, 'deadline', {
    title: `${formatTimeLeft(args.timeLeftMs)} left vs ${args.opponentName}`,
    body: 'Your move is due soon, or the game is lost on time',
    url: gameUrl(args.gameId),
    tag: gameTag(args.externalId),
  });
}

export function pushOffer(toUserId: number, args: {
  gameId: number; externalId: string; byName: string; kind: 'draw' | 'takeback';
}): void {
  void sendToUser(toUserId, 'offer', {
    title: args.kind === 'draw' ? `${args.byName} offers a draw` : `${args.byName} asks to take back a move`,
    body: `Tap to answer — vs ${args.byName}`,
    url: gameUrl(args.gameId),
    tag: gameTag(args.externalId),
  });
}

const REASONS: Record<string, string> = {
  checkmate: 'by checkmate',
  resignation: 'by resignation',
  time: 'on time',
  agreement: 'by agreement',
  stalemate: 'by stalemate',
  repetition: 'by repetition',
  insufficient_material: 'by insufficient material',
  fifty_move_or_draw: 'by the 50-move rule',
};

export function pushGameOver(toUserId: number, args: {
  gameId: number; externalId: string; opponentName: string; outcome: 'win' | 'loss' | 'draw'; reason: string;
}): void {
  const head = args.outcome === 'win' ? `You won vs ${args.opponentName}`
    : args.outcome === 'loss' ? `You lost vs ${args.opponentName}`
    : `Draw vs ${args.opponentName}`;
  void sendToUser(toUserId, 'game_over', {
    title: head,
    body: `Game over ${REASONS[args.reason] ?? ''}`.trim() + ' — tap to review',
    url: `/review/${args.gameId}`,
    tag: gameTag(args.externalId),
  });
}
