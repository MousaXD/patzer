import { bindSocketSession, socketAuthorized, onPlayMessage, closeOwnedWebSockets } from './sessionGuard.js';
import {applicationDrain} from '../applicationDrain.js';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import { Chess } from 'chess.js';
import { applyPvpRematch } from '../chess/pvpRematch.js';
import { resolveTimeControl } from '../chess/timeClass.js';
import { applyTakeback } from '../chess/takeback.js';
import { persistLiveBotGame, loadLiveBotGame, updateLiveBotGame, finalizeLiveBotGame, isLiveBotController, type LiveBotLease, type LiveBotRow } from '../chess/liveBotGames.js';
import { lookupUser, SESSION_COOKIE_NAME } from '../auth/sessions.js';
import { isAllowedWsOrigin, parseCookies } from './cookies.js';
import { runOwnerAnalysis } from '../chess/engineProcessBudget.js';
import { StockfishEngine } from '../chess/stockfish.js';
import { validBoardScore } from '../chess/engineScore.js';
import { BoundedAnalysisQueue, ensureLiveAnalysisEngine } from '../chess/analysisAgentWork.js';
import { db } from '../db.js';
import { enqueueFinishedAnalysis } from '../chess/finishedAnalysisJobs.js';
import { kickFinishedAnalysis } from '../finishedAnalysisWorker.js';
import { classifyByWpDrop, refineClassification, normalizeEval, cpToWinPct, SCORING_VERSION,cpLossForPly,winDropForPly } from '../chess/classifier.js';
import { classifyTimeControl, type TimeClass } from '../chess/timeClass.js';
import { GLICKO_DEFAULTS, inflateRd, updatePair } from '../chess/glicko.js';
import { chatStream, llmConfigured } from '../coach/llm.js';
import { coachExplain } from '../coach/explain.js';
import type { AuthedUser, Difficulty, Classification } from '../types.js';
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

const DIFFICULTY: Record<Difficulty, DifficultyConfig> = {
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

const TIME_CONTROLS: Record<string, { initial: number; increment: number } | null> = {
  bullet:    { initial: 60_000,    increment: 0 },
  blitz:     { initial: 5 * 60_000, increment: 0 },
  rapid:     { initial: 10 * 60_000, increment: 0 },
  classical: { initial: 30 * 60_000, increment: 0 },
  untimed:   null,
};

// ---- BOT SESSION ----

interface BotSession {
  lease: LiveBotLease | null;
  kind: 'bot';
  user: AuthedUser;
  chess: Chess;
  engine: StockfishEngine;            // plays the bot moves at chosen skill
  analysisEngine: StockfishEngine | null; // lazy, used for hints + classification + blunder preview at full strength
  analysisQueue: BoundedAnalysisQueue;       // serializes evaluations on the analysis engine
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

interface PvpPlayer { user_id: number; ws: WebSocket | null; display_name: string; color: 'white' | 'black' }
interface PvpSession {
  kind: 'pvp';
  game_id: number;
  whiteGameId: number;
  blackGameId: number;
  external_id: string;
  persistedPgn: string;
  persistedWhiteRevision: number;
  persistedBlackRevision: number;
  chess: Chess;
  white: PvpPlayer;
  black: PvpPlayer;
  timeControl: { initial: number; increment: number } | null;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
  rated: boolean;
  saved: boolean;
  analysisEngine: StockfishEngine | null;
  analysisQueue: BoundedAnalysisQueue;
  // Pending offers, by the colour that made them. Cleared on any move (a draw
  // offer or takeback request only stands until the position changes).
  drawOffer: 'white' | 'black' | null;
  takebackRequest: 'white' | 'black' | null;
}

// Both authenticated perspectives resolve to the exact White game row.
// external_id is not globally unique across users or providers.
const pvpSessions = new Map<number, PvpSession>();

// Drop PvP sessions where neither side has been connected for a long time.
// Without this, an abandoned game accumulates a Chess instance + an idle
// Stockfish analysis engine + waiter set in memory until the process exits.
// PGN + clocks are already persisted to the games row, so a returning player
// rehydrates from disk without losing state.
const PVP_IDLE_TTL_MS = 15 * 60_000;
const PVP_LONG_TTL_MS = 6 * 60 * 60_000; // even with one side connected, drop after 6h
setInterval(() => {
  const now = Date.now();
  for (const [key, s] of pvpSessions) {
    const bothGone = !s.white.ws && !s.black.ws;
    const idleFor = now - s.lastMoveAt;
    if (bothGone && idleFor > PVP_IDLE_TTL_MS) {
      stopLiveAnalysis(s);
      pvpSessions.delete(key);
    } else if (idleFor > PVP_LONG_TTL_MS) {
      stopLiveAnalysis(s);
      pvpSessions.delete(key);
    }
  }
}, 5 * 60_000).unref();

function parsePlayEnvelope(raw: string): (Record<string, unknown> & { type: string }) | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const msg = value as Record<string, unknown>;
    if (typeof msg.type !== 'string' || msg.type.length > 64) return null;
    return msg as Record<string, unknown> & { type: string };
  } catch { return null; }
}

function send(ws: WebSocket, type: string, data: Record<string, unknown> = {}) {
  if (socketAuthorized(ws)) ws.send(JSON.stringify({ type, ...data }));
}

type LiveAnalysisHolder = { analysisEngine: StockfishEngine | null; analysisQueue: BoundedAnalysisQueue };

async function ensureAnalysisEngine(holder: LiveAnalysisHolder, current: () => boolean): Promise<StockfishEngine> {
  return ensureLiveAnalysisEngine(holder, () => new StockfishEngine(), async e => {
    await e.setOption('Skill Level', 20);
    await e.setOption('Threads', '1');
    await e.setOption('Hash', '32');
  }, () => !holder.analysisQueue.isCancelled && current());
}

function stopLiveAnalysis(holder: LiveAnalysisHolder): void {
  void holder.analysisQueue.cancel();
  void holder.analysisEngine?.quit().catch(() => {});
}

// FIFO per session, bounded including the running request. Each analysis
// request owns its application ticket and child through shutdown in both modes.
// A PvP session may alternate requesting owners; never reuse a child
// charged to the preceding owner. Ordinary bot play retains its own reserve.
type AnalysisFollowup = (signal: AbortSignal) => Promise<void>;
function runOnAnalysisEngine(holder: LiveAnalysisHolder, owner: number, ws: WebSocket,
  fn: () => Promise<void | AnalysisFollowup>,
  onRejected: (error: string) => void = () => {}): Promise<void> {
  const controller = new AbortController();
  const signal=AbortSignal.any([controller.signal,holder.analysisQueue.signal,applicationDrain.signal]);
  const onClose = () => controller.abort();
  ws.once('close', onClose);
  const check=()=>{if(!socketAuthorized(ws))controller.abort();};
  check();
  const watcher=setInterval(check,200);watcher.unref();
  const work = holder.analysisQueue.tryRun(async () => {
    signal.throwIfAborted();
    const evaluate = async () => {
      signal.throwIfAborted();
      const stop = () => { void holder.analysisEngine?.quit().catch(() => {}); };
      signal.addEventListener('abort', stop, {once:true});
      try {
        return await fn();
      } finally {
        signal.removeEventListener('abort', stop);
        await holder.analysisEngine?.quit();
      }
    };
    const followup = await runOwnerAnalysis(db.name, owner, evaluate, signal);
    // Coaching can acquire its own ticket only AFTER classification has
    // retired its child. Keep the followup inside the bounded session queue.
    signal.throwIfAborted();
    await followup?.(signal);
  });
  if (!work) {
    clearInterval(watcher);
    ws.off('close', onClose);
    onRejected('engine_busy');
    return Promise.resolve();
  }
  return work.catch(error => onRejected(error instanceof Error ? error.message : String(error)))
    .finally(() => {
      clearInterval(watcher);
      ws.off('close', onClose);
    });
}

// Quick-classify a played move: eval position before (best move + score),
// eval position after (next best for opponent), compute cp_loss + classification.
export async function quickClassify(args: {
  engine: Pick<StockfishEngine, 'evaluate'>;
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

  const valid = (e: { cp: number | null; mate: number | null }, fen: string) => {
    const board=new Chess(fen);
    return validBoardScore(e,board,Number(board.fen().split(' ')[4])>=150);
  };
  if (!valid(evBefore, args.fenBefore) || !valid(evAfter, args.fenAfter)) {
    throw new Error('engine_invalid_score');
  }
  const beforeWhite = normalizeEval(evBefore.cp, evBefore.mate, stmBefore) || 0;
  const afterWhite = normalizeEval(evAfter.cp, evAfter.mate, stmAfter) || 0;

  // Compute from player's POV (the side that just moved)
  const playerColor = stmBefore;
  const playerBefore = playerColor === 'w' ? beforeWhite : -beforeWhite;
  const playerAfter = playerColor === 'w' ? afterWhite : -afterWhite;

  const wpBefore = cpToWinPct(playerBefore);
  const wpAfter = cpToWinPct(playerAfter);
  const wpDrop = winDropForPly(playerBefore,playerAfter,wpBefore,wpAfter);
  const cp_loss = cpLossForPly(playerBefore,playerAfter);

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
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws/play')) return;
    if(applicationDrain.draining){
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();return;
    }
    if (req.headers.authorization !== undefined) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isAllowedWsOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    let user: AuthedUser | null = null;
    const signed = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
    try {
      user = lookupUser(signed);
    } catch {
      user = null;
    }
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Protocol/size errors can occur after upgrade; consume the socket error
      // and let the close handler release the session.
      ws.on('error', () => {});
      bindSocketSession(ws, signed!, user.id);
      const release=applicationDrain.enter();
      if(!release){ws.close(1012,'server_restarting');return;}
      void routeConnection(ws,user,req).catch(()=>{
        send(ws,'error',{message:'game_connection_failed'});ws.close();
      }).finally(release);
    });
  });
  return ()=>closeOwnedWebSockets(wss);
}

async function routeConnection(ws: WebSocket, user: AuthedUser, req: IncomingMessage) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const gameParam = url.searchParams.get('game');
  if (gameParam) {
    const gameId = Number(gameParam);
    if (!Number.isFinite(gameId)) {
      send(ws, 'error', { message: 'invalid game id' });
      ws.close();
      return;
    }
    await handlePvpConnection(ws, user, gameId).catch(() => {
      send(ws,'error',{message:'game_connection_failed'});
      ws.close();
    });
  } else {
    await handleBotConnection(ws, user);
  }
}

// Snapshot a live bot game so a closed tab, a dead socket or a server restart
// no longer throws it away.
function snapshot(session: BotSession, expected?: LiveBotRow | null, resume = false): void {
  const snap = {
    user_id: session.user.id,
    difficulty: session.difficulty,
    user_color: session.userColor,
    tcKey: session.tcKey,
    pgn: session.chess.pgn(),
    whiteTimeMs: session.whiteTimeMs,
    blackTimeMs: session.blackTimeMs,
    lastMoveAt: session.lastMoveAt,
  };
  session.lease = session.lease
    ? updateLiveBotGame(snap, session.lease)
    : persistLiveBotGame(snap, expected, resume);
}
function currentBot(session: BotSession): boolean {
  return !!session.lease && !session.saved && isLiveBotController(session.user.id, session.lease);
}
function moveClock(session: BotSession) {
  return { whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs, lastMoveAt: session.lastMoveAt };
}
function commitBotMove(session: BotSession, prior: ReturnType<typeof moveClock>): void {
  try { snapshot(session); }
  catch (err) { session.chess.undo(); Object.assign(session, prior); throw err; }
}

// ---- BOT GAME ----

async function handleBotConnection(ws: WebSocket, user: AuthedUser) {
  let session: BotSession | null = null;
  let closed = false;
  let sessionGen = 0;

  // What is resumable is answered by GET /api/games/live, before a socket is
  // opened at all; this socket's job is to resume, not to advertise.
  send(ws, 'hello', { user: { id: user.id, username: user.username, display_name: user.profile.display_name } });

  onPlayMessage(ws,async (raw) => {
    if (!socketAuthorized(ws,true)) return;
    const msg = parsePlayEnvelope(raw.toString());
    if (!msg) return;
    const type = msg.type;

    try {
      if (session && type !== 'new_game' && type !== 'resume' && !currentBot(session)) {
        send(ws, 'error', { message: 'bot_state_changed' });
        return;
      }
      if (session && type !== 'new_game' && type !== 'resume' && session.chess.isGameOver()) {
        await checkBotGameOver(ws, session);
        return;
      }
      if (type === 'new_game') {
        const expectedRow = loadLiveBotGame(user.id);
        const rawDiff = typeof msg.difficulty === 'string' ? msg.difficulty : 'medium';
        if (!Object.hasOwn(DIFFICULTY, rawDiff)) { send(ws, 'error', { message: 'invalid difficulty' }); return; }
        const difficulty = rawDiff as Difficulty;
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

        const gen = ++sessionGen;
        if (session) {
          session.engine.quit().catch(() => { /* ignore */ });
          stopLiveAnalysis(session);
          session = null;
        }

        const engine = new StockfishEngine(undefined, 'play');
        try {
          await engine.start();
          const conf = DIFFICULTY[difficulty];
          await engine.setOption('Threads', '1');
          await engine.setOption('Hash', '32');
          await applyDifficulty(engine, conf);
          await engine.newGame();
        } catch (err) {
          engine.quit().catch(() => { /* ignore */ });
          throw err;
        }
        if (closed || gen !== sessionGen || !socketAuthorized(ws)) {
          engine.quit().catch(() => { /* ignore */ });
          return;
        }

        session = {
          kind: 'bot', user, lease: null,
          chess: fromPosition ?? new Chess(), engine, analysisEngine: null, analysisQueue: new BoundedAnalysisQueue(),
          difficulty, userColor,
          tcKey,
          timeControl: tc,
          whiteTimeMs: tc?.initial ?? 0,
          blackTimeMs: tc?.initial ?? 0,
          lastMoveAt: Date.now(),
          saved: false,
          startFen,
        };
        // Spelled out even for the normal start position: the headers
        // are what a resumed game, the
        // analyzer and Game Review read the start from.
        if (startFen) { session.chess.header('SetUp', '1'); session.chess.header('FEN', startFen); }
        // Starting a game replaces whatever was in progress — you only get one.
        try { snapshot(session, expectedRow); }
        catch (err) { session = null; void engine.quit().catch(() => {}); throw err; }

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          start_fen: startFen,
          history: session.chess.history(),
        });

        if (session.chess.turn() !== userColor[0]) {
          const active = session;
          await playBotMove(ws, active, () => !closed && session === active);
        }
      } else if (type === 'resume') {
        const row = loadLiveBotGame(user.id);
        if (!row) { send(ws, 'resume_failed', { message: 'no_game' }); return; }

        const chess = new Chess();
        try {
          if (row.pgn.trim()) chess.loadPgn(row.pgn, { strict: false });
        } catch {
          console.warn('[live-bot] pgn restore failed');
          send(ws, 'resume_failed', { message: 'corrupt' });
          return;
        }
        const gen = ++sessionGen;
        if (session) {
          session.engine.quit().catch(() => { /* ignore */ });
          stopLiveAnalysis(session);
          session = null;
        }

        const difficulty = (row.difficulty in DIFFICULTY ? row.difficulty : 'medium') as Difficulty;
        const tcKey = row.time_control;
        const tc = TIME_CONTROLS[tcKey] ?? null;

        const engine = new StockfishEngine(undefined, 'play');
        try {
          await engine.start();
          await engine.setOption('Threads', '1');
          await engine.setOption('Hash', '32');
          await applyDifficulty(engine, DIFFICULTY[difficulty]);
          await engine.newGame();
        } catch (err) {
          engine.quit().catch(() => { /* ignore */ });
          throw err;
        }
        if (closed || gen !== sessionGen || !socketAuthorized(ws)) {
          engine.quit().catch(() => { /* ignore */ });
          return;
        }

        // Clocks come back exactly as they were at the last move, and the
        // elapsed wall time is NOT charged. PvP does charge it, because over
        // there a human is sitting across the board waiting for you. Here the
        // opponent is a process that was not even running — flagging someone
        // for closing a tab would punish the very thing this release fixes.
        // Bot games are unrated, so there is nothing to protect.
        session = {
          kind: 'bot', user, lease: null,
          chess, engine, analysisEngine: null, analysisQueue: new BoundedAnalysisQueue(),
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
        try { snapshot(session, row, true); }
        catch (err) { session = null; void engine.quit().catch(() => {}); throw err; }

        send(ws, 'game_started', {
          fen: session.chess.fen(), turn: session.chess.turn(),
          difficulty, userColor: session.userColor, time_control: tcKey,
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
          history: session.chess.history(),
          start_fen: session.startFen,
          resumed: true,
        });

        if (await checkBotGameOver(ws, session)) return;
        // You may have moved and then closed the tab before the bot replied.
        if (session.chess.turn() !== session.userColor[0]) {
          const active = session;
          await playBotMove(ws, active, () => !closed && session === active);
        }
      } else if (type === 'move' && session) {
        if (session.saved) return;
        const uci = typeof msg.uci === 'string' ? msg.uci : '';
        if (!uci || uci.length < 4) return;
        const turn = session.chess.turn();
        const expected = session.userColor[0];
        if (turn !== expected) { send(ws, 'error', { message: 'not your turn' }); return; }

        const fenBefore = session.chess.fen();
        const priorClock = moveClock(session);
        let move;
        try {
          move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        } catch {
          move = null;
        }
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            session.chess.undo();
            try { await endBotGame(ws, session, turn === 'w' ? '0-1' : '1-0', 'time'); }
            catch (err) { Object.assign(session, priorClock); throw err; }
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }

        commitBotMove(session, priorClock);
        send(ws, 'move_made', {
          fen: session.chess.fen(), san: move.san, uci, by: 'user',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
        });

        // Capture the post-user-move state SYNCHRONOUSLY before the bot moves.
        // (Reading session.chess.fen() inside the async IIFE was racing with playBotMove.)
        const fenAfterUserMove = session.chess.fen();
        const userPly = session.chess.history().length;
        const active = session;
        void runOnAnalysisEngine(active, user.id, ws, async () => {
          if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
          try {
            const a = await ensureAnalysisEngine(active, () => session === active && currentBot(active) && socketAuthorized(ws));
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter: fenAfterUserMove,
              moveUci: uci, depth: 10,
            });
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            return async (signal:AbortSignal) => {
              if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
              send(ws,'move_classified',{
                ply:userPly,uci,classification:result.classification,cp_loss:result.cp_loss,
                best_uci:result.best_uci,best_san:result.best_san,by:'user',
              });
              if(user.profile.coach_behavior!=='always_on_pedagogical'||!llmConfigured()
                ||!['blunder','mistake'].includes(result.classification))return;
              try {
                const answer=await coachExplain({
                  fen:fenBefore,player:fenBefore.split(' ')[1]==='w'?'White':'Black',
                  played_san:move.san,best_san:result.best_san,classification:result.classification,
                  cp_loss:result.cp_loss,user_perspective:true,
                },user.id,user.profile.language,user.profile.audience,{numPredict:200,temperature:0.2,signal});
                if(session!==active||!currentBot(active)||!socketAuthorized(ws)||signal.aborted)return;
                send(ws,'coach_chunk',{ply:userPly,text:answer.text});
                send(ws,'coach_done',{ply:userPly,text:answer.text,actions:answer.actions});
              }catch{console.warn('[auto-coach] failed');}
            };
          } catch {
            console.error('[classify-user-move] failed');
          }
        });

        if (await checkBotGameOver(ws, active)) return;
        await playBotMove(ws, active, () => !closed && session === active);
      } else if (type === 'preview_move' && session) {
        // Used by kid mode — pre-evaluate before committing
        const uci = typeof msg.uci === 'string' ? msg.uci : '';
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        const active = session;
        await runOnAnalysisEngine(active, user.id, ws, async () => {
          if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
          if (active.saved || active.chess.fen() !== fenBefore) {
            send(ws, 'preview_result', { ok: false, message: 'position_changed' }); return;
          }
          try {
            const a = await ensureAnalysisEngine(active, () => session === active && currentBot(active) && socketAuthorized(ws));
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            if (active.saved || active.chess.fen() !== fenBefore) {
              send(ws, 'preview_result', { ok: false, message: 'position_changed' }); return;
            }
            return async () => {
              if(session!==active||!currentBot(active)||!socketAuthorized(ws))return;
              if(active.chess.fen()!==fenBefore){send(ws,'preview_result',{ok:false,message:'position_changed'});return;}
              send(ws,'preview_result',{ok:true,uci,...result});
            };
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        }, message => send(ws, 'preview_result', { ok: false, message }));
      } else if (type === 'resign' && session) {
        await endBotGame(ws, session, session.userColor === 'white' ? '0-1' : '1-0', 'resignation');
      } else if (type === 'request_hint' && session) {
        // Use the analysis engine, NOT the bot engine — avoids contention
        // and keeps the bot game state clean.
        const fen = session.chess.fen();
        const active = session;
        await runOnAnalysisEngine(active, user.id, ws, async () => {
          if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
          if (active.saved || active.chess.fen() !== fen) {
            send(ws, 'hint', { best_uci: null, error: 'position_changed' }); return;
          }
          try {
            const a = await ensureAnalysisEngine(active, () => session === active && currentBot(active) && socketAuthorized(ws));
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            const ev = await a.evaluate(fen, 12);
            if (session !== active || !currentBot(active) || !socketAuthorized(ws)) return;
            if (active.saved || active.chess.fen() !== fen) {
              send(ws, 'hint', { best_uci: null, error: 'position_changed' }); return;
            }
            return async () => {
              if(session!==active||!currentBot(active)||!socketAuthorized(ws))return;
              if(active.chess.fen()!==fen){send(ws,'hint',{best_uci:null,error:'position_changed'});return;}
              send(ws,'hint',{best_uci:ev.bestMoveUci,eval_cp:ev.cp});
            };
          } catch (err) {
            send(ws, 'hint', { best_uci: null, error: (err as Error).message });
          }
        }, error => send(ws, 'hint', { best_uci: null, error }));
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    closed = true;
    sessionGen++;
    if (session) {
      session.engine.quit().catch(() => { /* ignore */ });
      stopLiveAnalysis(session);
    }
  });
}

async function playBotMove(ws: WebSocket, session: BotSession, current: () => boolean) {
  if (!current() || !socketAuthorized(ws) || !currentBot(session)) return;
  const conf = DIFFICULTY[session.difficulty];
  // Strength is now baked in via UCI_LimitStrength/UCI_Elo at session start —
  // we only pass the search budget here.
  const timeMod = session.timeControl ? 
	Math.pow(session.timeControl.initial, .48) : 
	conf.movetimeMs * 1.28; // give the bot some more time in longer games,
				// or perhaps simply wait idle until we play the move.
				// it feels odd if every move by a 'kid' comes faster
				// than a human can comprehend.
  const uci = await session.engine.bestMove(session.chess.fen(), {
    movetimeMs: Math.max(50, Math.round((conf.movetimeMs * .72) + (Math.random() * timeMod))),
    depth: conf.depth
  });
  if (!uci || !current() || !socketAuthorized(ws) || !currentBot(session)) return;
  const priorClock = moveClock(session);
  if (session.timeControl) {
    const elapsed = Date.now() - session.lastMoveAt;
    const turn = session.chess.turn();
    if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
    session.lastMoveAt = Date.now();
  }
  const move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
  if (!move) return;
  commitBotMove(session, priorClock);
  send(ws, 'move_made', {
    fen: session.chess.fen(), san: move.san, uci, by: 'engine',
    whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
  });
  await checkBotGameOver(ws, session);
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
  if (!session.lease || !currentBot(session)) throw new Error('bot_state_changed');

  const userId = session.user.id;
  const white = session.userColor === 'white' ? session.user.profile.display_name : `Stockfish (${session.difficulty})`;
  const black = session.userColor === 'black' ? session.user.profile.display_name : `Stockfish (${session.difficulty})`;

  const finished = new Chess();
  finished.loadPgn(session.chess.pgn(), { strict: false });
  if (session.startFen) finished.header('SetUp', '1', 'FEN', session.startFen);
  finished.header('Event', session.startFen ? 'Local game vs bot, from a position' : 'Local game vs bot');
  finished.header('White', white);
  finished.header('Black', black);
  finished.header('Result', result);
  finished.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = finished.pgn();

  const tcString = session.timeControl
    ? `${session.timeControl.initial / 1000}+${session.timeControl.increment / 1000}`
    : 'untimed';
  const tcClass = classifyTimeControl(tcString);
  const gameId = finalizeLiveBotGame(userId, session.lease, externalId => {
    const id=Number(db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, end_time, user_color, rated, time_class, start_fen)
    VALUES (?, 'played', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    userId,
    externalId,
    pgn, white, black,
    result === '1-0' && session.userColor === 'white' || result === '0-1' && session.userColor === 'black' ? 'win'
      : result === '1/2-1/2' ? 'draw' : 'loss',
    tcString,
    new Date().toISOString(),
    session.userColor,
    tcClass,
    session.startFen,
  ).lastInsertRowid);
    enqueueFinishedAnalysis(db,[id]);
    return id;
  });
  session.saved = true;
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
  const drained=session.analysisQueue.seal().then(() => session.analysisEngine?.quit());
  void drained.catch(() => {});
  void drained.catch(()=>undefined).then(()=>kickFinishedAnalysis());
}

// ---- PVP GAME ----

interface GameDbRow {
  id: number; user_id: number; opponent_user_id: number | null;
  white: string; black: string;
  user_color: 'white' | 'black'; time_control: string;
  external_id: string; pgn: string; result: string | null;
  white_time_ms: number | null; black_time_ms: number | null; last_move_at: string | null;
  rated: number | null; time_class: string | null; source_revision: number;
}

// Persist clocks + last-move timestamp on every PvP move so a refresh / server
// restart can rehydrate the session without rolling clocks back to "initial"
// or, worse, gifting the opponent the time elapsed since their last move.
function persistPvpClocks(session: PvpSession): void {
  const revisions = db.transaction(() => {
    const {white,black} = currentPvpRows(session);
    if (!unfinished(white.result) || !unfinished(black.result)) throw new Error('game_over');
    if (white.pgn !== session.persistedPgn || white.source_revision !== session.persistedWhiteRevision ||
      black.source_revision !== session.persistedBlackRevision) throw new Error('stale_pvp_state');
    const updated = db.prepare(`UPDATE games SET white_time_ms=?,black_time_ms=?,last_move_at=?,pgn=?
      WHERE source='pvp' AND id IN (?,?)`)
      .run(session.whiteTimeMs,session.blackTimeMs,new Date(session.lastMoveAt).toISOString(),
        session.chess.pgn(),white.id,black.id);
    if (updated.changes !== 2) throw new Error('inconsistent_pair');
    return currentPvpRows(session);
  }).immediate();
  session.persistedPgn = session.chess.pgn();
  session.persistedWhiteRevision=revisions.white.source_revision;
  session.persistedBlackRevision=revisions.black.source_revision;
}

function unfinished(result: string | null): boolean {
  return result === null || result === 'unknown';
}
function compatibleResults(a: string | null,b: string | null): boolean {
  return (unfinished(a) && unfinished(b)) ||
    (a === 'draw' && b === 'draw') || (a === 'win' && b === 'loss') || (a === 'loss' && b === 'win');
}

function currentPvpRows(session: PvpSession) {
  const rows = db.prepare(`SELECT id,user_id,opponent_user_id,user_color,result,pgn,rated,time_class,time_control,
      user_rating_after,source_revision FROM games WHERE source='pvp' AND external_id=? AND id IN (?,?)`)
    .all(session.external_id,session.whiteGameId,session.blackGameId) as (GameDbRow & {user_rating_after:number|null})[];
  const white = rows.find(r=>r.id===session.whiteGameId);
  const black = rows.find(r=>r.id===session.blackGameId);
  if (!white || !black || white.user_color !== 'white' || black.user_color !== 'black' ||
      white.user_id !== session.white.user_id || black.user_id !== session.black.user_id ||
      white.opponent_user_id !== black.user_id || black.opponent_user_id !== white.user_id ||
      !compatibleResults(white.result,black.result) || white.pgn !== black.pgn ||
      white.rated !== black.rated || white.time_class !== black.time_class ||
      white.time_control !== black.time_control) throw new Error('inconsistent_pair');
  return {white,black};
}

function currentPvpAnalysis(session:PvpSession):boolean{
  try{
    const {white,black}=currentPvpRows(session);
    return !session.saved&&!session.rated&&white.rated===0&&black.rated===0&&unfinished(white.result)&&unfinished(black.result)
      &&white.pgn===session.persistedPgn&&white.source_revision===session.persistedWhiteRevision
      &&black.source_revision===session.persistedBlackRevision;
  }catch{return false;}
}

async function handlePvpConnection(ws: WebSocket, user: AuthedUser, gameId: number) {
  // Resolve game (this user's perspective row)
  const row = db.prepare(`SELECT id, user_id, opponent_user_id, white, black, user_color, time_control, external_id, pgn, result, white_time_ms, black_time_ms, last_move_at, rated, time_class, source_revision FROM games WHERE id = ? AND user_id = ? AND source='pvp'`).get(gameId, user.id) as GameDbRow | undefined;
  if (!row) {
    send(ws, 'error', { message: 'game_not_found' });
    ws.close();
    return;
  }

  const opponentId = row.opponent_user_id;
  const peer = db.prepare(`SELECT id,user_id,opponent_user_id,user_color,pgn,result,time_control,rated,time_class,source_revision
    FROM games WHERE source='pvp' AND external_id=? AND user_id=? AND opponent_user_id=?
      AND user_color=?`).get(row.external_id,opponentId,user.id,row.user_color==='white'?'black':'white') as GameDbRow | undefined;
  if (!peer || !opponentId || !['white','black'].includes(row.user_color) ||
    peer.pgn !== row.pgn || peer.time_control !== row.time_control || peer.rated !== row.rated ||
    peer.time_class !== row.time_class || !compatibleResults(row.result,peer.result)) {
    send(ws,'error',{message:'inconsistent_pair'});
    ws.close();
    return;
  }
  const whiteGameId = row.user_color === 'white' ? row.id : peer.id;
  const blackGameId = row.user_color === 'black' ? row.id : peer.id;
  const whiteRevision = row.user_color==='white' ? row.source_revision : peer.source_revision;
  const blackRevision = row.user_color==='black' ? row.source_revision : peer.source_revision;
  let session = pvpSessions.get(whiteGameId);
  if (session && (session.persistedPgn !== row.pgn || session.persistedWhiteRevision !== whiteRevision ||
    session.persistedBlackRevision !== blackRevision)) {
    for (const player of [session.white, session.black]) player.ws?.close(4000,'session_replaced');
    stopLiveAnalysis(session);
    pvpSessions.delete(whiteGameId);
    session = undefined;
  }
  if (!session) {
    // The row holds a "<base>+<inc>" seconds string (or 'untimed'), never a
    // preset keyword — resolveTimeControl handles both.
    const tc = resolveTimeControl(row.time_control);
    // Hydrate chess state from saved PGN if present (lets us resume after
    // a server restart or a F5 refresh in the middle of a game).
    const chess = new Chess();
    if (row.pgn && row.pgn.trim()) {
      try { chess.loadPgn(row.pgn, { strict: false }); } catch {
        send(ws, 'error', { message: 'invalid_saved_game' });
        ws.close();
        return;
      }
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
    session = {
      kind: 'pvp',
      game_id: whiteGameId,
      whiteGameId, blackGameId,
      external_id: row.external_id,
      persistedPgn: row.pgn,
      persistedWhiteRevision:whiteRevision, persistedBlackRevision:blackRevision,
      chess,
      white: row.user_color === 'white'
        ? { user_id: user.id, ws: null, display_name: row.white, color: 'white' }
        : { user_id: opponentId, ws: null, display_name: row.white, color: 'white' },
      black: row.user_color === 'black'
        ? { user_id: user.id, ws: null, display_name: row.black, color: 'black' }
        : { user_id: opponentId, ws: null, display_name: row.black, color: 'black' },
      timeControl: tc,
      whiteTimeMs: whiteMs,
      blackTimeMs: blackMs,
      lastMoveAt,
      rated: !!row.rated,
      saved: Boolean(row.result && row.result !== 'unknown'),
      analysisEngine: null,
      analysisQueue: new BoundedAnalysisQueue(),
      drawOffer: null,
      takebackRequest: null,
    };
    pvpSessions.set(whiteGameId, session);
  }

  const myColor: 'white' | 'black' = row.user_color;
  const me: PvpPlayer = myColor === 'white' ? session.white : session.black;
  // One player may have several browser tabs open, but only the newest socket
  // may control this side. Previously the new tab silently replaced me.ws:
  // the old board still accepted clicks, and its WebSocket handler could even
  // mutate the live game although only the new tab received results.
  const previous = me.ws;
  me.ws = ws;
  if (previous && previous !== ws) {
    send(previous, 'session_replaced');
    try { previous.close(4000, 'session_replaced'); } catch { /* already closed */ }
  }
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
  });
  if (opp.ws) send(opp.ws, 'opponent_status', { online: true });

  onPlayMessage(ws,async (raw) => {
    if (!socketAuthorized(ws,true)) return;
    const msg = parsePlayEnvelope(raw.toString());
    if (!msg) return;
    const type = msg.type;

    if (!session) return;
    // A stale tab must not play moves, offer draws or resign on behalf of a
    // player after the newer tab takes ownership, even if close races a send.
    if (me.ws !== ws || pvpSessions.get(session.whiteGameId) !== session) return;

    try {
      if (!session.saved && session.chess.isGameOver()) { await checkPvpGameOver(session); return; }
      if (type === 'move') {
        if (session.saved) { send(ws, 'error', { message: 'game_over' }); return; }
        const uci = typeof msg.uci === 'string' ? msg.uci : '';
        if (!uci || uci.length < 4) return;
        const turn = session.chess.turn();
        if ((turn === 'w' && me !== session.white) || (turn === 'b' && me !== session.black)) {
          send(ws, 'error', { message: 'not your turn' });
          return;
        }

        const priorClock = {whiteTimeMs:session.whiteTimeMs,blackTimeMs:session.blackTimeMs,lastMoveAt:session.lastMoveAt};
        let move;
        try {
          move = session.chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        } catch {
          move = null;
        }
        if (!move) { send(ws, 'error', { message: 'illegal move' }); return; }

        if (session.timeControl) {
          const elapsed = Date.now() - session.lastMoveAt;
          if (turn === 'w') session.whiteTimeMs -= elapsed; else session.blackTimeMs -= elapsed;
          if ((turn === 'w' ? session.whiteTimeMs : session.blackTimeMs) <= 0) {
            session.chess.undo();
            try { await endPvpGame(session, turn === 'w' ? '0-1' : '1-0', 'time'); }
            catch (err) { Object.assign(session,priorClock); throw err; }
            return;
          }
          if (turn === 'w') session.whiteTimeMs += session.timeControl.increment;
          else session.blackTimeMs += session.timeControl.increment;
          session.lastMoveAt = Date.now();
        }
        // Commit both perspectives before telling either client that the move succeeded.
        try { persistPvpClocks(session); }
        catch (err) { session.chess.undo(); Object.assign(session,priorClock); throw err; }
        // A move answers any standing offer: the position it referred to is gone.
        session.drawOffer = null;
        session.takebackRequest = null;

        const payload = {
          fen: session.chess.fen(), san: move.san, uci, by: 'opponent',
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs,
        };
        // To opponent: the move came from "opponent". To self: came from "user".
        if (opp.ws) send(opp.ws, 'move_made', payload);
        send(ws, 'move_made', { ...payload, by: 'user' });

        if (await checkPvpGameOver(session)) return;
      } else if (type === 'preview_move') {
        if (session.saved) return;
        if (session.rated) { send(ws, 'preview_result', { ok: false, message: 'disabled_in_rated_pvp' }); return; }
        const turn = session.chess.turn();
        const isMyTurn = (turn === 'w' && me === session.white) || (turn === 'b' && me === session.black);
        if (!isMyTurn) { send(ws, 'preview_result', { ok: false, message: 'not_your_turn' }); return; }
        const uci = typeof msg.uci === 'string' ? msg.uci : '';
        if (!uci || uci.length < 4) return;
        const fenBefore = session.chess.fen();
        const probe = new Chess(fenBefore);
        let m;
        try {
          m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
        } catch {
          m = null;
        }
        if (!m) { send(ws, 'preview_result', { ok: false, message: 'illegal' }); return; }
        const fenAfter = probe.fen();
        await runOnAnalysisEngine(session, me.user_id, ws, async () => {
          if (me.ws !== ws || !socketAuthorized(ws) || !currentPvpAnalysis(session!)) return;
          if (session!.saved || session!.chess.fen() !== fenBefore) {
            send(ws, 'preview_result', { ok: false, message: 'position_changed' }); return;
          }
          try {
            const a = await ensureAnalysisEngine(session!, () => me.ws === ws && currentPvpAnalysis(session!) && socketAuthorized(ws));
            const result = await quickClassify({
              engine: a, fenBefore, fenAfter,
              moveUci: uci, depth: 10,
            });
            if (me.ws !== ws || !socketAuthorized(ws) || !currentPvpAnalysis(session!)) return;
            if (session!.saved || session!.chess.fen() !== fenBefore) {
              send(ws, 'preview_result', { ok: false, message: 'position_changed' }); return;
            }
            return async () => {
              if(me.ws!==ws||!socketAuthorized(ws)||!currentPvpAnalysis(session!))return;
              if(session!.chess.fen()!==fenBefore){send(ws,'preview_result',{ok:false,message:'position_changed'});return;}
              send(ws,'preview_result',{ok:true,uci,...result});
            };
          } catch (err) {
            send(ws, 'preview_result', { ok: false, message: (err as Error).message });
          }
        }, message => { if (me.ws === ws) send(ws, 'preview_result', { ok: false, message }); });
      } else if (type === 'resign') {
        if (session.saved) return;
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
      } else if (type === 'accept_draw') {
        if (session.saved || session.drawOffer !== opp.color) return;
        await endPvpGame(session, '1/2-1/2', 'agreement');
      } else if (type === 'decline_draw') {
        if (session.drawOffer !== opp.color) return;
        session.drawOffer = null;
        send(ws, 'draw_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'draw_declined', { by: myColor });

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
      } else if (type === 'accept_takeback') {
        if (session.saved || session.takebackRequest !== opp.color) return;
        const priorPgn = session.chess.pgn(), priorTime = session.lastMoveAt;
        applyTakeback(session, opp.color);
        try { persistPvpClocks(session); }
        catch (err) {
          const prior = new Chess();
          prior.loadPgn(priorPgn);
          session.chess=prior; session.lastMoveAt=priorTime;
          throw err;
        }
        session.takebackRequest = null;
        session.drawOffer = null;
        const payload = {
          fen: session.chess.fen(), history: session.chess.history(), turn: session.chess.turn(),
          whiteTimeMs: session.whiteTimeMs, blackTimeMs: session.blackTimeMs, by: opp.color,
        };
        send(ws, 'takeback_applied', payload);
        if (opp.ws) send(opp.ws, 'takeback_applied', payload);

      } else if (type === 'decline_takeback') {
        if (session.takebackRequest !== opp.color) return;
        session.takebackRequest = null;
        send(ws, 'takeback_declined', { by: myColor });
        if (opp.ws) send(opp.ws, 'takeback_declined', { by: myColor });

      // ---- Rematch (only once the game is over) ------------------------------
      } else if (type === 'offer_rematch' || type === 'accept_rematch' || type === 'decline_rematch') {
        if (!session.saved) return;
        const origin = {whiteGameId:session.whiteGameId,blackGameId:session.blackGameId,
          whiteUserId:session.white.user_id,blackUserId:session.black.user_id};
        const action = type==='offer_rematch'?'offer':type==='accept_rematch'?'accept':'decline';
        const receipt=applyPvpRematch(db,origin,user.id,action);
        if (receipt.kind==='accepted') {
          if (receipt.newlyCommitted) {
            if (session.white.ws) send(session.white.ws,'rematch_start',{game_id:receipt.blackGameId});
            if (session.black.ws) send(session.black.ws,'rematch_start',{game_id:receipt.whiteGameId});
          } else if (action!=='decline') {
            send(ws,'rematch_start',{game_id:myColor==='white'?receipt.blackGameId:receipt.whiteGameId});
          }
        } else if (receipt.kind==='offered' || receipt.kind==='declined') {
          const event=receipt.kind==='offered'?'rematch_offered':'rematch_declined';
          send(ws,event,{by:receipt.by});
          if (opp.ws) send(opp.ws,event,{by:receipt.by});
        }

      } else if (type === 'request_hint') {
        if (session.saved) return;
        if (session.rated) { send(ws, 'hint', { best_uci: null, error: 'disabled_in_rated_pvp' }); return; }
        const turn = session.chess.turn();
        const isMyTurn = (turn === 'w' && me === session.white) || (turn === 'b' && me === session.black);
        if (!isMyTurn) { send(ws, 'hint', { best_uci: null, error: 'not_your_turn' }); return; }
        const fen = session.chess.fen();
        await runOnAnalysisEngine(session, me.user_id, ws, async () => {
          if (me.ws !== ws || !socketAuthorized(ws) || !currentPvpAnalysis(session!)) return;
          if (session!.saved || session!.chess.fen() !== fen) {
            send(ws, 'hint', { best_uci: null, error: 'position_changed' }); return;
          }
          try {
            const a = await ensureAnalysisEngine(session!, () => me.ws === ws && currentPvpAnalysis(session!) && socketAuthorized(ws));
            const ev = await a.evaluate(fen, 12);
            if (me.ws !== ws || !socketAuthorized(ws) || !currentPvpAnalysis(session!)) return;
            if (session!.saved || session!.chess.fen() !== fen) {
              send(ws, 'hint', { best_uci: null, error: 'position_changed' }); return;
            }
            return async () => {
              if(me.ws!==ws||!socketAuthorized(ws)||!currentPvpAnalysis(session!))return;
              if(session!.chess.fen()!==fen){send(ws,'hint',{best_uci:null,error:'position_changed'});return;}
              send(ws,'hint',{best_uci:ev.bestMoveUci,eval_cp:ev.cp});
            };
          } catch (err) {
            send(ws, 'hint', { best_uci: null, error: (err as Error).message });
          }
        }, error => { if (me.ws === ws) send(ws, 'hint', { best_uci: null, error }); });
      }
    } catch (err) {
      send(ws, 'error', { message: err instanceof Error ? err.message : String(err) });
    }
  });

  ws.on('close', () => {
    if (!session) return;
    // Closing an obsolete tab does not mean the player went offline.
    if (me.ws !== ws) return;
    me.ws = null;
    if (!opp.ws) void session.analysisEngine?.quit().catch(() => {});
    if (opp.ws) send(opp.ws, 'opponent_status', { online: false });
    // If neither side connected and game not saved, keep session for reconnect (ephemeral)
    // GC: drop after a while if both gone — left simple for v1.
  });
  if (session.saved) {
    const finalResult=row.result==='draw'?'1/2-1/2':(row.result==='win')===(myColor==='white')?'1-0':'0-1';
    // Historical resignation/agreement reason was not stored; do not invent it.
    send(ws,'game_over',{result:finalResult,reason:'',fen:session.chess.fen(),game_id:gameId});
    try {
      const receipt=applyPvpRematch(db,{whiteGameId,blackGameId,whiteUserId:session.white.user_id,blackUserId:session.black.user_id},user.id,'read');
      if (receipt.kind==='offered') send(ws,'rematch_offered',{by:receipt.by});
    } catch { /* existing result remains readable even if a historical rematch is unavailable */ }
  } else if (session.chess.isGameOver()) {
    try { await checkPvpGameOver(session); }
    catch { send(ws,'error',{message:'game_finalization_pending'}); }
  }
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
  const finalChess=new Chess();
  finalChess.loadPgn(session.chess.pgn());
  finalChess.header('Event', 'Local PvP game');
  finalChess.header('White', session.white.display_name);
  finalChess.header('Black', session.black.display_name);
  finalChess.header('Result', result);
  finalChess.header('Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = finalChess.pgn();

  const userResult = (color: 'white'|'black') => result==='1/2-1/2' ? 'draw' :
    (result==='1-0') === (color==='white') ? 'win' : 'loss';
  const receipt = db.transaction(() => {
    const {white,black} = currentPvpRows(session);
    if (!unfinished(white.result) || !unfinished(black.result)) {
      // Another controller/process may have committed this exact result.
      if (white.result !== userResult('white') || black.result !== userResult('black') ||
        white.pgn !== pgn || (white.rated === 1 && (white.user_rating_after === null || black.user_rating_after === null))) {
        throw new Error('game_finalization_conflict');
      }
      return {newlyCommitted:false,whiteId:white.id,blackId:black.id,whiteRevision:white.source_revision,blackRevision:black.source_revision};
    }
    if (white.pgn !== session.persistedPgn || white.source_revision !== session.persistedWhiteRevision ||
      black.source_revision !== session.persistedBlackRevision) throw new Error('stale_pvp_state');
    const endTime = new Date().toISOString();
    const update = db.prepare(`UPDATE games SET pgn=?,result=?,end_time=?,white_time_ms=?,black_time_ms=?,last_move_at=?
      WHERE id=? AND source='pvp' AND (result IS NULL OR result='unknown')`);
    for (const row of [white,black]) {
      const changed = update.run(pgn,userResult(row.user_color),endTime,session.whiteTimeMs,
        session.blackTimeMs,new Date(session.lastMoveAt).toISOString(),row.id);
      if (changed.changes !== 1) throw new Error('game_finalization_conflict');
    }
    applyRatedUpdate(session,result);
    const committed=currentPvpRows(session);
    enqueueFinishedAnalysis(db,[white.id,black.id]);
    return {newlyCommitted:true,whiteId:white.id,blackId:black.id,whiteRevision:committed.white.source_revision,blackRevision:committed.black.source_revision};
  }).immediate();
  session.chess = finalChess;
  session.persistedPgn = pgn;
  session.persistedWhiteRevision=receipt.whiteRevision;
  session.persistedBlackRevision=receipt.blackRevision;
  session.saved = true;
  for (const color of ['white','black'] as const) {
    const player = session[color];
    const id = color==='white' ? receipt.whiteId : receipt.blackId;
    if (player.ws) {
      send(player.ws,'game_over',{result,reason,fen:session.chess.fen(),game_id:id});
      send(player.ws,'game_saved',{game_id:id});
    }
  }
  stopLiveAnalysis(session);
  // Retain the saved in-memory session for the existing rematch protocol.
  // Its normal idle TTL will clean it up.
  if (!receipt.newlyCommitted) return;

  // The durable receipt has committed. Notification is best-effort and
  // never claims a row that was not actually written by this sweep.
  void session.analysisQueue.seal().then(()=>kickFinishedAnalysis()).then(savedIds=>{
    for(const color of ['white','black'] as const){
      const player=session[color];
      const id=color==='white'?receipt.whiteId:receipt.blackId;
      if(player.ws&&savedIds.has(id)&&(color==='white'?session.whiteGameId:session.blackGameId)===id)
        send(player.ws,'analysis_ready',{game_id:id});
    }
  }).catch(()=>console.warn('[finished-analysis] failed'));
}

interface RatingRowDb { rating: number; rd: number; games_played: number; last_played_at: string | null }

/** Glicko-1 update for a finished rated PvP game. Idempotent — safe to call
 *  twice; the second invocation no-ops because `games.user_rating_after` is
 *  already populated. */
function applyRatedUpdate(session: PvpSession, result: '1-0' | '0-1' | '1/2-1/2'): void {
  // Look up both rows + the rating context.
  const rows = db.prepare(`
    SELECT id, user_id, user_color, opponent_user_id, time_class, rated, user_rating_after
    FROM games WHERE source='pvp' AND id IN (?,?)
  `).all(session.whiteGameId,session.blackGameId) as { id: number; user_id: number; user_color: 'white' | 'black'; opponent_user_id: number | null; time_class: string | null; rated: number | null; user_rating_after: number | null }[];

  if (rows.length !== 2) throw new Error('inconsistent_pair');
  // Outer finalization transaction owns the one-time receipt. Never silently
  // repair an ambiguous pre-existing partial rating update.
  if (rows.some((r) => r.user_rating_after != null)) throw new Error('inconsistent_rating_receipt');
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
