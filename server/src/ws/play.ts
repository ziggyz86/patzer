import { WebSocketServer, type WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import { Chess } from 'chess.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPvpGamePair } from '../chess/pvpGames.js';
import { correspondencePeriodMs, resolveTimeControl } from '../chess/timeClass.js';
import { timeoutResult, warnThresholdMs } from '../chess/correspondence.js';
import { pushDeadlineSoon, pushGameOver, pushOffer, pushOpponentMoved } from '../push/notify.js';
import { applyTakeback } from '../chess/takeback.js';
import { persistLiveBotGame, clearLiveBotGame, loadLiveBotGame, type LiveHint, type LiveHints } from '../chess/liveBotGames.js';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { wsHandshakeAllowed } from '../auth/hostGuard.js';
import { StockfishEngine } from '../chess/stockfish.js';
import { availableMaiaLevels, botOpponentName, createMaiaEngine, isMaiaDifficulty, maiaLevel, maiaMoveDelayMs } from '../chess/maia.js';
import { hintBudget, searchHint, startAnalysisEngine, stopHintSearch } from '../chess/hintSearch.js';
import { db } from '../db.js';
import { analyzePgn, analyzePgnFull, saveAnalysis } from '../routes/analyze.js';
import { kickAutoReview } from '../autoReview.js';
import { runAnalysisJob } from '../analysisJobs.js';
import { classifyByWpDrop, refineClassification, normalizeEval, cpToWinPct, SCORING_VERSION } from '../chess/classifier.js';
import { classifyTimeControl, type TimeClass } from '../chess/timeClass.js';
import { GLICKO_DEFAULTS, inflateRd, updatePair } from '../chess/glicko.js';
import { chatStream, llmConfigured } from '../coach/llm.js';
import { coachExplain } from '../coach/explain.js';
import { HINT_LIMITS, type AuthedUser, type Difficulty, type StockfishDifficulty, type Classification, type HintLimit } from '../types.js';
import { notifyUser } from './lobby.js';
import { startFromPosition, startFenOf } from '../chess/startFen.js';

// `Skill Level` alone produces tiers that don't match their labels — at
// `Skill 3 / depth 4`, "Beginner" already plays around 1400 Elo, so a
// chess.com 800-rated kid picking "Easy" gets crushed. We now drive tiers
// through `UCI_LimitStrength` + `UCI_Elo`, which Stockfish supports natively
// (range ~1320..3190) and which targets a real rating rather than a search
// shape. The top two tiers turn the limiter off so they play full strength.
interface DifficultyConfig {
  /** When set, enables UCI_LimitStrength + UCI_Elo at this rating. */
  uciElo: number | null;
  /** Search depth — kept low for fast bot moves on weak tiers. */
  depth: number;
  /** Move time cap; combines with depth so a long search doesn't stall play. */
  movetimeMs: number;
}

const DIFFICULTY: Record<StockfishDifficulty, DifficultyConfig> = {
  kid:        { uciElo:  196, depth: 2,  movetimeMs: 192 },  // Stockfish floor + depth 1 = many hung pieces, deliberately
  beginner:   { uciElo:  428, depth: 3,  movetimeMs: 294 },  
  easy:       { uciElo:  724, depth: 5,  movetimeMs: 348 },
  medium:     { uciElo: 1240, depth: 8,  movetimeMs: 412 },
  hard:       { uciElo: 1720, depth: 12, movetimeMs: 648 },
  master:     { uciElo: 2480, depth: 16, movetimeMs: 924 },
  stockfish:  { uciElo: null, depth: 22, movetimeMs: 1280 }, // adapt elos to be more realistic,
                                                             // depth 1 also leads to super weird moves.
                                                             // moveTimeMs will depend on session.timeControls as well,
                                                             // as seen further down. ~qrakhen 2026-08-12
};

async function applyDifficulty(engine: StockfishEngine, conf: DifficultyConfig): Promise<void> {
  if (conf.uciElo !== null) {
    await engine.setOption('UCI_LimitStrength', 'true');
    await engine.setOption('UCI_Elo', conf.uciElo);
  } else {
    await engine.setOption('UCI_LimitStrength', 'false');
  }
}

/** A bot the client asked for, or Medium for anything we don't know. */
function parseDifficulty(raw: unknown): Difficulty {
  if (typeof raw !== 'string') return 'medium';
  if (Object.hasOwn(DIFFICULTY, raw) || isMaiaDifficulty(raw)) return raw as Difficulty;
  return 'medium';
}

// The engine that plays the bot's moves: lc0 with that rating's weights for a
// Maia bot, Stockfish at the tier's strength for everything else.
async function startBotEngine(difficulty: Difficulty): Promise<StockfishEngine> {
  const level = maiaLevel(difficulty);
  if (level !== null && !availableMaiaLevels().includes(level)) throw new Error('maia_unavailable');
  const engine = level !== null ? createMaiaEngine(level) : new StockfishEngine();
  try {
    await engine.start();
    if (level === null) {
      await engine.setOption('Threads', '1');
      await engine.setOption('Hash', '32');
      await applyDifficulty(engine, DIFFICULTY[difficulty as StockfishDifficulty]);
    }
    // For lc0 this is also where the weights load.
    await engine.newGame();
  } catch (err) {
    await engine.quit().catch(() => { /* ignore */ });
    throw err;
  }
  return engine;
}

const TIME_CONTROLS: Record<string, { initial: number; increment: number } | null> = {
  bullet:    { initial: 60_000,    increment: 0 },
  blitz:     { initial: 5 * 60_000, increment: 0 },
  rapid:     { initial: 10 * 60_000, increment: 0 },
  classical: { initial: 30 * 60_000, increment: 0 },
  untimed:   null,
};

// ---- BOT SESSION ----

const readHintLimit = db.prepare('SELECT hint_mode, hint_depth, hint_duration_ms FROM profiles WHERE user_id = ?');
let nextHintId = 0;

interface BotSession {
  kind: 'bot';
  user: AuthedUser;
  chess: Chess;
  engine: StockfishEngine;            // plays the bot moves at chosen skill
  analysisEngine: StockfishEngine | null; // lazy, used for hints + classification + blunder preview at full strength
  analysisQueue: Promise<void>;       // serializes evaluations on the analysis engine
  hintSearch: { requestId: number | undefined; engine: StockfishEngine } | null;
  /** Hints the player saw, by the one-based ply of the move they were for. */
  liveHints: LiveHints;
  /** The latest hint sent, recorded in liveHints once the page confirms it was shown. */
  hintOffer: { id: number; ply: number; hint: LiveHint } | null;
  difficulty: Difficulty;
  userColor: 'white' | 'black';
  /** The preset key ('blitz', 'untimed', ...) — persisted so a resumed game
   *  comes back with the same clock, and echoed to the client on resume. */
  tcKey: string;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
  saved: boolean;
  /** Set when the game started from a position rather than the opening. */
  startFen: string | null;
}

// ---- PVP SESSION ----

// `visible`: the page holding `ws` is in front of the player (it reports
// visibilitychange). Connected and visible means watching: no push for it.
interface PvpPlayer { user_id: number; ws: WebSocket | null; visible: boolean; display_name: string; color: 'white' | 'black' }
interface PvpSession {
  kind: 'pvp';
  game_id: number;
  external_id: string;
  chess: Chess;
  white: PvpPlayer;
  black: PvpPlayer;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
  saved: boolean;
  analysisEngine: StockfishEngine | null;
  analysisQueue: Promise<void>;
  // Pending offers, by the colour that made them. Cleared on any move (a draw
  // offer or takeback request only stands until the position changes).
  drawOffer: 'white' | 'black' | null;
  takebackRequest: 'white' | 'black' | null;
  // After game over: who has asked for a rematch. Both → new game pair.
  rematchOffer: 'white' | 'black' | null;
  rematchGame: { whiteGameId: number; blackGameId: number } | null;
  // Correspondence: ms per move, and when the side to move loses on time (ms
  // epoch). Null for live games. `deadlineWarned` latches the one reminder.
  corrPeriodMs: number | null;
  deadline: number | null;
  deadlineWarned: boolean;
}

// Keyed by the pair's shared external_id, NOT a games row id: each player has
// their own row (own id) for the same game, and both must land in one session.
// Keying by row id (pre-7.10) put the two players in two sessions that never
// saw each other's moves.
const pvpSessions = new Map<string, PvpSession>(); // external_id → session

// Drop PvP sessions where neither side has been connected for a long time.
// Without this, an abandoned game accumulates a Chess instance + an idle
// Stockfish analysis engine + waiter set in memory until the process exits.
// PGN + clocks are already persisted to the games row, so a returning player
// rehydrates from disk without losing state.
const PVP_IDLE_TTL_MS = 15 * 60_000;
const PVP_LONG_TTL_MS = 6 * 60 * 60_000; // even with one side connected, drop after 6h
export function evictIdlePvpSessions(now = Date.now()): void {
  for (const [key, s] of pvpSessions) {
    const bothGone = !s.white.ws && !s.black.ws;
    const idleFor = now - s.lastMoveAt;
    if (bothGone && idleFor > PVP_IDLE_TTL_MS) {
      if (s.analysisEngine) s.analysisEngine.quit().catch(() => { /* ignore */ });
      pvpSessions.delete(key);
    } else if (idleFor > PVP_LONG_TTL_MS && !s.corrPeriodMs) {
      // (Not correspondence: a day between moves is normal there, and dropping
      // a session under a connected socket would split the game in two.)
      if (s.analysisEngine) s.analysisEngine.quit().catch(() => { /* ignore */ });
      pvpSessions.delete(key);
    }
  }
}
setInterval(() => evictIdlePvpSessions(), 5 * 60_000).unref();

function send(ws: WebSocket, type: string, data: Record<string, unknown> = {}) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, ...data }));
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

async function ensureAnalysisEngine(holder: { analysisEngine: StockfishEngine | null }): Promise<StockfishEngine> {
  if (holder.analysisEngine) return holder.analysisEngine;
  const e = new StockfishEngine();
  await startAnalysisEngine(e);
  holder.analysisEngine = e;
  return e;
}

// Serialize work on the analysis engine. Two concurrent evaluate() calls would
// interleave UCI commands and corrupt the engine's state.
function runOnAnalysisEngine<T>(holder: { analysisQueue: Promise<void> }, fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((res) => { release = res; });
  const prev = holder.analysisQueue;
  holder.analysisQueue = next;
  return prev.then(async () => {
    try { return await fn(); }
    finally { release(); }
  });
}

// Quick-classify a played move: eval position before (best move + score),
// eval position after (next best for opponent), compute cp_loss + classification.
async function quickClassify(args: {
  engine: StockfishEngine;
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  depth?: number;
}): Promise<{ classification: Classification; cp_loss: number; best_uci: string | null; best_san: string | null; eval_after_cp: number }> {
  const depth = args.depth ?? 10;
  const evBefore = await args.engine.evaluate(args.fenBefore, depth);
  const evAfter = await args.engine.evaluate(args.fenAfter, depth);

  const stmBefore: 'w' | 'b' = (args.fenBefore.split(' ')[1] === 'w' ? 'w' : 'b');
  const stmAfter: 'w' | 'b' = (args.fenAfter.split(' ')[1] === 'w' ? 'w' : 'b');

  const beforeWhite = normalizeEval(evBefore.cp, evBefore.mate, stmBefore);
  const afterWhite = normalizeEval(evAfter.cp, evAfter.mate, stmAfter);

  // Compute from player's POV (the side that just moved)
  const playerColor = stmBefore;
  const playerBefore = playerColor === 'w' ? beforeWhite : -beforeWhite;
  const playerAfter = playerColor === 'w' ? afterWhite : -afterWhite;

  const wpBefore = cpToWinPct(playerBefore);
  const wpAfter = cpToWinPct(playerAfter);
  const wpDrop = Math.max(0, wpBefore - wpAfter);
  const cp_loss = Math.max(0, Math.round(playerBefore - playerAfter));

  const isBest = evBefore.bestMoveUci === args.moveUci;
  const baseCls = classifyByWpDrop(wpDrop, cp_loss, isBest);
  // Live-play classify uses single-PV (no MultiPV) so we pass empty candidates
  // (Great is unreachable here) and a high ply number (Book is also unreachable
  // — book moves are only labelled in the post-game review pipeline).
  const legalMoveCount = new Chess(args.fenBefore).moves().length;
  const cls = refineClassification({
    base: baseCls,
    isBest, cpLoss: cp_loss,
    fenBefore: args.fenBefore,
    fenAfter: args.fenAfter,
    sideToMove: playerColor === 'w' ? 'white' : 'black',
    playerEvalBeforeCp: playerBefore,
    playerEvalAfterCp: playerAfter,
    ply: 99,
    legalMoveCount,
    candidatePlayerCps: [],
  });

  // Convert best UCI to SAN for display
  let best_san: string | null = null;
  if (evBefore.bestMoveUci) {
    try {
      const probe = new Chess(args.fenBefore);
      const m = probe.move({ from: evBefore.bestMoveUci.slice(0, 2), to: evBefore.bestMoveUci.slice(2, 4), promotion: evBefore.bestMoveUci.slice(4) || undefined });
      if (m) best_san = m.san;
    } catch { /* ignore */ }
  }

  return {
    classification: cls,
    cp_loss,
    best_uci: evBefore.bestMoveUci,
    best_san,
    eval_after_cp: afterWhite,
  };
}

// ---- ATTACH ----

export function attachPlayWebSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws/play')) return;
    if (!wsHandshakeAllowed(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const user = lookupUser(cookies[SESSION_COOKIE_NAME]);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      routeConnection(ws, user, req);
    });
  });
}

function routeConnection(ws: WebSocket, user: AuthedUser, req: IncomingMessage) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const gameParam = url.searchParams.get('game');
  if (gameParam) {
    const gameId = Number(gameParam);
    if (!Number.isFinite(gameId)) {
      send(ws, 'error', { message: 'invalid game id' });
      ws.close();
      return;
    }
    handlePvpConnection(ws, user, gameId);
  } else {
    handleBotConnection(ws, user);
  }
}

// Snapshot a live bot game so a closed tab, a dead socket or a server restart
// no longer throws it away.
function snapshot(session: BotSession): void {
  persistLiveBotGame({
    user_id: session.user.id,
    difficulty: session.difficulty,
    user_color: session.userColor,
    tcKey: session.tcKey,
    pgn: session.chess.pgn(),
    liveHints: session.liveHints,
    whiteTimeMs: session.whiteTimeMs,
    blackTimeMs: session.blackTimeMs,
    lastMoveAt: session.lastMoveAt,
  });
}

// ---- BOT GAME ----

function cancelBotHint(session: BotSession): void {
  if (!session.hintSearch) return;
  const { engine } = session.hintSearch;
  session.hintSearch = null;
  stopHintSearch(engine);
}

function botMoveTimeLeftMs(session: BotSession): number {
  if (!session.timeControl) return Infinity;
  const remaining = session.chess.turn() === 'w' ? session.whiteTimeMs : session.blackTimeMs;
  return remaining - (Date.now() - session.lastMoveAt);
}

async function requestBotHint(ws: WebSocket, session: BotSession | null, requestId: number | undefined): Promise<void> {
  const respond = (data: Record<string, unknown>) => send(ws, 'hint', { request_id: requestId, ...data });
  if (!session || session.saved || session.chess.isGameOver() || session.chess.turn() !== session.userColor[0]) {
    respond({ best_uci: null });
    return;
  }
  if (session.hintSearch) {
    if (session.hintSearch.requestId !== requestId) respond({ best_uci: null, error: 'busy' });
    return;
  }

  const limit = (readHintLimit.get(session.user.id) as HintLimit | undefined)
    ?? { hint_mode: 'depth', hint_depth: HINT_LIMITS.defaultDepth };
  const budget = hintBudget(limit, botMoveTimeLeftMs(session));
  if (budget.movetimeMs <= 0) { respond({ best_uci: null, error: 'unavailable' }); return; }

  const fen = session.chess.fen();
  let engine: StockfishEngine;
  try { engine = new StockfishEngine(); }
  catch { respond({ best_uci: null, error: 'unavailable' }); return; }
  // A separate engine keeps move previews responsive during a timed hint.
  session.hintSearch = { requestId, engine };
  const isCurrent = () => session.hintSearch?.engine === engine && session.chess.fen() === fen;
  try {
    const result = await searchHint(engine, fen, budget);
    if (!isCurrent()) return;
    if (!result.bestMoveUci || botMoveTimeLeftMs(session) <= 0) { respond({ best_uci: null }); return; }
    const line = new Chess(fen);
    const bestSan = line.move(result.bestMoveUci).san;
    let replySan: string | null = null;
    if (result.pv[0] === result.bestMoveUci && result.pv[1]) {
      try { replySan = line.move(result.pv[1]).san; } catch { /* the suggestion can still be shown */ }
    }
    const hintId = ++nextHintId;
    session.hintOffer = { id: hintId, ply: session.chess.history().length + 1, hint: { uci: result.bestMoveUci, san: bestSan } };
    respond({ best_uci: result.bestMoveUci, best_san: bestSan, reply_san: replySan, eval_cp: result.cp, hint_id: hintId });
  } catch {
    if (isCurrent()) respond({ best_uci: null, error: 'unavailable' });
  } finally {
    if (session.hintSearch?.engine === engine) session.hintSearch = null;
  }
}

// The page reports a hint once it is on screen, so a reply discarded after a
// move or a browse never counts as seen. The latest one per move is kept.
function recordShownHint(session: BotSession, hintId: unknown): void {
  const offer = session.hintOffer;
  if (!offer || offer.id !== hintId || session.saved || session.chess.isGameOver()) return;
  const ply = session.chess.history().length + 1;
  if (offer.ply !== ply || session.chess.turn() !== session.userColor[0]) return;
  session.hintOffer = null;
  session.liveHints[ply] = offer.hint;
  snapshot(session);
}

async function handleBotConnection(ws: WebSocket, user: AuthedUser) {
  let session: BotSession | null = null;

  // What is resumable is answered by GET /api/games/live, before a socket is
  // opened at all; this socket's job is to resume, not to advertise.
  send(ws, 'hello', { user: { id: user.id, username: user.username, display_name: user.profile.display_name } });

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const type = msg.type as string;

    try {
      if (type === 'new_game') {
        if (session) {
          cancelBotHint(session);
          session.engine.quit().catch(() => { /* ignore */ });
          if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
          session = null;
        }
        const difficulty = parseDifficulty(msg.difficulty);
        // From a position: you play the colour you ask for (Game Review: your
        // own, from any move), else the side to move (Lab, "try this move
        // again"). When it isn't your turn, the bot moves first (below).
        const fromPosition = msg.fen === undefined ? null : startFromPosition(msg.fen, msg.moves ?? []);
        if (msg.fen !== undefined && !fromPosition) { send(ws, 'error', { message: 'invalid position' }); return; }
        const startFen = fromPosition ? new Chess(msg.fen as string).fen() : null;
        const askedColor = msg.color === 'white' || msg.color === 'black' ? msg.color : null;
        const userColor = fromPosition
          ? askedColor ?? (fromPosition.turn() === 'w' ? 'white' : 'black')
          : askedColor ?? 'white';
        const tcKey = (msg.time_control as string) ?? 'untimed';
        const tc = TIME_CONTROLS[tcKey] ?? null;

        const engine = await startBotEngine(difficulty);

        session = {
          kind: 'bot', user,
          chess: fromPosition ?? new Chess(), engine, analysisEngine: null, analysisQueue: Promise.resolve(), hintSearch: null,
          liveHints: {}, hintOffer: null,
          difficulty, userColor,
          tcKey,
          timeControl: tc,
          whiteTimeMs: tc?.initial ?? 0,
          blackTimeMs: tc?.initial ?? 0,
          lastMoveAt: Date.now(),
          saved: false,
          startFen,
        };
        // Spelled out even for the normal start position (a black move at ply
        // 1 starts from there): the headers are what a resumed game, the
        // analyzer and Game Review read the start from.
        if (startFen) { session.chess.header('SetUp', '1'); session.chess.header('FEN', startFen); }
        // Starting a game replaces whatever was in progress — you only get one.
        snapshot(session);

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          start_fen: startFen,
          history: session.chess.history(),
        });

        if (session.chess.turn() !== userColor[0]) await playBotMove(ws, session);
      } else if (type === 'resume') {
        const row = loadLiveBotGame(user.id);
        if (!row) { send(ws, 'resume_failed', { message: 'no_game' }); return; }

        const chess = new Chess();
        try {
          if (row.pgn.trim()) chess.loadPgn(row.pgn, { strict: false });
        } catch (err) {
          console.warn('[live-bot] pgn restore failed', err);
          clearLiveBotGame(user.id);
          send(ws, 'resume_failed', { message: 'corrupt' });
          return;
        }
        if (chess.isGameOver()) {
          // Finished while we weren't looking (shouldn't happen — endBotGame
          // clears the row — but a resumed position must never be playable).
          clearLiveBotGame(user.id);
          send(ws, 'resume_failed', { message: 'no_game' });
          return;
        }

        if (session) {
          cancelBotHint(session);
          session.engine.quit().catch(() => { /* ignore */ });
          if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
          session = null;
        }

        const difficulty = parseDifficulty(row.difficulty);
        const tcKey = row.time_control;
        const tc = TIME_CONTROLS[tcKey] ?? null;

        const engine = await startBotEngine(difficulty);

        // Clocks come back exactly as they were at the last move, and the
        // elapsed wall time is NOT charged. PvP does charge it, because over
        // there a human is sitting across the board waiting for you. Here the
        // opponent is a process that was not even running — flagging someone
        // for closing a tab would punish the very thing this release fixes.
        // Bot games are unrated, so there is nothing to protect.
        session = {
          kind: 'bot', user,
          chess, engine, analysisEngine: null, analysisQueue: Promise.resolve(), hintSearch: null,
          liveHints: JSON.parse(row.live_hints_json) as LiveHints, hintOffer: null,
          difficulty, userColor: row.user_color,
          tcKey,
          timeControl: tc,
          whiteTimeMs: row.white_time_ms ?? tc?.initial ?? 0,
          blackTimeMs: row.black_time_ms ?? tc?.initial ?? 0,
          lastMoveAt: Date.now(),
          saved: false,
          startFen: startFenOf(chess, row.pgn) ?? null,
        };
        // Put the headers back if chess.js dropped them on load, so the saved
        // game still reads as one from a position.
        if (session.startFen) { chess.header('SetUp', '1'); chess.header('FEN', session.startFen); }
        snapshot(session);

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor: session.userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          history: session.chess.history(),
          start_fen: session.startFen,
          resumed: true,
        });

        // You may have moved and then closed the tab before the bot replied.
        if (session.chess.turn() !== session.userColor[0]) await playBotMove(ws, session);
      } else if (type === 'move' && session) {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const turn = session.chess.turn();
        const expected = session.userColor[0];
        if (turn !== expected) { send(ws, 'error', { message: 'not your turn' }); return; }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            await endBotGame(ws, session, turn === 'w' ? '0-1' : '1-0', 'time');
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }

        const fenBefore = session.chess.fen();
        const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }
        cancelBotHint(session);
        session.hintOffer = null;

        send(ws, 'move_made', {
          fen: session.chess.fen(), san: move.san, uci, by: 'user',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
        });

        // Capture the post-user-move state SYNCHRONOUSLY before the bot moves.
        // (Reading session.chess.fen() inside the async IIFE was racing with playBotMove.)
        const fenAfterUserMove = session.chess.fen();
        const userPly = session.chess.history().length;
        void runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter: fenAfterUserMove,
              moveUci: uci, depth: 10,
            });
            send(ws, 'move_classified', {
              ply: userPly, uci,
              classification: result.classification,
              cp_loss: result.cp_loss,
              best_uci: result.best_uci,
              best_san: result.best_san,
              by: 'user',
            });
            // Auto-pedagogical coach: when the user's coach_behavior is
            // `always_on_pedagogical` AND the move was a blunder/mistake,
            // fire a 2-sentence "what went wrong" stream. Gated by the coach
            // LLM being configured + user setting; never fires for routine moves.
            if (
              user.profile.coach_behavior === 'always_on_pedagogical' &&
              llmConfigured() &&
              (result.classification === 'blunder' || result.classification === 'mistake')
            ) {
              try {
                const answer = await coachExplain({
                  fen: fenBefore,
                  player: userPly % 2 === 1 ? 'White' : 'Black',
                  played_san: move.san,
                  best_san: result.best_san,
                  classification: result.classification,
                  cp_loss: result.cp_loss,
                  user_perspective: true,
                }, user.id, user.profile.language, user.profile.audience, { numPredict: 200, temperature: 0.2, purpose: 'coach_auto' });
                send(ws, 'coach_chunk', { ply: userPly, text: answer.text });
                send(ws, 'coach_done', { ply: userPly, text: answer.text, actions: answer.actions });
              } catch (err) {
                console.warn('[auto-coach] failed', err);
              }
            }
          } catch (err) {
            console.error('[classify-user-move]', err);
          }
        });

        snapshot(session);

        if (await checkBotGameOver(ws, session)) return;
        await playBotMove(ws, session);
      } else if (type === 'preview_move' && session) {
        // Used by kid mode — pre-evaluate before committing
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            send(ws, 'preview_result', { ok: true, uci, ...result });
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        });
      } else if (type === 'resign' && session) {
        await endBotGame(ws, session, session.userColor === 'white' ? '0-1' : '1-0', 'resignation');
      } else if (type === 'request_hint') {
        await requestBotHint(ws, session, typeof msg.request_id === 'number' ? msg.request_id : undefined);
      } else if (type === 'cancel_hint' && session?.hintSearch && session.hintSearch.requestId === msg.request_id) {
        cancelBotHint(session);
      } else if (type === 'hint_shown' && session) {
        recordShownHint(session, msg.hint_id);
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    if (session) {
      cancelBotHint(session);
      session.engine.quit().catch(() => { /* ignore */ });
      if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
    }
  });
}

async function playBotMove(ws: WebSocket, session: BotSession) {
  const uci = isMaiaDifficulty(session.difficulty)
    ? await maiaBotMove(session)
    : await stockfishBotMove(session, DIFFICULTY[session.difficulty]);
  if (!uci) return;
  if (session.timeControl) {
    const elapsed = Date.now() - session.lastMoveAt;
    const turn = session.chess.turn();
    if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
    session.lastMoveAt = Date.now();
  }
  const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
  if (!move) return;
  send(ws, 'move_made', {
    fen: session.chess.fen(), san: move.san, uci, by: 'engine',
    whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
  });
  snapshot(session);
  await checkBotGameOver(ws, session);
}

async function stockfishBotMove(session: BotSession, conf: DifficultyConfig): Promise<string | null> {
  // Strength is now baked in via UCI_LimitStrength/UCI_Elo at session start —
  // we only pass the search budget here.
  const timeMod = session.timeControl ? 
	Math.pow(session.timeControl.initial, .48) : 
	conf.movetimeMs * 1.28; // give the bot some more time in longer games,
				// or perhaps simply wait idle until we play the move.
				// it feels odd if every move by a 'kid' comes faster
				// than a human can comprehend.
  return session.engine.bestMove(session.chess.fen(), {
    movetimeMs: (conf.movetimeMs * .72) + (Math.random() * timeMod),
    depth: conf.depth
  });
}

// Maia's move is one network evaluation; the pause after it is what makes it
// feel like a person on the other side. The pause runs on the bot's clock.
async function maiaBotMove(session: BotSession): Promise<string | null> {
  const fen = session.chess.fen();
  const started = Date.now();
  const uci = await session.engine.bestMove(fen, { nodes: 1 });
  const pause = maiaMoveDelayMs(session.timeControl, botMoveTimeLeftMs(session)) - (Date.now() - started);
  if (pause > 0) await sleep(pause);
  // Resigned, timed out, closed or replaced while we waited: don't move.
  if (session.saved || !session.engine.isReady() || session.chess.fen() !== fen) return null;
  return uci;
}

async function checkBotGameOver(ws: WebSocket, session: BotSession): Promise<boolean> {
  if (!session.chess.isGameOver()) return false;
  let result: '1-0' | '0-1' | '1/2-1/2' = '1/2-1/2';
  let reason: string = 'draw';
  if (session.chess.isCheckmate()) {
    result = session.chess.turn() === 'w' ? '0-1' : '1-0';
    reason = 'checkmate';
  } else if (session.chess.isStalemate()) reason = 'stalemate';
  else if (session.chess.isThreefoldRepetition()) reason = 'repetition';
  else if (session.chess.isInsufficientMaterial()) reason = 'insufficient_material';
  else if (session.chess.isDraw()) reason = 'fifty_move_or_draw';
  await endBotGame(ws, session, result, reason);
  return true;
}

async function endBotGame(ws: WebSocket, session: BotSession, result: '1-0' | '0-1' | '1/2-1/2', reason: string) {
  if (session.saved) return;
  cancelBotHint(session);
  session.saved = true;
  // The game is about to become a `games` row; there is nothing left to resume.
  clearLiveBotGame(session.user.id);

  const userId = session.user.id;
  const white = session.userColor === 'white' ? session.user.profile.display_name : botOpponentName(session.difficulty);
  const black = session.userColor === 'black' ? session.user.profile.display_name : botOpponentName(session.difficulty);

  session.chess.header('Event', session.startFen ? 'Local game vs bot, from a position' : 'Local game vs bot');
  session.chess.header('White', white);
  session.chess.header('Black', black);
  session.chess.header('Result', result);
  session.chess.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = session.chess.pgn();

  const tcString = session.timeControl
    ? `${session.timeControl.initial / 1000}+${session.timeControl.increment / 1000}`
    : 'untimed';
  const tcClass = classifyTimeControl(tcString);
  // A hint for the unplayed turn before a resignation or timeout has no move card.
  const { [session.chess.history().length + 1]: _unplayed, ...playedHints } = session.liveHints;
  const r = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, end_time, user_color, rated, time_class, start_fen, live_hints_json)
    VALUES (?, 'played', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `).run(
    userId,
    `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    pgn, white, black,
    result === '1-0' && session.userColor === 'white' || result === '0-1' && session.userColor === 'black' ? 'win'
      : result === '1/2-1/2' ? 'draw' : 'loss',
    tcString,
    new Date().toISOString(),
    session.userColor,
    tcClass,
    session.startFen,
    JSON.stringify(playedHints),
  );
  const gameId = Number(r.lastInsertRowid);
  // Saved first, announced second, with the id on the announcement: the page
  // closes a bot socket as soon as the game is over, and a separate
  // `game_saved` sent after `game_over` was regularly lost that way — the
  // game-over card then spun on "Saving game…" forever. `game_saved` is kept
  // for older clients.
  send(ws, 'game_over', { result, reason, fen: session.chess.fen(), game_id: gameId });
  send(ws, 'game_saved', { game_id: gameId });

  session.engine.quit().catch(() => { /* ignore */ });
  // Through the analysis queue: the last move's classification may still be
  // running on this engine ("engine not started" in the log otherwise).
  void runOnAnalysisEngine(session, async () => {
    await session.analysisEngine?.quit().catch(() => { /* ignore */ });
  });
  setImmediate(async () => {
    try {
      // As the game's analysis run: opening the game right away shows it as
      // running (with progress) rather than offering a second Analyze.
      await runAnalysisJob(gameId, userId, 14, async (onProgress) => {
        const analysis = await analyzePgn(pgn, 14, onProgress);
        // The full row — key moments and phase split included — so the written
        // Game Review has what it needs without a second analysis.
        saveAnalysis(gameId, analysis);
        return analysis;
      });
      kickAutoReview();
    } catch (err) {
      console.error('[auto-analyze]', err);
    }
  });
}

// ---- PVP GAME ----

interface GameDbRow {
  id: number; user_id: number; opponent_user_id: number | null;
  white: string; black: string;
  user_color: 'white' | 'black'; time_control: string;
  external_id: string; pgn: string;
  white_time_ms: number | null; black_time_ms: number | null; last_move_at: string | null;
  rated: number | null; time_class: string | null;
  move_deadline: string | null; deadline_warned: number; draw_offer: string | null; takeback_request: string | null;
  end_time: string | null; created_at: string;
}

const PVP_ROW_COLUMNS = `id, user_id, opponent_user_id, white, black, user_color, time_control, external_id, pgn,
  white_time_ms, black_time_ms, last_move_at, rated, time_class,
  move_deadline, deadline_warned, draw_offer, takeback_request, end_time, created_at`;

// Persist clocks + last-move timestamp on every PvP move so a refresh / server
// restart can rehydrate the session without rolling clocks back to "initial"
// or, worse, gifting the opponent the time elapsed since their last move.
// Pending offers and the correspondence deadline ride along: in a game played
// over days, the answer to a draw offer may come after the session is gone.
function persistPvpClocks(session: PvpSession): void {
  db.prepare(`UPDATE games SET white_time_ms = ?, black_time_ms = ?, last_move_at = ?, pgn = ?,
                move_deadline = ?, deadline_warned = ?, draw_offer = ?, takeback_request = ?
              WHERE external_id = ?`)
    .run(session.whiteTimeMs, session.blackTimeMs, new Date(session.lastMoveAt).toISOString(),
         session.chess.pgn(),
         session.deadline !== null ? new Date(session.deadline).toISOString() : null,
         session.deadlineWarned ? 1 : 0, session.drawOffer, session.takebackRequest,
         session.external_id);
}

function asColor(v: string | null): 'white' | 'black' | null {
  return v === 'white' || v === 'black' ? v : null;
}

// SQLite's datetime('now') has no zone marker; it is UTC.
function parseDbTime(s: string | null): number {
  if (!s) return NaN;
  return Date.parse(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);
}

/** Build a session from either player's games row (both hold the same PGN,
 *  clocks and offers). Not registered in pvpSessions; the caller does that. */
function hydratePvpSession(row: GameDbRow): PvpSession | null {
  const opponentId = row.opponent_user_id ?? null;
  if (!opponentId) return null;
  // The row holds a "<base>+<inc>" seconds string (or 'untimed'), never a
  // preset keyword — resolveTimeControl handles both.
  const tc = resolveTimeControl(row.time_control);
  const corrPeriodMs = correspondencePeriodMs(row.time_control);
  // Hydrate chess state from saved PGN if present (lets us resume after
  // a server restart or a F5 refresh in the middle of a game).
  const chess = new Chess();
  if (row.pgn && row.pgn.trim()) {
    try { chess.loadPgn(row.pgn, { strict: false }); } catch (err) { console.warn('[pvp] pgn restore failed', err); }
  }
  // Restore the running clocks so a refresh doesn't reset the game to its
  // initial time control. Charge the side-to-move for any wall time elapsed
  // since the last move was persisted — otherwise a player who refreshes
  // mid-think would gift their opponent that span. If the game has no saved
  // state yet (first connection on a fresh challenge), fall back to initial.
  let whiteMs = row.white_time_ms;
  let blackMs = row.black_time_ms;
  let lastMoveAt = row.last_move_at ? Date.parse(row.last_move_at) : NaN;
  if (whiteMs == null || blackMs == null || !Number.isFinite(lastMoveAt)) {
    whiteMs = tc?.initial ?? 0;
    blackMs = tc?.initial ?? 0;
    lastMoveAt = Date.now();
  } else if (tc) {
    const elapsed = Math.max(0, Date.now() - lastMoveAt);
    if (chess.turn() === 'w') whiteMs = Math.max(0, whiteMs - elapsed);
    else                       blackMs = Math.max(0, blackMs - elapsed);
    lastMoveAt = Date.now();
  }
  // Correspondence has no clock to charge: the deadline is a fixed instant.
  let deadline: number | null = null;
  if (corrPeriodMs) {
    const last = parseDbTime(row.last_move_at);
    lastMoveAt = Number.isFinite(last) ? last : (parseDbTime(row.created_at) || Date.now());
    const stored = parseDbTime(row.move_deadline);
    deadline = Number.isFinite(stored) ? stored : lastMoveAt + corrPeriodMs;
  }
  const whiteId = row.user_color === 'white' ? row.user_id : opponentId;
  const blackId = row.user_color === 'black' ? row.user_id : opponentId;
  return {
    kind: 'pvp',
    game_id: row.id,
    external_id: row.external_id,
    chess,
    white: { user_id: whiteId, ws: null, visible: false, display_name: row.white, color: 'white' },
    black: { user_id: blackId, ws: null, visible: false, display_name: row.black, color: 'black' },
    timeControl: tc,
    whiteTimeMs: whiteMs,
    blackTimeMs: blackMs,
    lastMoveAt,
    saved: !!row.end_time,
    analysisEngine: null,
    analysisQueue: Promise.resolve(),
    drawOffer: asColor(row.draw_offer),
    takebackRequest: asColor(row.takeback_request),
    rematchOffer: null,
    rematchGame: null,
    corrPeriodMs,
    deadline,
    deadlineWarned: !!row.deadline_warned,
  };
}

/** Each player's own games row id (the one their links must carry). */
function rowIdFor(externalId: string, color: 'white' | 'black'): number | null {
  const r = db.prepare(`SELECT id FROM games WHERE external_id = ? AND user_color = ?`).get(externalId, color) as { id: number } | undefined;
  return r?.id ?? null;
}

const watching = (p: PvpPlayer) => !!p.ws && p.visible;

// Lobby nudge so both players' "Your games" list and nav badge catch up.
function announceGamesChanged(session: PvpSession): void {
  notifyUser(session.white.user_id, { type: 'games_changed' });
  notifyUser(session.black.user_id, { type: 'games_changed' });
}

/** Correspondence: the side to move missed the deadline → game over on time. */
async function expireIfDue(session: PvpSession, now = Date.now()): Promise<boolean> {
  if (session.saved || !session.corrPeriodMs || session.deadline === null || now < session.deadline) return false;
  const loser = session.chess.turn() === 'w' ? 'white' : 'black';
  await endPvpGame(session, timeoutResult(session.chess.fen(), loser), 'time');
  return true;
}

async function handlePvpConnection(ws: WebSocket, user: AuthedUser, gameId: number) {
  // Resolve game (this user's perspective row)
  const row = db.prepare(`SELECT ${PVP_ROW_COLUMNS} FROM games WHERE id = ? AND user_id = ?`).get(gameId, user.id) as GameDbRow | undefined;
  if (!row) {
    send(ws, 'error', { message: 'game_not_found' });
    ws.close();
    return;
  }

  let session = pvpSessions.get(row.external_id);
  if (!session) {
    const fresh = hydratePvpSession(row);
    if (!fresh) {
      send(ws, 'error', { message: 'no_opponent' });
      ws.close();
      return;
    }
    session = fresh;
    // A finished game (a push about it, an old link) is shown, never reopened.
    if (!session.saved) pvpSessions.set(row.external_id, session);
  }

  const myColor: 'white' | 'black' = row.user_color;
  const me: PvpPlayer = myColor === 'white' ? session.white : session.black;
  me.ws = ws;
  me.visible = true;
  const opp: PvpPlayer = myColor === 'white' ? session.black : session.white;

  send(ws, 'pvp_hello', {
    game_id: gameId,
    fen: session.chess.fen(),
    your_color: myColor,
    you: { user_id: me.user_id, display_name: me.display_name },
    opponent: { user_id: opp.user_id, display_name: opp.display_name, online: !!opp.ws },
    time_control: row.time_control,
    whiteTimeMs: session.whiteTimeMs,
    blackTimeMs: session.blackTimeMs,
    history: session.chess.history(),
    turn: session.chess.turn(),
    draw_offer: session.drawOffer,
    takeback_request: session.takebackRequest,
    correspondence: session.corrPeriodMs ? { period_ms: session.corrPeriodMs, deadline: session.deadline } : null,
  });
  if (session.saved) {
    const result = session.chess.header()['Result'] ?? '*';
    send(ws, 'game_over', { result, reason: '', fen: session.chess.fen() });
    send(ws, 'game_saved', { game_id: gameId });
    return;
  }
  if (opp.ws) send(opp.ws, 'opponent_status', { online: true });
  // Opened after the deadline passed, before the sweep got to it.
  if (await expireIfDue(session)) return;

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const type = msg.type as string;

    if (!session) return;

    try {
      if (type === 'move') {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const turn = session.chess.turn();
        if ((turn === 'w' && me !== session.white) || (turn === 'b' && me !== session.black)) {
          send(ws, 'error', { message: 'not your turn' });
          return;
        }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            await endPvpGame(session, turn === 'w' ? '0-1' : '1-0', 'time');
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }
        if (await expireIfDue(session)) return;

        const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }
        // A move answers any standing offer: the position it referred to is gone.
        session.drawOffer = null;
        session.takebackRequest = null;
        // Correspondence: the opponent now has a full period for their reply.
        if (session.corrPeriodMs) {
          session.lastMoveAt = Date.now();
          session.deadline = session.lastMoveAt + session.corrPeriodMs;
          session.deadlineWarned = false;
        }

        const payload = {
          type: 'move_made',
          fen: session.chess.fen(), san: move.san, uci, by: 'opponent',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          deadline: session.deadline,
        };
        // To opponent: the move came from "opponent". To self: came from "user".
        if (opp.ws) opp.ws.send(JSON.stringify(payload));
        send(ws, 'move_made', { ...payload, by: 'user' });

        // Persist clocks + PGN so a refresh on either side picks up exactly
        // here, charging only wall time elapsed since this update.
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }

        if (await checkPvpGameOver(session)) return;
        announceGamesChanged(session);
        // Correspondence only: a live game's opponent is at the board.
        if (session.corrPeriodMs && !watching(opp)) {
          const oppGameId = rowIdFor(session.external_id, opp.color);
          if (oppGameId) pushOpponentMoved(opp.user_id, {
            gameId: oppGameId, externalId: session.external_id, byName: me.display_name, san: move.san,
            timeLeftMs: session.deadline !== null ? session.deadline - Date.now() : null,
          });
        }
      } else if (type === 'visibility') {
        me.visible = msg.visible !== false;
      } else if (type === 'preview_move') {
        const uci = msg.uci as string;
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!);
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            send(ws, 'preview_result', { ok: true, uci, ...result });
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        });
      } else if (type === 'resign') {
        await endPvpGame(session, myColor === 'white' ? '0-1' : '1-0', 'resignation');

      // ---- Draw offers ------------------------------------------------------
      } else if (type === 'offer_draw') {
        if (session.saved) return;
        if (session.drawOffer === opp.color) {
          // Both sides want it: that's an acceptance.
          await endPvpGame(session, '1/2-1/2', 'agreement');
          return;
        }
        session.drawOffer = myColor;
        send(ws, 'draw_offered', { by: myColor });
        if (opp.ws) send(opp.ws, 'draw_offered', { by: myColor });
        afterOffer(session, me, opp, 'draw');
      } else if (type === 'accept_draw') {
        if (session.saved || session.drawOffer !== opp.color) return;
        await endPvpGame(session, '1/2-1/2', 'agreement');
      } else if (type === 'decline_draw') {
        if (session.drawOffer !== opp.color) return;
        session.drawOffer = null;
        send(ws, 'draw_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'draw_declined', { by: myColor });
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }

      // ---- Takebacks ---------------------------------------------------------
      } else if (type === 'request_takeback') {
        if (session.saved) return;
        // Nothing of mine to take back yet.
        const mine = session.chess.history().length >= (session.chess.turn() === myColor[0] ? 2 : 1);
        if (!mine) return;
        if (session.takebackRequest === opp.color) return; // theirs is pending; answer it instead
        session.takebackRequest = myColor;
        send(ws, 'takeback_requested', { by: myColor });
        if (opp.ws) send(opp.ws, 'takeback_requested', { by: myColor });
        afterOffer(session, me, opp, 'takeback');
      } else if (type === 'accept_takeback') {
        if (session.saved || session.takebackRequest !== opp.color) return;
        applyTakeback(session, opp.color);
        session.takebackRequest = null;
        session.drawOffer = null;
        // The player whose move came back gets a fresh period to replay it.
        if (session.corrPeriodMs) {
          session.deadline = session.lastMoveAt + session.corrPeriodMs;
          session.deadlineWarned = false;
        }
        const payload = {
          fen: session.chess.fen(), history: session.chess.history(), turn: session.chess.turn(),
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs, by: opp.color,
          deadline: session.deadline,
        };
        send(ws, 'takeback_applied', payload);
        if (opp.ws) send(opp.ws, 'takeback_applied', payload);
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }
        announceGamesChanged(session);
      } else if (type === 'decline_takeback') {
        if (session.takebackRequest !== opp.color) return;
        session.takebackRequest = null;
        send(ws, 'takeback_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'takeback_declined', { by: myColor });
        try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }

      // ---- Rematch (only once the game is over) ------------------------------
      } else if (type === 'offer_rematch' || type === 'accept_rematch') {
        if (!session.saved) return;
        if (session.rematchGame) {
          send(ws, 'rematch_start', { game_id: myColor === 'white' ? session.rematchGame.blackGameId : session.rematchGame.whiteGameId });
          return;
        }
        if (session.rematchOffer === opp.color) {
          // Colours swap: last game's white plays black.
          const pair = createPvpGamePair({
            externalId: `pvp-r${session.game_id}-${Date.now()}`,
            whiteUserId: session.black.user_id,
            blackUserId: session.white.user_id,
            whiteName: session.black.display_name,
            blackName: session.white.display_name,
            timeControl: session.corrPeriodMs ? `1/${session.corrPeriodMs / 1000}`
              : session.timeControl ? `${session.timeControl.initial / 1000}+${session.timeControl.increment / 1000}` : 'untimed',
          });
          session.rematchGame = pair;
          // Old white is the new black, and vice versa.
          if (session.white.ws) send(session.white.ws, 'rematch_start', { game_id: pair.blackGameId });
          if (session.black.ws) send(session.black.ws, 'rematch_start', { game_id: pair.whiteGameId });
          return;
        }
        if (type === 'accept_rematch') return; // nothing to accept
        session.rematchOffer = myColor;
        send(ws, 'rematch_offered', { by: myColor });
        if (opp.ws) send(opp.ws, 'rematch_offered', { by: myColor });
      } else if (type === 'decline_rematch') {
        if (session.rematchOffer !== opp.color) return;
        session.rematchOffer = null;
        send(ws, 'rematch_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'rematch_declined', { by: myColor });

      } else if (type === 'request_hint') {
        const turn = session.chess.turn();
        const isMyTurn = (turn === 'w' && me === session.white) || (turn === 'b' && me === session.black);
        if (!isMyTurn) { send(ws, 'hint', { best_uci: null, error: 'not_your_turn' }); return; }
        const fen = session.chess.fen();
        await runOnAnalysisEngine(session, async () => {
          try {
            const a = await ensureAnalysisEngine(session!);
            const ev = await a.evaluate(fen, 12);
            send(ws, 'hint', { best_uci: ev.bestMoveUci, eval_cp: ev.cp });
          } catch (err) {
            send(ws, 'hint', { best_uci: null, error: (err as Error).message });
          }
        });
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    if (!session) return;
    if (me.ws === ws) me.ws = null;
    if (opp.ws) send(opp.ws, 'opponent_status', { online: false });
    // If neither side is connected, drop the analysis engine now instead of
    // letting it idle until the 15-minute sweep. Reconnecting players get a
    // fresh one from ensureAnalysisEngine on demand.
    //
    // Through the analysis queue, like the bot path: a hint or blunder preview
    // may still be running on this engine, and killing it underneath its own
    // evaluate() both fails that request and lets a reconnecting player start a
    // replacement engine while this one is still winding down.
    if (!me.ws && !opp.ws && session.analysisEngine) {
      const dying = session;
      void runOnAnalysisEngine(dying, async () => {
        // Somebody came back while we waited our turn — keep their engine.
        if (dying.white.ws || dying.black.ws) return;
        await dying.analysisEngine?.quit().catch(() => { /* ignore */ });
        dying.analysisEngine = null;
      });
    }
  });
}

// A new draw offer or takeback request: kept on the rows so it outlives the
// session, and pushed when the opponent isn't looking (correspondence only).
function afterOffer(session: PvpSession, me: PvpPlayer, opp: PvpPlayer, kind: 'draw' | 'takeback'): void {
  try { persistPvpClocks(session); } catch (err) { console.warn('[pvp] persist failed', err); }
  announceGamesChanged(session);
  if (!session.corrPeriodMs || watching(opp)) return;
  const oppGameId = rowIdFor(session.external_id, opp.color);
  if (oppGameId) pushOffer(opp.user_id, { gameId: oppGameId, externalId: session.external_id, byName: me.display_name, kind });
}

async function checkPvpGameOver(session: PvpSession): Promise<boolean> {
  if (!session.chess.isGameOver()) return false;
  let result: '1-0' | '0-1' | '1/2-1/2' = '1/2-1/2';
  let reason: string = 'draw';
  if (session.chess.isCheckmate()) {
    result = session.chess.turn() === 'w' ? '0-1' : '1-0';
    reason = 'checkmate';
  } else if (session.chess.isStalemate()) reason = 'stalemate';
  else if (session.chess.isThreefoldRepetition()) reason = 'repetition';
  else if (session.chess.isInsufficientMaterial()) reason = 'insufficient_material';
  else if (session.chess.isDraw()) reason = 'fifty_move_or_draw';
  await endPvpGame(session, result, reason);
  return true;
}

async function endPvpGame(session: PvpSession, result: '1-0' | '0-1' | '1/2-1/2', reason: string) {
  if (session.saved) return;
  session.saved = true;
  const payload = { type: 'game_over', result, reason, fen: session.chess.fen() };
  if (session.white.ws) session.white.ws.send(JSON.stringify(payload));
  if (session.black.ws) session.black.ws.send(JSON.stringify(payload));

  session.chess.header('Event', 'Local PvP game');
  session.chess.header('White', session.white.display_name);
  session.chess.header('Black', session.black.display_name);
  session.chess.header('Result', result);
  session.chess.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = session.chess.pgn();

  // Update both DB rows (one per user) with PGN + result
  function userResult(color: 'white' | 'black'): 'win' | 'loss' | 'draw' {
    if (result === '1/2-1/2') return 'draw';
    if (result === '1-0') return color === 'white' ? 'win' : 'loss';
    return color === 'black' ? 'win' : 'loss';
  }
  const endTime = new Date().toISOString();
  db.prepare(`UPDATE games SET pgn = ?, result = ?, end_time = ? WHERE external_id = ? AND user_color = 'white'`)
    .run(pgn, userResult('white'), endTime, session.external_id);
  db.prepare(`UPDATE games SET pgn = ?, result = ?, end_time = ? WHERE external_id = ? AND user_color = 'black'`)
    .run(pgn, userResult('black'), endTime, session.external_id);
  db.prepare(`UPDATE games SET draw_offer = NULL, takeback_request = NULL WHERE external_id = ?`).run(session.external_id);
  announceGamesChanged(session);

  // Notify both with their personal game id so they can navigate to review
  for (const color of ['white', 'black'] as const) {
    const player = color === 'white' ? session.white : session.black;
    const row = db.prepare(`SELECT id FROM games WHERE external_id = ? AND user_color = ?`).get(session.external_id, color) as { id: number } | undefined;
    if (player.ws && row) send(player.ws, 'game_saved', { game_id: row.id });
    // Correspondence: the result may land while you are away (a timeout, a
    // resignation overnight). Live games end with both at the board.
    if (row && session.corrPeriodMs && !watching(player)) {
      const opponent = color === 'white' ? session.black : session.white;
      pushGameOver(player.user_id, {
        gameId: row.id, externalId: session.external_id, opponentName: opponent.display_name,
        outcome: userResult(color), reason,
      });
    }
  }

  if (session.analysisEngine) session.analysisEngine.quit().catch(() => { /* ignore */ });
  pvpSessions.delete(session.external_id);

  // Apply Glicko-1 rating updates if the game was rated.
  applyRatedUpdate(session, result);

  // Post-game analysis for both rows (full engine resources — the players watch it)
  setImmediate(async () => {
    try {
      // Look up the games row (any color) to get rating + opponent context for the
      // performance-rating estimator. The rating-before columns were stamped by
      // applyRatedUpdate above (or remain null for unrated games).
      const ids = db.prepare(`SELECT id, user_id, user_color, opponent_rating_before, user_rd_before FROM games WHERE external_id = ?`).all(session.external_id) as { id: number; user_id: number; user_color: 'white' | 'black' | null; opponent_rating_before: number | null; user_rd_before: number | null }[];
      for (const r of ids) {
        const score = scoreFor(result, r.user_color ?? 'white');
        await runAnalysisJob(r.id, r.user_id, 14, async (onProgress) => {
          const analysis = await analyzePgnFull(pgn, 14, {
            score,
            userColor: r.user_color ?? 'white',
            opponentRating: r.opponent_rating_before,
            opponentRd: r.user_rd_before,
          }, onProgress);
          saveAnalysis(r.id, analysis);
          return analysis;
        });
      }
      kickAutoReview();
      // Notify the still-connected sockets that analysis is ready
      for (const color of ['white', 'black'] as const) {
        const player = color === 'white' ? session.white : session.black;
        if (player.ws) send(player.ws, 'analysis_ready', {});
      }
    } catch (err) {
      console.error('[pvp-auto-analyze]', err);
    }
  });
}

// ---- CORRESPONDENCE SWEEP ----
//
// Correspondence games end on time with nobody connected, so the server has
// to notice. Every minute: end the games whose deadline has passed, and send
// the side to move its one "deadline approaching" reminder. Everything it
// reads is on the games rows, so a restart loses nothing — a deadline that
// passed while the server was down is enforced on the first sweep.

const SWEEP_INTERVAL_MS = 60_000;
const MAX_WARN_LEAD_MS = 12 * 3_600_000; // warnThresholdMs never exceeds this

export async function sweepCorrespondenceGames(now = Date.now()): Promise<{ ended: number; warned: number }> {
  const out = { ended: 0, warned: 0 };
  // One row per game (white's); deadlines far off are skipped in SQL.
  const rows = db.prepare(`SELECT ${PVP_ROW_COLUMNS} FROM games
    WHERE source = 'pvp' AND end_time IS NULL AND user_color = 'white'
      AND move_deadline IS NOT NULL AND move_deadline <= ?`)
    .all(new Date(now + MAX_WARN_LEAD_MS).toISOString()) as GameDbRow[];
  for (const row of rows) {
    try {
      let session = pvpSessions.get(row.external_id);
      if (!session) {
        const fresh = hydratePvpSession(row);
        if (!fresh || fresh.saved) continue;
        session = fresh;
      }
      if (session.saved || !session.corrPeriodMs || session.deadline === null) continue;
      if (session.chess.isGameOver()) continue; // ended by the move itself; checkPvpGameOver owns it
      if (now >= session.deadline) {
        if (!pvpSessions.has(row.external_id)) pvpSessions.set(row.external_id, session);
        await expireIfDue(session, now);
        out.ended++;
        continue;
      }
      const left = session.deadline - now;
      if (!session.deadlineWarned && left <= warnThresholdMs(session.corrPeriodMs)) {
        session.deadlineWarned = true;
        db.prepare(`UPDATE games SET deadline_warned = 1 WHERE external_id = ?`).run(session.external_id);
        const toMove = session.chess.turn() === 'w' ? session.white : session.black;
        const other = toMove === session.white ? session.black : session.white;
        const gameId = rowIdFor(session.external_id, toMove.color);
        if (gameId && !watching(toMove)) {
          pushDeadlineSoon(toMove.user_id, { gameId, externalId: session.external_id, opponentName: other.display_name, timeLeftMs: left });
        }
        out.warned++;
      }
    } catch (err) {
      console.warn('[corr-sweep]', row.external_id, err);
    }
  }
  return out;
}

let sweepTimer: NodeJS.Timeout | null = null;
export function startCorrespondenceSweep(): void {
  if (sweepTimer) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await sweepCorrespondenceGames(); } catch (err) { console.warn('[corr-sweep]', err); }
    finally { running = false; }
  };
  void tick();
  sweepTimer = setInterval(() => { void tick(); }, SWEEP_INTERVAL_MS);
  sweepTimer.unref();
}

function scoreFor(result: '1-0' | '0-1' | '1/2-1/2', color: 'white' | 'black'): 0 | 0.5 | 1 {
  if (result === '1/2-1/2') return 0.5;
  if (result === '1-0') return color === 'white' ? 1 : 0;
  return color === 'black' ? 1 : 0;
}

interface RatingRowDb { rating: number; rd: number; games_played: number; last_played_at: string | null }

/** Glicko-1 update for a finished rated PvP game. Idempotent — safe to call
 *  twice; the second invocation no-ops because `games.user_rating_after` is
 *  already populated. */
function applyRatedUpdate(session: PvpSession, result: '1-0' | '0-1' | '1/2-1/2'): void {
  // Look up both rows + the rating context.
  const rows = db.prepare(`
    SELECT id, user_id, user_color, opponent_user_id, time_class, rated, user_rating_after
    FROM games WHERE external_id = ?
  `).all(session.external_id) as { id: number; user_id: number; user_color: 'white' | 'black'; opponent_user_id: number | null; time_class: string | null; rated: number | null; user_rating_after: number | null }[];

  if (rows.length === 0) return;
  // Already updated? Skip.
  if (rows.some((r) => r.user_rating_after != null)) return;
  // Pull the rated flag + time class from any row (they're equal across the pair).
  const sample = rows[0]!;
  if (sample.rated !== 1) return;
  const tc = (sample.time_class as TimeClass | null) ?? classifyTimeControl(null);
  if (!tc) return;

  // Identify white + black rows.
  const whiteRow = rows.find((r) => r.user_color === 'white');
  const blackRow = rows.find((r) => r.user_color === 'black');
  if (!whiteRow || !blackRow) return;
  if (!whiteRow.user_id || !blackRow.user_id) return;

  // Load (or create at defaults) ratings for both users in this time class.
  const whiteRating = loadOrInitRating(whiteRow.user_id, tc);
  const blackRating = loadOrInitRating(blackRow.user_id, tc);

  // Inflate RDs by idle days first.
  const now = Date.now();
  const wDays = whiteRating.last_played_at ? Math.max(0, (now - Date.parse(whiteRating.last_played_at)) / 86_400_000) : 0;
  const bDays = blackRating.last_played_at ? Math.max(0, (now - Date.parse(blackRating.last_played_at)) / 86_400_000) : 0;
  const whiteRdInflated = inflateRd(whiteRating.rd, wDays);
  const blackRdInflated = inflateRd(blackRating.rd, bDays);

  const update = updatePair({
    whiteR: whiteRating.rating, whiteRd: whiteRdInflated,
    blackR: blackRating.rating, blackRd: blackRdInflated,
    result,
  });

  const nowIso = new Date(now).toISOString();
  // Persist rating snapshots on both games rows + bump the per-pool ratings table.
  const tx = db.transaction(() => {
    db.prepare(`UPDATE games SET
        user_rating_before = ?, user_rating_after = ?,
        opponent_rating_before = ?, opponent_rating_after = ?,
        user_rd_before = ?, user_rd_after = ?
      WHERE id = ?`).run(
      whiteRating.rating, update.white.newR,
      blackRating.rating, update.black.newR,
      whiteRdInflated, update.white.newRd,
      whiteRow.id,
    );
    db.prepare(`UPDATE games SET
        user_rating_before = ?, user_rating_after = ?,
        opponent_rating_before = ?, opponent_rating_after = ?,
        user_rd_before = ?, user_rd_after = ?
      WHERE id = ?`).run(
      blackRating.rating, update.black.newR,
      whiteRating.rating, update.white.newR,
      blackRdInflated, update.black.newRd,
      blackRow.id,
    );
    upsertRating(whiteRow.user_id, tc, update.white.newR, update.white.newRd, nowIso);
    upsertRating(blackRow.user_id, tc, update.black.newR, update.black.newRd, nowIso);
    db.prepare(`INSERT INTO rating_history (game_id, user_id, time_class, rating_before, rating_after, rd_before, rd_after)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(whiteRow.id, whiteRow.user_id, tc, whiteRating.rating, update.white.newR, whiteRdInflated, update.white.newRd);
    db.prepare(`INSERT INTO rating_history (game_id, user_id, time_class, rating_before, rating_after, rd_before, rd_after)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(blackRow.id, blackRow.user_id, tc, blackRating.rating, update.black.newR, blackRdInflated, update.black.newRd);
  });
  tx();
}

function loadOrInitRating(userId: number, tc: TimeClass): RatingRowDb {
  const row = db.prepare(`SELECT rating, rd, games_played, last_played_at
                          FROM ratings WHERE user_id = ? AND time_class = ?`)
    .get(userId, tc) as RatingRowDb | undefined;
  if (row) return row;
  return { rating: GLICKO_DEFAULTS.rating, rd: GLICKO_DEFAULTS.rd, games_played: 0, last_played_at: null };
}

function upsertRating(userId: number, tc: TimeClass, rating: number, rd: number, lastIso: string): void {
  db.prepare(`INSERT INTO ratings (user_id, time_class, rating, rd, games_played, last_played_at)
              VALUES (?, ?, ?, ?, 1, ?)
              ON CONFLICT(user_id, time_class) DO UPDATE SET
                rating = excluded.rating,
                rd = excluded.rd,
                games_played = ratings.games_played + 1,
                last_played_at = excluded.last_played_at
            `).run(userId, tc, rating, rd, lastIso);
}
