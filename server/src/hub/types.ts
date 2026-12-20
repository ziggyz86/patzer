// Copied from media-stack stacks/games/app/shared/hub.ts (Ziggy Games). Keep the copies the same.
// The feed contract between each game and Ziggy Games (games.ziggyz86.com).
//
// Every game serves   GET /api/hub/feed?since=<ISO time>
// with the header     Authorization: Bearer <HUB_TOKEN>
// (HUB_TOKEN comes from /srv/stacks/core/games-hub.env; without it the route answers 404, a wrong token 401).
// The dashboard calls it over the docker `proxy` network every minute with `since` about two days back, and
// stores what it gets keyed by (game, event id), so sending an event again with the same id replaces it.
// Games copy this file; keep the copies the same.

export type GameId = 'chess' | 'arrows' | 'blocks';

export interface HubFeed {
  game: GameId;
  players: HubPlayer[];   // everyone with an account, whatever `since` is
  events: HubEvent[];     // things that happened at or after `since`, oldest first
}

export interface HubPlayer {
  sub: string;            // OIDC subject. Authentik sends the email, the same in every game.
  name: string;           // display name in that game
  avatar?: string | null; // path on the game, e.g. /api/hub/avatar/12, fetched by the dashboard with the hub token
  lastSeenAt?: string | null;
  // Headline numbers for the game's card on the dashboard. The first one ranks the game's own leaderboard,
  // higher is better. Leave a stat out when the player has none (e.g. no rating before a first race).
  stats: HubStat[];
}

export interface HubStat {
  key: string;            // stable, e.g. 'rating', 'best', 'ladder'
  label: string;          // 'Rating', 'Best score', 'Ladder level'
  value: number;
  display?: string;       // '1,240', 'Lv 37'; defaults to the number
}

// What happened. `type` decides how the dashboard scores it (see stacks/games/app/shared/scoring.ts).
//   match    a game against other people: a chess game, a race. `result` from this player's side; for a race
//            of more than two, `place` of `field`. One event per player. vsBot = a game against the computer.
//   daily    the player's best result so far on a daily challenge (`date`, America/Chicago). Re-send it with
//            the same id when it improves. `score` ranks the day: `better` says which way. ranked: false for a
//            daily that is only done or not (the chess puzzle of the day): it scores for playing, no places.
//   best     a new personal best worth showing off (a high score, a top rating).
//   progress `count` new units of progress (ladder levels cleared for the first time).
//   puzzle   one puzzle tried; `solved`.
//   play     any other finished game (a classic game, a puzzle rush), shown in the feed for a point or so.
export type HubEventType = 'match' | 'daily' | 'best' | 'progress' | 'puzzle' | 'play';

export interface HubEvent {
  id: string;             // unique within the game and stable, e.g. 'race:12:3'
  at: string;             // ISO time it happened (finished)
  sub: string;            // whose event
  type: HubEventType;
  text: string;           // read after the player's name: 'won a 3-minute race against Mackenzie, 1,240 to 980'
  url?: string;           // absolute link to see it in the game

  result?: 'win' | 'loss' | 'draw';   // match
  place?: number;                     // match with more than two players: 1 = first
  field?: number;                     // match: how many played (2 when left out)
  opponents?: string[];               // match: the other players' subs
  vsBot?: boolean;                    // match against the computer

  date?: string;                      // daily: YYYY-MM-DD
  score?: number;                     // daily: the day's score; best/play: the score
  better?: 'higher' | 'lower';        // daily: which way `score` ranks (default higher)
  ranked?: boolean;                   // daily: false = no places for the day (default true)

  count?: number;                     // progress
  solved?: boolean;                   // puzzle
}
