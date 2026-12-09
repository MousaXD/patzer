import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Flag, Lightbulb, Swords, Bot, Users as UsersIcon, Check, X, Loader2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Radio, Sparkles, FlipVertical2, ListOrdered, Handshake, Undo2, MoreHorizontal, RefreshCw } from 'lucide-react';
import { motion, AnimatePresence, useDragControls, useReducedMotion } from 'framer-motion';
import { Chess } from 'chess.js';
import ChessBoard from '../components/ChessBoard';
import KeyboardChessMove from '../components/KeyboardChessMove';
import ClassificationBadge from '../components/ClassificationBadge';
import CoachPanel from '../components/CoachPanel';
import CapturedPieces from '../components/CapturedPieces';
import PieceEmotionsOverlay from '../components/PieceEmotionsOverlay';
import Spinner from '../components/Spinner';
import { useAuth } from '../state/auth';
import { useLobby, type Challenge } from '../state/lobby';
import { fmtClock } from '../lib/utils';
import { api } from '../api';
import { ReconnectingSocket, type SocketLike } from '../lib/reconnectingSocket';
import { soundForMove, inferMoveFlagsFromSan, playSound } from '../lib/sounds';
import type { Difficulty, Classification } from '../types';
import { parseFromPosition } from '../lib/fromPosition';
import { buildMovePairs, moveActorFromFen } from '../components/review/moveHistoryModel';

const DIFFICULTIES: Difficulty[] = ['kid','beginner','easy','medium','hard','master','stockfish'];
const TIME_CONTROLS = ['untimed','bullet','blitz','rapid','classical'] as const;

const CHALLENGE_FEEDBACK = {
  error: {
    send: 'Could not send your challenge. Check your connection and try again.',
    accept: 'Could not accept this challenge. Try again.',
    decline: 'Could not decline this challenge. Try again.',
    cancel: 'Could not cancel this challenge. Try again.',
  },
  success: {
    send: 'Challenge sent. Waiting for a reply.',
    accept: 'Challenge accepted. Opening the game…',
    decline: 'Challenge declined.',
    cancel: 'Challenge cancelled.',
  },
} as const;

interface Move { ply: number; san: string; uci: string; classification?: Classification }
interface Position { fen: string; lastFrom?: string; lastTo?: string }

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function parsePvpGameId(value: string | null): number | null {
  if (value === null || !/^[0-9]+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** A move the player has queued up while the opponent is still thinking. */
interface Premove { uci: string; from: string; to: string; san: string }

// Generous, but not unbounded: past this the queue is fantasy rather than a
// plan, and every queued move multiplies the chance the whole thing is
// discarded when the opponent does something unexpected.
const MAX_PREMOVES = 6;

/** Hand the turn back to us without a move, so the next premove can be picked
 *  from the same side. En passant can't survive a pass, so it's cleared. */
function passTurn(fen: string): string {
  const parts = fen.split(' ');
  if (parts.length < 4) return fen;
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  return parts.join(' ');
}

/** The position as it would be with every queued move played, always with
 *  `me` to move so the board offers our own pieces. Premoving means acting on
 *  the opponent's clock, so the first thing it does is pass their turn: we are
 *  deliberately planning as if they had done nothing. Stops early if a queued
 *  move stopped being playable — the caller then simply can't queue more. */
function applyPremoves(baseFen: string, list: Premove[], me: 'white' | 'black'): string {
  let fen = baseFen;
  if ((fen.split(' ')[1] === 'w' ? 'white' : 'black') !== me) {
    const passed = passTurn(fen);
    try { new Chess(passed); fen = passed; } catch { return fen; }
  }
  for (const p of list) {
    try {
      const c = new Chess(fen);
      const m = c.move({ from: p.from, to: p.to, promotion: p.uci.slice(4) || undefined });
      if (!m) return fen;
      fen = passTurn(c.fen());
      // A premove that gives check leaves an illegal "and now it's my turn
      // again" position; chess.js rejects it, which ends the queue here.
      new Chess(fen);
    } catch {
      return fen;
    }
  }
  return fen;
}

/** Is this queued move still playable in the position that actually arrived? */
function isLegalIn(fen: string, p: Premove): boolean {
  try {
    const c = new Chess(fen);
    return !!c.move({ from: p.from, to: p.to, promotion: p.uci.slice(4) || undefined });
  } catch {
    return false;
  }
}

interface ServerMsg {
  type: string;
  fen?: string;
  san?: string;
  uci?: string;
  by?: 'user' | 'engine' | 'opponent' | 'white' | 'black';
  // pvp offers
  draw_offer?: 'white' | 'black' | null;
  takeback_request?: 'white' | 'black' | null;
  whiteTimeMs?: number;
  blackTimeMs?: number;
  result?: '1-0' | '0-1' | '1/2-1/2';
  reason?: string;
  game_id?: number;
  best_uci?: string;
  message?: string;
  ply?: number;
  classification?: Classification;
  cp_loss?: number;
  best_san?: string;
  // pvp_hello fields
  your_color?: 'white' | 'black';
  opponent?: { user_id: number; display_name: string; online: boolean };
  you?: { user_id: number; display_name: string };
  time_control?: string;
  history?: string[];
  /** Bot game from a position: the FEN it started from. */
  start_fen?: string | null;
  turn?: 'w' | 'b';
  // preview_result fields
  ok?: boolean;
  eval_after_cp?: number;
  // opponent_status
  online?: boolean;
}

function isUsableGameSnapshot(msg: ServerMsg): boolean {
  // The server sends a complete replayable position at the start of each
  // session/reconnection. A malformed snapshot must not unlock the board,
  // overwrite its last good FEN, or throw while rebuilding move history.
  if (typeof msg.fen !== 'string' || !Array.isArray(msg.history)
    || !msg.history.every((san: unknown) => typeof san === 'string' && san.length > 0)
    || (msg.start_fen != null && typeof msg.start_fen !== 'string')) return false;
  try {
    new Chess(msg.fen);
    const replay = new Chess(msg.start_fen ?? undefined);
    for (const san of msg.history) replay.move(san, { strict: false });
    // A legal history paired with a different FEN is still not an
    // authoritative snapshot: the move list and board would disagree.
    return replay.fen() === msg.fen;
  } catch { return false; }
}

function isUsableMoveUpdate(msg: ServerMsg): boolean {
  if (typeof msg.fen !== 'string' || typeof msg.san !== 'string' || msg.san.length === 0
    || typeof msg.uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(msg.uci)) return false;
  try { new Chess(msg.fen); return true; } catch { return false; }
}

interface ResumableBot {
  difficulty: Difficulty;
  user_color: 'white' | 'black';
  time_control: string;
  ply: number;
  updated_at: string;
}
interface ResumablePvp {
  game_id: number;
  opponent: string;
  user_color: 'white' | 'black';
  time_control: string;
  ply: number;
  updated_at: string;
}
interface LiveGames { bot: ResumableBot | null; pvp: ResumablePvp[] }

interface GameResult { result: string; reason: string; gameId?: number }

interface BlunderPreview { uci: string; classification: Classification; cp_loss: number; best_uci: string | null; best_san: string | null; eval_after_cp: number }

export default function Play() {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  const identityKey=JSON.stringify([user?.id,user?.created_at,sessionEpoch]);
  // Selecting the whole Zustand store here makes every lobby refresh a new
  // effect dependency. In the friend tab that causes an endless refresh loop:
  // refresh -> store update -> render -> refresh again. Subscribe only to the
  // stable actions needed to fetch on tab entry.
  const refreshLobbyUsers = useLobby((state) => state.refreshUsers);
  const refreshLobbyChallenges = useLobby((state) => state.refreshChallenges);
  const setActivePlaySession = useLobby((state) => state.setActivePlaySession);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const rawPvpGameId = params.get('game');
  const pvpGameId = parsePvpGameId(rawPvpGameId);
  const fromPos = useMemo(() => parseFromPosition(params.get('fen'), params.get('moves'), params.get('color')), [params]);

  const [phase, setPhase] = useState<'setup' | 'playing' | 'over'>('setup');
  // Global invitations must not block the board or steal keyboard focus
  // during a live/connecting game. Keep them queued for the setup screen.
  useEffect(() => {
    setActivePlaySession(phase !== 'setup' || pvpGameId !== null);
    return () => setActivePlaySession(false);
  }, [phase, pvpGameId, setActivePlaySession]);
  const [setupTab, setSetupTab] = useState<'bot' | 'friend'>('bot');

  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [color, setColor] = useState<'white' | 'black' | 'random'>('white');
  // From a position the link suggests your colour; you can still switch it.
  const [fromColor, setFromColor] = useState<'white' | 'black'>('white');
  useEffect(() => { if (fromPos) setFromColor(fromPos.color); }, [fromPos]);
  const [tc, setTc] = useState<typeof TIME_CONTROLS[number]>('untimed');

  const [fen, setFen] = useState(START_FEN);
  const [moves, setMoves] = useState<Move[]>([]);
  // Per-ply positions, used both for the last-move highlight and the rewind UI.
  const [positions, setPositions] = useState<Position[]>([{ fen: START_FEN }]);
  // null = at the live position; otherwise an index into `positions` (read-only browse mode).
  const [browseIndex, setBrowseIndex] = useState<number | null>(null);
  const [userColor, setUserColor] = useState<'white' | 'black'>('white');
  // Board flip + the phone-only moves sheet (see the sticky bottom bar).
  const [flipped, setFlipped] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const sheetDragControls = useDragControls();
  const movesTouchStartY = useRef<number | null>(null);
  // PvP negotiation state: who has a standing offer, from my point of view.
  type Offer = 'me' | 'them' | null;
  const [drawOffer, setDrawOffer] = useState<Offer>(null);
  const [takeback, setTakeback] = useState<Offer>(null);
  const [rematch, setRematch] = useState<Offer>(null);
  const [rematchDeclined, setRematchDeclined] = useState(false);
  const userColorRef = useRef<'white' | 'black'>('white');
  useEffect(() => { userColorRef.current = userColor; }, [userColor]);
  const orientation: 'white' | 'black' = flipped ? (userColor === 'white' ? 'black' : 'white') : userColor;
  const [whiteMs, setWhiteMs] = useState(0);
  const [blackMs, setBlackMs] = useState(0);
  const [result, setResult] = useState<GameResult | null>(null);
  const [coachConfigured, setCoachConfigured] = useState(false);
  const [hint, setHint] = useState<{ from: string; to: string } | null>(null);
  const [hintLoading, setHintLoading] = useState(false);
  const [opponent, setOpponent] = useState<{ display_name: string; online: boolean } | null>(null);
  const [blunder, setBlunder] = useState<BlunderPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [gameOverDismissed, setGameOverDismissed] = useState(false);
  const [resignConfirm, setResignConfirm] = useState(false);
  const resignTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [classifiedEvent, setLastClassifiedMove] = useState<{ ply: number; uci: string; classification: Classification; cp_loss: number; best_san: string | null } | null>(null);
  const [boardArrows, setBoardArrows] = useState<{ orig: string; dest: string; brush: string }[]>([]);
  // Queued premoves, in the order they'll be played. chessground has its own
  // premove but it holds exactly one, so the queue is ours: the board shows the
  // position as if every queued move had been played, with an arrow per move,
  // and each one is validated against reality the moment the opponent moves.
  const [premoves, setPremoves] = useState<Premove[]>([]);
  // handleMessage is installed on the socket once, so it closes over the first
  // render's state. Anything it touches has to come from a ref.
  const premovesRef = useRef<Premove[]>([]);
  premovesRef.current = premoves;
  const [boardKey, setBoardKey] = useState(0);
  const forceBoardSync = () => setBoardKey((k) => k + 1);
  // The move we just played, shown on the board before the server confirms
  // it. Without it the board's position stayed the pre-move one for a round
  // trip, and the next drag (a premove, in bullet) was offered from a
  // position where it was still our turn.
  const [pending, setPending] = useState<{ fen: string; from: string; to: string } | null>(null);
  // uci of our move whose sound already played on the drop; its echo stays quiet.
  const soundedRef = useRef<string | null>(null);

  const tickRef = useRef<number | null>(null);

  // Connection state. `connected` drives the UI; `connectedRef` is read from
  // the clock tick, which outlives the render it was created in.
  const [connected, setConnected] = useState(true);
  const connectedRef = useRef(true);
  // An open WebSocket is not yet a playable chess game. In particular, after
  // connecting or waking up we must receive the authoritative game snapshot
  // before offering any moves, clocks or actions. A dropped connection may
  // have reached the server just before it closed, so local pending state is
  // invalid until the next snapshot arrives.
  const [gameReady, setGameReady] = useState(false);
  const [hasSyncedGame, setHasSyncedGame] = useState(false);
  const [sessionReplaced, setSessionReplaced] = useState(false);
  const [pvpUnavailable, setPvpUnavailable] = useState(false);
  const [live, setLive] = useState<LiveGames | null>(null);
  const [liveStatus, setLiveStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [liveReload, setLiveReload] = useState(0);
  const [savedBotConfirm, setSavedBotConfirm] = useState<'replace' | 'discard' | null>(null);
  const [savedBotDeletePending, setSavedBotDeletePending] = useState(false);
  const [savedBotDeleteFailed, setSavedBotDeleteFailed] = useState(false);
  const savedBotTriggerRef = useRef<HTMLButtonElement | null>(null);
  const savedBotRequestEpoch = useRef(0);
  const resultRef = useRef<GameResult | null>(null);
  const socketRef = useRef<ReconnectingSocket | null>(null);
  // A search-param change does not unmount Play. Track the game the socket
  // actually belongs to, not just the ?game= URL currently shown.
  const connectedPvpGameRef = useRef<number | null>(null);
  const accountRef = useRef(identityKey);
  function socket(): ReconnectingSocket {
    if (!socketRef.current) {
      socketRef.current = new ReconnectingSocket({
        open: (url) => new WebSocket(url) as unknown as SocketLike,
        // Via refs, so a message arriving after a reconnect never lands in the
        // closure from the render that happened to open the socket.
        onMessage: (ev) => handleMessageRef.current(ev),
        onStatusChange: (up) => {
          setConnected(up);
          connectedRef.current = up;
          if (!up) {
            setGameReady(false);
            setResignConfirm(false);
            // The server may have accepted the optimistic move, or not. The
            // next game_started/pvp_hello resolves this uncertainty.
            setPending(null);
            setPreviewing(false);
            setBlunder(null);
            setHintLoading(false);
            setHint(null);
            setPremoves([]);
            premovesRef.current = [];
            soundedRef.current = null;
            setBoardKey((k) => k + 1);
          }
        },
      });
    }
    return socketRef.current;
  }

  // The route stays mounted when a shared browser changes from one signed-in
  // player to another. An active bot/PvP socket, board and resume card belong
  // to the old player and must never survive that identity change.
  useEffect(() => {
    if (accountRef.current === identityKey) return;
    accountRef.current = identityKey;
    setPvpUnavailable(false);
    socketRef.current?.disconnect();
    connectedPvpGameRef.current = null;
    connectedRef.current = false;
    setConnected(false);
    resetGameState();
    setLive(null);
    setSavedBotConfirm(null);
    setSavedBotDeletePending(false);
    setSavedBotDeleteFailed(false);
    setPhase('setup');
    // Do not automatically reconnect player B to player A's ?game= link.
    if (pvpGameId) nav('/play', { replace: true });
    // The effect intentionally follows account identity, not route changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityKey]);

  useEffect(() => {
    let active = true;
    setCoachConfigured(false);
    api.get<{ configured: boolean }>('/api/coach/status')
      .then((s) => { if (active) setCoachConfigured(s.configured); })
      .catch(() => { if (active) setCoachConfigured(false); });
    return () => { active = false; };
  }, [identityKey]);

  // Once a bot game is over and saved there is nothing left to hold a socket
  // open for — and the server has already deleted the snapshot, so a
  // reconnect would only find nothing. Not before it's saved, though: closing
  // on the result alone dropped the `game_saved` that used to follow
  // `game_over`, and the card spun on "Saving game…" forever. A PvP socket
  // stays up: rematch is negotiated over it.
  useEffect(() => {
    resultRef.current = result;
    if (result?.gameId && !pvpGameId) socketRef.current?.disconnect();
  }, [result, pvpGameId]);

  // What can I walk back into? Asked on the setup screen, and again whenever we
  // land back on it, so finishing a game doesn't leave a stale "resume" card.
  useEffect(() => {
    if (phase !== 'setup' || pvpGameId) return;
    let alive = true;
    setLive(null);
    setLiveStatus('loading');
    api.get<LiveGames>('/api/games/live')
      .then((l) => { if (alive) { setLive(l); setLiveStatus('ready'); } })
      .catch(() => { if (alive) { setLive(null); setLiveStatus('error'); } });
    return () => { alive = false; };
  }, [phase, pvpGameId, identityKey, liveReload]);

  // Both starting over and discarding a saved bot game are destructive. A
  // request already in flight belongs to the account that initiated it, and
  // must not remove the next account's resume card when it eventually lands.
  useEffect(() => {
    savedBotRequestEpoch.current += 1;
    setSavedBotConfirm(null);
    setSavedBotDeletePending(false);
    setSavedBotDeleteFailed(false);
  }, [identityKey]);
  useEffect(() => {
    if (savedBotConfirm !== null) return;
    const trigger = savedBotTriggerRef.current;
    savedBotTriggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, [savedBotConfirm]);

  // A phone doesn't tell the page it went to sleep — it just stops running it,
  // and the socket is dead by the time you look again. These three events are
  // what actually fire on the way back, so each one gets an immediate retry
  // rather than waiting out the backoff.
  useEffect(() => {
    function wake() {
      if (document.visibilityState !== 'visible') return;
      socketRef.current?.wake();
    }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the page must not leave a reconnect loop running behind it.
  // Clear the tracked game ID too: React Strict Mode replays effect cleanup
  // and setup on mount, and must re-open the direct ?game= link afterwards.
  useEffect(() => () => {
    socketRef.current?.disconnect();
    connectedPvpGameRef.current = null;
  }, []);

  // PvP: keep the mounted board and WebSocket in sync with the actual route.
  // Checking `phase === 'setup'` silently left the old bot/PvP board active
  // after Join game changed the URL. Browser Back also needs to close an old
  // PvP socket instead of displaying it under a URL without ?game=.
  useEffect(() => {
    if (pvpGameId) {
      if (connectedPvpGameRef.current !== pvpGameId) connectPvp(pvpGameId);
    } else if (connectedPvpGameRef.current !== null) {
      connectedPvpGameRef.current = null;
      socketRef.current?.disconnect();
      connectedRef.current = false;
      setConnected(false);
      resetGameState();
      setPhase('setup');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pvpGameId]);

  // A malformed ?game= route must not become a fake bot session or repeatedly
  // attempt an impossible PvP connection. The server expects an integer row
  // ID, but Number('Infinity'), a fraction, or unsafe integers previously
  // bypassed client checks and could strand the player in a reconnect loop.
  useEffect(() => {
    if (rawPvpGameId === null || pvpGameId !== null) return;
    socketRef.current?.disconnect();
    connectedPvpGameRef.current = null;
    connectedRef.current = false;
    setConnected(false);
    resetGameState();
    setPhase('setup');
    setPvpUnavailable(true);
    nav('/play', { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawPvpGameId, pvpGameId, nav]);

  // Refresh users + challenges when entering friend tab
  useEffect(() => {
    if (setupTab === 'friend') {
      void refreshLobbyUsers();
      void refreshLobbyChallenges();
    }
  }, [setupTab, refreshLobbyUsers, refreshLobbyChallenges]);

  // Local clock tick during play.
  //
  // Counts real elapsed time instead of assuming the interval fired on
  // schedule. A backgrounded tab throttles timers to once a second or stops
  // them altogether, so "subtract 100ms per tick" drifted badly on exactly the
  // phone case this release is about. The clock also freezes while the socket
  // is down: we have no idea what it's really doing until the server says so,
  // and a display that keeps counting a game you aren't connected to is a lie.
  useEffect(() => {
    if (phase !== 'playing' || tc === 'untimed' || !gameReady) return;
    const turn = fen.split(' ')[1] === 'w' ? 'white' : 'black';
    let last = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      const dt = now - last;
      last = now;
      if (!connectedRef.current) return;
      if (turn === 'white') setWhiteMs((m) => Math.max(0, m - dt));
      else setBlackMs((m) => Math.max(0, m - dt));
    }, 100);
    tickRef.current = id;
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, [phase, fen, tc, gameReady]);

  // Show suggested-move arrow when hint arrives
  useEffect(() => {
    setBoardArrows(hint ? [{ orig: hint.from, dest: hint.to, brush: 'green' }] : []);
  }, [hint]);

  // ---- CONNECTION ----
  //
  // The socket dies whenever a phone sleeps, the browser backgrounds the tab,
  // or the network blinks. Until v7.14.0 `onclose` was literally
  // `/* ignore */`: the game went on looking alive, the clock kept counting
  // down, and nothing you did reached the server ever again. Now the socket
  // reconnects, and the server keeps the game so there is something to
  // reconnect *to*.
  const wsUrl = (gameId: number | null) => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return gameId === null
      ? `${proto}://${location.host}/ws/play`
      : `${proto}://${location.host}/ws/play?game=${gameId}`;
  };

  function startBot() {
    setPvpUnavailable(false);
    connectedPvpGameRef.current = null;
    const finalColor = fromPos ? fromColor : color === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : color;
    setUserColor(finalColor);
    userColorRef.current = finalColor;
    resetGameState();
    setConnected(false);
    connectedRef.current = false;
    setPhase('playing');
    if (fromPos) {
      socket().connect(
        wsUrl(null),
        { type: 'new_game', difficulty, time_control: tc, fen: fromPos.fen, moves: fromPos.moves, color: fromColor },
        { type: 'resume' },
      );
      return;
    }
    // Opening means "new game"; every reconnection after it means "resume" —
    // otherwise coming back from a locked phone would wipe the game and deal a
    // fresh one, which is the bug with extra steps.
    socket().connect(
      wsUrl(null),
      { type: 'new_game', difficulty, color: finalColor, time_control: tc },
      { type: 'resume' },
    );
  }

  /** Walk back into the bot game the server kept for us. */
  function resumeBot(from: ResumableBot) {
    setPvpUnavailable(false);
    connectedPvpGameRef.current = null;
    setUserColor(from.user_color);
    userColorRef.current = from.user_color;
    resetGameState();
    setConnected(false);
    connectedRef.current = false;
    setPhase('playing');
    socket().connect(wsUrl(null), { type: 'resume' });
  }

  function connectPvp(gameId: number) {
    setPvpUnavailable(false);
    // Switching from another game must close its socket. ReconnectingSocket
    // protects stale messages, but connect() alone does not close the old
    // underlying WebSocket (which can keep a second session alive).
    socketRef.current?.disconnect();
    connectedPvpGameRef.current = gameId;
    resetGameState();
    setConnected(false);
    connectedRef.current = false;
    setPhase('playing');
    // PvP needs no opening message: the server hands the socket its whole
    // state in `pvp_hello`, on the first connection and on every one after.
    socket().connect(wsUrl(gameId), null);
  }

  function confirmSavedBotAction(action: 'replace' | 'discard', trigger: HTMLButtonElement) {
    if (liveStatus !== 'ready' || !live?.bot) return;
    savedBotTriggerRef.current = trigger;
    setSavedBotDeleteFailed(false);
    setSavedBotConfirm(action);
  }

  function cancelSavedBotAction() {
    if (!savedBotDeletePending) {
      setSavedBotDeleteFailed(false);
      setSavedBotConfirm(null);
    }
  }

  function chooseStartBot(trigger: HTMLButtonElement) {
    if (liveStatus !== 'ready') return;
    if (live?.bot) confirmSavedBotAction('replace', trigger);
    else startBot();
  }

  async function discardBotGame() {
    if (savedBotDeletePending || savedBotConfirm !== 'discard') return;
    const epoch = savedBotRequestEpoch.current;
    setSavedBotDeletePending(true);
    setSavedBotDeleteFailed(false);
    try {
      await api.del('/api/games/live/bot');
      if (epoch !== savedBotRequestEpoch.current) return;
      setLive((l) => l ? { ...l, bot: null } : l);
      setSavedBotConfirm(null);
    } catch {
      if (epoch === savedBotRequestEpoch.current) setSavedBotDeleteFailed(true);
    } finally {
      if (epoch === savedBotRequestEpoch.current) setSavedBotDeletePending(false);
    }
  }

  function clearPremoves() {
    premovesRef.current = [];
    setPremoves([]);
  }

  function resetGameState() {
    resultRef.current = null;
    setGameReady(false);
    setHasSyncedGame(false);
    setSessionReplaced(false);
    setFen(START_FEN);
    // New games have no clock snapshot until the server greets us. Never
    // display a previous game's remaining time during this transition.
    setWhiteMs(0); setBlackMs(0);
    setMoves([]); setResult(null); setHint(null); setLastClassifiedMove(null);
    setOpponent(null); setBoardArrows([]);
    setPositions([{ fen: START_FEN }]);
    setBrowseIndex(null);
    setGameOverDismissed(false);
    setResignConfirm(false);
    setDrawOffer(null); setTakeback(null); setRematch(null); setRematchDeclined(false);
    setMoreOpen(false); setSheetOpen(false);
    setPending(null);
    clearPremoves();
  }

  /** Rebuild the per-ply position list + move list from a SAN history. Used
   *  on (re)connect and after an accepted takeback. */
  function loadHistory(history: string[] | undefined, startFen: string, from?: string | null) {
    if (history && history.length > 0) {
      // A game from a position replays from where it started.
      const replay = new Chess(from ?? undefined);
      const positionsFromHistory: Position[] = [{ fen: replay.fen() }];
      const movesFromHistory: Move[] = [];
      for (let i = 0; i < history.length; i++) {
        const san = history[i]!;
        const m = replay.move(san, { strict: false });
        if (!m) break;
        positionsFromHistory.push({ fen: replay.fen(), lastFrom: m.from, lastTo: m.to });
        movesFromHistory.push({ ply: i + 1, san: m.san, uci: m.from + m.to + (m.promotion ?? '') });
      }
      setPositions(positionsFromHistory);
      setMoves(movesFromHistory);
    } else {
      setPositions([{ fen: startFen }]);
      setMoves([]);
    }
    setBrowseIndex(null);
  }

  const mine = (by: string | undefined): Offer => (by ? (by === userColorRef.current ? 'me' : 'them') : null);

  function handleMessage(ev: MessageEvent) {
    let msg: ServerMsg;
    try {
      // JSON-valid null/arrays/primitives are not chess messages. Ignore
      // malformed envelopes without interrupting the current board or the
      // next authoritative game snapshot from this connection.
      const parsed: unknown = JSON.parse(ev.data);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      msg = parsed as ServerMsg;
    } catch { return; }
    switch (msg.type) {
      case 'game_started':
      case 'pvp_hello': {
        if (!isUsableGameSnapshot(msg)) return;
        // A reconnect that lands on a game we already saw finish must not put
        // the result away and hand the board back — the server replays the
        // position either way, and a checkmate is still a checkmate.
        const alreadyOver = !!resultRef.current;
        setPhase(alreadyOver ? 'over' : 'playing');
        const startFen = msg.fen ?? START_FEN;
        setPending(null);
        if (msg.fen) setFen(msg.fen);
        if (msg.your_color) setUserColor(msg.your_color);
        if (msg.opponent) setOpponent({ display_name: msg.opponent.display_name, online: msg.opponent.online });
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        if (msg.time_control) setTc(msg.time_control as typeof TIME_CONTROLS[number]);
        setGameReady(true);
        setHasSyncedGame(true);
        setSessionReplaced(false);
        if (msg.your_color) userColorRef.current = msg.your_color;
        // Rebuild the position list from the SAN history (PvP reconnect can land mid-game).
        loadHistory(msg.history, startFen, msg.start_fen);
        setLastClassifiedMove(null);
        setDrawOffer(mine(msg.draw_offer ?? undefined));
        setTakeback(mine(msg.takeback_request ?? undefined));
        if (!alreadyOver) playSound('game_start');
        break;
      }
      // ---- PvP negotiation ----
      case 'draw_offered':
        setDrawOffer(mine(msg.by));
        if (msg.by !== userColorRef.current) playSound('game_start');
        break;
      case 'draw_declined':
        setDrawOffer(null);
        break;
      case 'takeback_requested':
        setTakeback(mine(msg.by));
        if (msg.by !== userColorRef.current) playSound('game_start');
        break;
      case 'takeback_declined':
        setTakeback(null);
        break;
      case 'takeback_applied': {
        if (!isUsableGameSnapshot(msg)) return;
        setTakeback(null); setDrawOffer(null); clearPremoves(); setPending(null);
        if (msg.fen) setFen(msg.fen);
        loadHistory(msg.history, msg.fen ?? START_FEN);
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        setHint(null); setLastClassifiedMove(null); setBlunder(null); setPreviewing(false);
        forceBoardSync();
        break;
      }
      case 'rematch_offered':
        setRematch(mine(msg.by));
        setRematchDeclined(false);
        if (msg.by !== userColorRef.current) { setGameOverDismissed(false); playSound('game_start'); }
        break;
      case 'rematch_declined':
        setRematch(null);
        setRematchDeclined(true);
        break;
      case 'rematch_start':
        if (msg.game_id) {
          socketRef.current?.disconnect();
          setPhase('setup');
          resetGameState();
          nav(`/play?game=${msg.game_id}`);
        }
        break;
      case 'opponent_status':
        setOpponent((o) => o ? { ...o, online: !!msg.online } : o);
        break;
      case 'move_made': {
        if (!isUsableMoveUpdate(msg)) return;
        setPending(null);
        if (msg.fen) setFen(msg.fen);
        if (msg.san && msg.uci) {
          // Our own move already made its sound when it was dropped.
          if (soundedRef.current === msg.uci) soundedRef.current = null;
          else soundForMove(inferMoveFlagsFromSan(msg.san));
          setMoves((m) => [...m, { ply: m.length + 1, san: msg.san!, uci: msg.uci! }]);
        }
        if (msg.fen && msg.uci) {
          const from = msg.uci.slice(0, 2);
          const to = msg.uci.slice(2, 4);
          setPositions((p) => [...p, { fen: msg.fen!, lastFrom: from, lastTo: to }]);
        }
        if (msg.whiteTimeMs !== undefined) setWhiteMs(msg.whiteTimeMs);
        if (msg.blackTimeMs !== undefined) setBlackMs(msg.blackTimeMs);
        setHint(null);
        setDrawOffer(null); setTakeback(null);
        // A move landed — if it's now our turn and we have moves queued, play
        // the next one. It has to be re-checked against the real position:
        // the opponent may have captured the piece, blocked the square, or
        // given check. If it no longer works, the whole queue is dropped —
        // silently keeping some of it is how you lose a game you thought you
        // had planned.
        if (msg.fen && premovesRef.current.length > 0) {
          const nowTurn = msg.fen.split(' ')[1] === 'w' ? 'white' : 'black';
          if (nowTurn === userColorRef.current) {
            const [next, ...rest] = premovesRef.current;
            if (next && isLegalIn(msg.fen, next)) {
              premovesRef.current = rest;
              setPremoves(rest);
              playLocally(msg.fen, next.uci, true);
              commitMove(next.uci);
            } else {
              clearPremoves();
              forceBoardSync();
            }
          }
        }
        break;
      }
      case 'move_classified': {
        if (Number.isSafeInteger(msg.ply) && msg.ply! > 0 && msg.uci && msg.classification) {
          setMoves((m) => m.map((x) => x.ply === msg.ply && x.uci === msg.uci ? { ...x, classification: msg.classification } : x));
          // The response may arrive after the user played again. Preserve
          // its own move ID, then resolve its actor and board from replay.
          if (msg.by === 'user' && typeof msg.cp_loss === 'number' && Number.isFinite(msg.cp_loss)) {
            const classified = { ply: msg.ply!, uci: msg.uci, classification: msg.classification,
              cp_loss: msg.cp_loss, best_san: msg.best_san ?? null };
            setLastClassifiedMove(previous => previous && previous.ply > classified.ply ? previous : classified);
          }
        }
        break;
      }
      case 'preview_result': {
        setPreviewing(false);
        if (!msg.ok) { setBlunder(null); setPending(null); forceBoardSync(); break; }
        const cls = msg.classification!;
        // If kid mode AND it's a mistake/blunder/miss, prompt
        if ((cls === 'mistake' || cls === 'blunder' || cls === 'miss') && user?.profile.blunder_warning) {
          setBlunder({
            uci: msg.uci!,
            classification: cls,
            cp_loss: msg.cp_loss ?? 0,
            best_uci: msg.best_uci ?? null,
            best_san: msg.best_san ?? null,
            eval_after_cp: msg.eval_after_cp ?? 0,
          });
        } else {
          // No warning needed — commit the move
          commitMove(msg.uci!);
        }
        break;
      }
      case 'game_over':
        clearPremoves();
        setResignConfirm(false);
        setPending(null);
        setPhase('over');
        playSound('game_end');
        if (msg.result) setResult({ result: msg.result, reason: msg.reason ?? '', gameId: msg.game_id });
        break;
      case 'game_saved':
        if (msg.game_id) setResult((r) => r ? { ...r, gameId: msg.game_id } : { result: '?', reason: '?', gameId: msg.game_id });
        break;
      case 'hint':
        setHintLoading(false);
        if (msg.best_uci) setHint({ from: msg.best_uci.slice(0, 2), to: msg.best_uci.slice(2, 4) });
        break;
      case 'analysis_ready':
        // PvP analysis is ready — could refresh UI; for now just no-op
        break;
      case 'session_replaced':
        // Another tab took this player's active PvP socket. Do not keep
        // reconnecting in the background and wresting control back from it.
        // The player can explicitly choose to take control on this tab.
        socketRef.current?.disconnect();
        setConnected(false);
        connectedRef.current = false;
        setGameReady(false);
        setSessionReplaced(true);
        setPending(null);
        setPreviewing(false);
        setBlunder(null);
        setHintLoading(false);
        setHint(null);
        setResignConfirm(false);
        setMoreOpen(false);
        clearPremoves();
        forceBoardSync();
        break;
      case 'resume_failed':
        // The stored game is gone or unplayable. Say so and go back to setup
        // rather than leaving someone staring at an empty board.
        socketRef.current?.disconnect();
        setPhase('setup');
        resetGameState();
        setLive((l) => l ? { ...l, bot: null } : l);
        break;
      case 'error':
        if ((msg.message === 'game_not_found' || msg.message === 'invalid game id') && pvpGameId) {
          // The server has definitively rejected this user's game ID and
          // closes the socket. Retrying that same URL can never recover it.
          // Return to a usable setup page instead of a permanent reconnect
          // spinner (and never reveal whether someone else owns the ID).
          socketRef.current?.disconnect();
          connectedPvpGameRef.current = null;
          connectedRef.current = false;
          setConnected(false);
          resetGameState();
          setPhase('setup');
          setPvpUnavailable(true);
          nav('/play', { replace: true });
          break;
        }
        // Server rejected something (illegal move etc) — re-sync the board and
        // drop the queue: whatever we thought the position was, it isn't.
        clearPremoves();
        setPending(null); soundedRef.current = null;
        forceBoardSync();
        setPreviewing(false);
        break;
    }
  }

  // The socket is opened once but the handler is rebuilt every render; route
  // messages through a ref so a reconnect never lands in a stale closure.
  const handleMessageRef = useRef(handleMessage);
  useEffect(() => { handleMessageRef.current = handleMessage; });

  /** Board move handler. Plays immediately when it's our turn and nothing is
   *  queued; otherwise adds to the premove queue. */
  function onBoardMove(uci: string) {
    if (!gameReady || !connected || !socketRef.current?.connected) {
      forceBoardSync();
      return;
    }
    const myTurnNow = boardTurn === userColor && premoves.length === 0;
    if (myTurnNow) { attemptMove(uci); return; }
    if (phase !== 'playing' || isBrowsing || blunder || previewing) return;
    const from = uci.slice(0, 2), to = uci.slice(2, 4);
    const promotion = uci.slice(4) || undefined;
    let san = '';
    try {
      const c = new Chess(shadowFen);
      const m = c.move({ from, to, promotion });
      if (!m) return;
      san = m.san;
    } catch { return; }
    const next = [...premoves, { uci, from, to, san }];
    premovesRef.current = next;
    setPremoves(next);
  }

  function attemptMove(uci: string) {
    if (!gameReady || !socketRef.current?.connected) {
      setPending(null);
      forceBoardSync();
      return;
    }
    const enableWarning = !!user?.profile.blunder_warning;
    if (enableWarning) {
      // Shown, but not sounded: the warning may still take it back.
      playLocally(fen, uci, false);
      setPreviewing(true);
      if (!socket().send({ type: 'preview_move', uci })) {
        setPreviewing(false);
        setPending(null);
        forceBoardSync();
      }
    } else {
      playLocally(fen, uci, true);
      commitMove(uci);
    }
  }

  /** Put our move on the board (and play its sound) now, not when the server
   *  echoes it back — `move_made` then only confirms it. */
  function playLocally(baseFen: string, uci: string, sound: boolean) {
    try {
      const c = new Chess(baseFen);
      const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4) || undefined });
      if (!m) return;
      setPending({ fen: c.fen(), from: m.from, to: m.to });
      if (sound) { soundForMove(inferMoveFlagsFromSan(m.san)); soundedRef.current = uci; }
    } catch { /* illegal here — the server will say so and the board re-syncs */ }
  }

  function commitMove(uci: string) {
    setBlunder(null);
    if (!gameReady || !socket().send({ type: 'move', uci })) {
      setPending(null);
      soundedRef.current = null;
      forceBoardSync();
    }
  }

  function tryAnotherMove() {
    setBlunder(null);
    setPending(null);
    forceBoardSync(); // roll back the chessground visual to the authoritative FEN
  }

  function askResign(event: React.MouseEvent<HTMLButtonElement>) {
    if (!gameReady || !socketRef.current?.connected) return;
    resignTriggerRef.current = event.currentTarget;
    setResignConfirm(true);
  }

  function resign() {
    setResignConfirm(false);
    // Confirmation can outlive a dropped socket. Don't claim a resignation
    // the server never received; the reconnect banner remains authoritative.
    if (gameReady && socketRef.current?.connected) socket().send({ type: 'resign' });
  }

  useEffect(() => {
    if (resignConfirm) return;
    const trigger = resignTriggerRef.current;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    resignTriggerRef.current = null;
  }, [resignConfirm]);
  const sendType = (type: string) => gameReady && socket().send({ type });
  const offerDraw = () => sendType('offer_draw');
  const acceptDraw = () => sendType('accept_draw');
  const declineDraw = () => sendType('decline_draw');
  const requestTakeback = () => sendType('request_takeback');
  const acceptTakeback = () => sendType('accept_takeback');
  const declineTakeback = () => sendType('decline_takeback');
  const offerRematch = () => sendType('offer_rematch');
  const acceptRematch = () => sendType('accept_rematch');
  const declineRematch = () => sendType('decline_rematch');
  function requestHint() {
    if (!gameReady || !socketRef.current?.connected) return;
    setHintLoading(true);
    if (!socket().send({ type: 'request_hint' })) setHintLoading(false);
  }

  function startSheetDrag(event: React.PointerEvent<HTMLElement>) {
    if (!reduceMotion) sheetDragControls.start(event);
  }

  function handleMovesPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (reduceMotion || event.pointerType === 'mouse') return;
    movesTouchStartY.current = event.clientY;
  }

  function handleMovesPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const startY = movesTouchStartY.current;
    movesTouchStartY.current = null;
    if (reduceMotion || startY === null) return;
    if (startY - event.clientY > 48) setSheetOpen(true);
  }

  const turn = fen.split(' ')[1] === 'w' ? 'white' : 'black';
  // Browse / live state
  const liveIndex = positions.length - 1;
  const isBrowsing = browseIndex !== null && browseIndex !== liveIndex;
  const displayedPos = positions[browseIndex ?? liveIndex] ?? positions[0]!;
  // The board shows the queue already played, which is the "trace" — you see
  // where your pieces will be, not just arrows.
  // The board runs on our move already played; the clocks and the rest of the
  // page wait for the server's `fen`.
  const boardFen = pending?.fen ?? fen;
  const boardTurn = boardFen.split(' ')[1] === 'w' ? 'white' : 'black';
  const shadowFen = applyPremoves(boardFen, premoves, userColor);
  const displayedFen = isBrowsing ? displayedPos.fen : shadowFen;
  const displayedLastMove: [string, string] | undefined = pending && !isBrowsing
    ? [pending.from, pending.to]
    : displayedPos.lastFrom && displayedPos.lastTo
      ? [displayedPos.lastFrom, displayedPos.lastTo]
      : undefined;
  // Premoving means the board stays live on the opponent's clock. The shadow
  // position always has us to move, so chessground offers our own pieces.
  const premoveArrows = premoves.map((p) => ({ orig: p.from, dest: p.to, brush: 'yellow' }));
  const shadowTurn = shadowFen.split(' ')[1] === 'w' ? 'white' : 'black';
  // Only offer more premoves while the shadow still has us to move — a queued
  // move that gives check leaves a position chess.js won't continue from, and
  // guessing past that point is fiction.
  const canQueueMore = shadowTurn === userColor && premoves.length < MAX_PREMOVES;
  const canInteract = gameReady && connected && !!socketRef.current?.connected;
  const movable = phase === 'playing' && canInteract && !blunder && !previewing && !isBrowsing
    && (boardTurn === userColor ? true : canQueueMore);
  const goToLive = () => setBrowseIndex(null);
  const stepBack = () => setBrowseIndex((b) => Math.max(0, (b ?? liveIndex) - 1));
  const stepForward = () => setBrowseIndex((b) => {
    const next = (b ?? liveIndex) + 1;
    if (next >= liveIndex) return null;
    return next;
  });

  // Keyboard nav for the browse rewind (skip when typing in inputs)
  useEffect(() => {
    if (phase !== 'playing') return;
    function onKey(e: KeyboardEvent) {
      if (resignConfirm) return;
      // Rewind shortcuts only apply when the player isn't using another
      // control. In particular, arrow keys belong to a focused button/menu,
      // contenteditable field or a screen-reader-operated slider, not Play.
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('input, textarea, select, button, a, [contenteditable="true"], [role="slider"], [role="textbox"], [role="combobox"], [role="menu"]')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepBack(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepForward(); }
      else if (e.key === 'Home') { e.preventDefault(); setBrowseIndex(0); }
      else if (e.key === 'End') { e.preventDefault(); goToLive(); }
      else if (e.key === 'Escape' && premovesRef.current.length > 0) {
        e.preventDefault(); clearPremoves(); forceBoardSync();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, liveIndex, resignConfirm]);

  // ---- SETUP screen ----
  if (phase === 'setup' && !pvpGameId) {
    return (
      <div className="mx-auto w-full min-w-0 max-w-3xl space-y-4">
        <header>
          <h1 className="page-h1">{t('play.newGame')}</h1>
          <p className="page-sub">{t('play.subtitle')}</p>
        </header>
        {pvpUnavailable && (
          <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-chesscom-800 dark:text-chesscom-100">
            {t('play.gameUnavailable', { defaultValue: 'This game is no longer available. Start another game or choose a saved one.' })}
          </p>
        )}
        {liveStatus === 'loading' && (
          <p role="status" className="flex items-center gap-2 text-sm text-chesscom-500">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            {t('play.resume.loading', { defaultValue: 'Checking saved games…' })}
          </p>
        )}
        {liveStatus === 'error' && (
          <div role="alert" className="space-y-2 rounded-xl border border-move-mistake/40 bg-move-mistake/5 p-4 text-sm">
            <p className="text-chesscom-800 dark:text-chesscom-100">
              {t('play.resume.loadError', { defaultValue: 'Could not check your saved games. Starting a new bot game could erase your unfinished game.' })}
            </p>
            <button type="button" className="btn-secondary min-h-11 text-sm" onClick={() => { setLiveStatus('loading'); setLiveReload((n) => n + 1); }}>
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              {t('play.resume.retryLoad', { defaultValue: 'Retry loading saved games' })}
            </button>
          </div>
        )}
        {/* Games you walked away from. Before v7.14.0 there was no way back into
            one at all — a bot game was simply destroyed, and a friend game could
            only be reached if you still had its URL. */}
        {live && (live.bot || live.pvp.length > 0) && (
          <div className="card space-y-3 p-4 sm:p-5">
            <div className="label">{t('play.resume.title', { defaultValue: 'Continue where you left off' })}</div>
            {live.bot && (
              <div className="flex flex-wrap items-center gap-3">
                <Bot className="h-5 w-5 shrink-0 text-chesscom-500" />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">
                    {t('play.resume.bot', {
                      difficulty: t(`play.diff.${live.bot.difficulty}`),
                      defaultValue: 'Against {{difficulty}}',
                    })}
                  </div>
                  <div className="text-xs text-ink-500">
                    {t('play.resume.detail', {
                      moves: Math.ceil(live.bot.ply / 2),
                      color: t(`play.${live.bot.user_color}`),
                      defaultValue: '{{moves}} moves in, you are {{color}}',
                    })}
                  </div>
                </div>
                <button onClick={() => resumeBot(live.bot!)} className="btn-primary shrink-0">
                  <Swords className="h-4 w-4" />{t('play.resume.action', { defaultValue: 'Resume' })}
                </button>
                <button type="button" onClick={(event) => confirmSavedBotAction('discard', event.currentTarget)} className="btn-ghost min-h-11 shrink-0 text-xs text-ink-500">
                  {t('play.resume.discard', { defaultValue: 'Discard' })}
                </button>
              </div>
            )}
            {live.pvp.map((g) => (
              <div key={g.game_id} className="flex flex-wrap items-center gap-3">
                <UsersIcon className="h-5 w-5 shrink-0 text-chesscom-500" />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="truncate font-medium">{g.opponent}</div>
                  <div className="text-xs text-ink-500">
                    {t('play.resume.detail', {
                      moves: Math.ceil(g.ply / 2),
                      color: t(`play.${g.user_color}`),
                      defaultValue: '{{moves}} moves in, you are {{color}}',
                    })}
                  </div>
                </div>
                <button onClick={() => nav(`/play?game=${g.game_id}`)} className="btn-primary shrink-0">
                  <Swords className="h-4 w-4" />{t('play.resume.action', { defaultValue: 'Resume' })}
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <TabButton active={setupTab === 'bot'} onClick={() => setSetupTab('bot')} icon={Bot}>{t('play.tabBot')}</TabButton>
          <TabButton active={setupTab === 'friend'} onClick={() => setSetupTab('friend')} icon={UsersIcon}>{t('play.tabFriend')}</TabButton>
        </div>

        {setupTab === 'bot' && fromPos && (
          <div className="card flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
            <div className={`w-40 shrink-0 self-center board-theme-${user?.profile.board_theme ?? 'green'}`}>
              <ChessBoard fen={fromPos.at} orientation={fromColor} movable={false} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-sm font-semibold">{t('play.fromPosition.title')}</div>
              <p className="text-xs text-chesscom-500">{t('play.fromPosition.desc', { color: t(`play.${fromColor}`) })}</p>
              <button onClick={() => nav('/play')} className="btn-ghost px-0 text-xs text-chesscom-500">{t('play.fromPosition.normal')}</button>
            </div>
          </div>
        )}

        {setupTab === 'bot' && (
          <div className="card space-y-6 p-5 sm:p-6">
            <div>
              <div className="label mb-2">{t('play.difficulty')}</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {DIFFICULTIES.map((d) => (
                  <button key={d} onClick={() => setDifficulty(d)}
                    className={`rounded-md border p-3 text-left transition-colors
                      ${difficulty === d
                        ? 'border-green-500 bg-green-500 text-white shadow-soft'
                        : 'border-chesscom-200 bg-white hover:border-chesscom-300 dark:border-chesscom-700 dark:bg-chesscom-800 dark:hover:border-chesscom-600'}`}>
                    <div className="text-sm font-semibold">{t(`play.diff.${d}`)}</div>
                    <div className={`mt-1 text-xs ${difficulty === d ? 'opacity-90' : 'text-chesscom-500'}`}>{t(`play.diffDesc.${d}`)}</div>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="label mb-2">{t('play.color')}</div>
              {fromPos ? (
                <div className="grid grid-cols-2 gap-2">
                  {(['white', 'black'] as const).map((c) => (
                    <button key={c} onClick={() => setFromColor(c)} className={`btn ${fromColor === c ? 'btn-primary' : 'btn-secondary'}`}>{t(`play.${c}`)}</button>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {(['white','random','black'] as const).map((c) => (
                    <button key={c} onClick={() => setColor(c)} className={`btn ${color === c ? 'btn-primary' : 'btn-secondary'}`}>{t(`play.${c}`)}</button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <div className="label mb-2">{t('play.timeControl')}</div>
              <div className="flex flex-wrap gap-2">
                {TIME_CONTROLS.map((t2) => (
                  <button key={t2} onClick={() => setTc(t2)} className={`btn ${tc === t2 ? 'btn-primary' : 'btn-secondary'}`}>{t(`play.tc.${t2}`)}</button>
                ))}
              </div>
            </div>
            <button type="button" onClick={(event) => chooseStartBot(event.currentTarget)} disabled={liveStatus !== 'ready'} className="btn-primary w-full min-h-11 text-base"><Swords className="h-4 w-4" />{t('play.start')}</button>
          </div>
        )}

        {setupTab === 'friend' && <FriendTab key={identityKey} onChallengeAccepted={(gid) => nav(`/play?game=${gid}`)} />}

        <AnimatePresence>
          {savedBotConfirm && live?.bot && (
            <motion.div role="presentation"
              initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }}
              exit={reduceMotion ? undefined : { opacity: 0 }}
              onClick={cancelSavedBotAction}
              className="fixed inset-0 z-[58] flex items-center justify-center bg-black/50 p-4"
            >
              <motion.div role="alertdialog" aria-modal="true"
                aria-labelledby="saved-bot-confirm-title" aria-describedby="saved-bot-confirm-description"
                initial={reduceMotion ? false : { y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }}
                exit={reduceMotion ? undefined : { y: 12, opacity: 0 }}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault(); cancelSavedBotAction();
                  } else if (event.key === 'Tab') {
                    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
                    const first = buttons[0], last = buttons[buttons.length - 1];
                    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                  }
                  event.stopPropagation();
                }}
                className="card w-full max-w-md space-y-4 p-5 shadow-lift sm:p-6"
              >
                <div className="flex items-center gap-2">
                  <Bot aria-hidden="true" className="h-5 w-5 shrink-0 text-bad" />
                  <h2 id="saved-bot-confirm-title" className="text-lg font-semibold text-chesscom-900 dark:text-chesscom-100">
                    {savedBotConfirm === 'replace'
                      ? t('play.resume.replaceTitle', { defaultValue: 'Start a new game instead?' })
                      : t('play.resume.discardTitle', { defaultValue: 'Discard saved game?' })}
                  </h2>
                </div>
                <p id="saved-bot-confirm-description" className="text-sm leading-relaxed text-chesscom-600 dark:text-chesscom-300">
                  {savedBotConfirm === 'replace'
                    ? t('play.resume.replaceDescription', { defaultValue: "Starting a new bot game will replace your unfinished game. You won't be able to resume it." })
                    : t('play.resume.discardDescription', { defaultValue: 'Your unfinished bot game will be permanently deleted. This cannot be undone.' })}
                </p>
                {savedBotDeleteFailed && <p role="alert" className="rounded-lg border border-move-mistake/40 bg-move-mistake/5 p-3 text-sm text-chesscom-800 dark:text-chesscom-100">
                  {t('play.resume.discardError', { defaultValue: 'Could not discard the saved game. Try again or keep your game.' })}
                </p>}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button type="button" autoFocus disabled={savedBotDeletePending} onClick={cancelSavedBotAction} className="btn-primary min-h-11 flex-1 text-sm">
                    {t('play.resume.keep', { defaultValue: 'Keep saved game' })}
                  </button>
                  <button type="button" disabled={savedBotDeletePending}
                    onClick={() => {
                      if (savedBotConfirm === 'replace') { setSavedBotConfirm(null); startBot(); }
                      else void discardBotGame();
                    }}
                    className="btn-danger min-h-11 flex-1 text-sm"
                  >
                    {savedBotDeletePending && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
                    {savedBotConfirm === 'replace'
                      ? t('play.resume.confirmReplace', { defaultValue: 'Start new game' })
                      : t('play.resume.confirmDiscard', { defaultValue: 'Discard saved game' })}
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  if (phase === 'setup' && pvpGameId) {
    return (
      <div className="mx-auto w-full min-w-0 max-w-md py-12 text-center">
        <Spinner size="lg" label={t('play.connecting')} />
      </div>
    );
  }

  // ---- PLAYING / OVER ----
  const showAlwaysCoach = user?.profile.coach_behavior === 'always_on_pedagogical' && coachConfigured;
  const lastMoveOnBoard = moves.length > 0 ? moves[moves.length - 1] : null;

  // Coach context: explain user's last classified move if available, else give a hint
  const moveSans = moves.map((m) => m.san);
  const classifiedMove = classifiedEvent ? moves[classifiedEvent.ply - 1] : undefined;
  const classifiedBefore = classifiedEvent ? positions[classifiedEvent.ply - 1]?.fen : undefined;
  const classifiedActor = moveActorFromFen(classifiedBefore);
  const lastClassifiedMove = classifiedEvent && classifiedMove?.uci === classifiedEvent.uci
    && classifiedActor === userColor && classifiedBefore
    ? { ...classifiedEvent, san: classifiedMove.san, fen_before: classifiedBefore } : null;
  const coachReq = lastClassifiedMove ? () => ({
    url: '/api/coach/explain',
    body: {
      fen: lastClassifiedMove.fen_before,
      player: classifiedActor === 'white' ? 'White' : 'Black',
      played_san: lastClassifiedMove.san,
      best_san: lastClassifiedMove.best_san,
      classification: lastClassifiedMove.classification,
      cp_loss: lastClassifiedMove.cp_loss,
      pv_san: [],
      history: moveSans.slice(0, lastClassifiedMove.ply - 1),
      user_perspective: true,
    },
  }) : (turn === userColor && coachConfigured ? () => ({
    url: '/api/coach/hint',
    body: { fen, history: moveSans },
  }) : null);

  const oppLabel = opponent ? opponent.display_name : (userColor === 'white' ? t('play.black') : t('play.white'));
  const isPvP = !!pvpGameId;
  const oppDisconnected = isPvP && opponent && !opponent.online;

  const statusNode = sessionReplaced
    ? <span className="font-medium text-amber-600">{t('play.pausedOtherTab', { defaultValue: 'Paused in this tab' })}</span>
    : !canInteract ? <span className="font-medium text-amber-600">{hasSyncedGame
    ? t('play.waitingForSync', { defaultValue: 'Waiting for the game to reconnect' })
    : t('play.connecting', { defaultValue: 'Connecting to game…' })}</span>
    : isBrowsing ? <span className="font-medium text-amber-600">{t('play.browsingPast')}</span>
    : previewing ? <Spinner inline label={t('play.checking')} />
    : turn === userColor ? <span className="font-medium text-accent-600">{t('play.yourTurn')}</span>
    : <span className="text-ink-500">{t('play.thinking')}</span>;

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl pb-24 lg:pb-0">
      <div className="flex flex-col gap-4 lg:flex-row lg:gap-6">
        {/* BOARD COLUMN — full width on phones, capped at 760px on desktop.
            The board itself has a viewport-height-aware limit so it remains
            prominent without pushing clocks and primary controls far below
            the fold on shorter desktop screens. */}
        <div className="mx-auto w-full lg:mx-0 lg:flex-1 lg:max-w-[760px]">
          <ClockBar timeMs={userColor === 'white' ? blackMs : whiteMs} active={phase === 'playing' && canInteract && turn !== userColor} label={oppLabel} timed={tc !== 'untimed'} waiting={!hasSyncedGame} />
          {/* Say it plainly rather than letting a dead socket look like a live
              game. The clock is frozen behind this and the game is safe on the
              server — which is the reassurance worth giving. */}
          {sessionReplaced && phase === 'playing' && (
            <div role="alert" className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-3 text-sm text-amber-800 dark:text-amber-200">
              <span className="min-w-0 flex-1">
                {t('play.otherTabControl', { defaultValue: 'This game was opened in another tab. Play is paused here until you take control again.' })}
              </span>
              {pvpGameId && (
                <button type="button" onClick={() => connectPvp(pvpGameId)} className="btn-secondary min-h-11 shrink-0 text-sm">
                  {t('play.takeControlHere', { defaultValue: 'Take control here' })}
                </button>
              )}
            </div>
          )}
          {!canInteract && !sessionReplaced && phase === 'playing' && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span role="status">{hasSyncedGame
                ? t('play.reconnecting', { defaultValue: 'Reconnecting… your game is saved.' })
                : t('play.connecting', { defaultValue: 'Connecting to your game…' })}</span>
            </div>
          )}
          {oppDisconnected && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
              <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-amber-500" />
              {opponent?.display_name} disconnected — waiting for them to come back…
            </div>
          )}
          {isPvP && (drawOffer === 'them' || takeback === 'them' || (rematch === 'them' && phase === 'over')) && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-accent-500/40 bg-accent-500/10 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                {drawOffer === 'them' ? t('play.drawOfferedBy', { name: oppLabel })
                  : takeback === 'them' ? t('play.takebackRequestedBy', { name: oppLabel })
                  : t('play.rematchOfferedBy', { name: oppLabel })}
              </span>
              <button onClick={drawOffer === 'them' ? acceptDraw : takeback === 'them' ? acceptTakeback : acceptRematch} disabled={!canInteract} className="btn-primary h-9 px-3 text-sm"><Check className="h-4 w-4" />{t('challenge.accept')}</button>
              <button onClick={drawOffer === 'them' ? declineDraw : takeback === 'them' ? declineTakeback : declineRematch} disabled={!canInteract} className="btn-secondary h-9 px-3 text-sm"><X className="h-4 w-4" />{t('challenge.decline')}</button>
            </div>
          )}
          {isPvP && phase === 'playing' && (drawOffer === 'me' || takeback === 'me') && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-500 dark:border-ink-700 dark:bg-ink-800/60">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {drawOffer === 'me' ? t('play.drawOffered') : t('play.takebackRequested')}
            </div>
          )}
          <div className="my-1 flex items-center justify-between gap-2">
            <CapturedPieces fen={fen} side={userColor === 'white' ? 'black' : 'white'} />
          </div>
          <div className="my-2 flex justify-center">
            {/* Reserve ~22rem for navigation, clocks and game controls. The
                former 26rem reserve held a 900px-tall desktop board at ~484px
                even though ~548px fits comfortably; on mobile, take the full
                available width. Position:relative anchors badge overlays. */}
            <div
              className={`relative aspect-square w-full min-w-0 board-theme-${user?.profile.board_theme ?? 'wood'} lg:max-w-[calc(100vh-22rem)]`}
            >
              <ChessBoard
                fen={displayedFen}
                orientation={orientation}
                movable={movable}
                turnColor={movable ? userColor : turn}
                onMove={onBoardMove}
                lastMove={displayedLastMove as never}
                arrows={isBrowsing ? [] : ([...boardArrows, ...premoveArrows] as never[])}
                resetKey={boardKey}
              />
              {/* Living pieces (kid mode) — emoji moods over each of the
                  viewer's pieces. Gated on profile flag + audience='kid' so
                  it only activates for accounts set up for kids. Hidden
                  during browse mode to avoid confusing "are these the moods
                  for past-position or current?". */}
              {user?.profile.audience === 'kid' && user?.profile.kid_piece_emotions && !isBrowsing && (
                <PieceEmotionsOverlay
                  fen={displayedFen}
                  viewerColor={userColor}
                  orientation={orientation}
                />
              )}
              {/* Classification badge for the last classified user move (bot mode only).
                  Hidden while browsing past positions. */}
              {!isBrowsing && lastClassifiedMove && lastMoveOnBoard?.ply === lastClassifiedMove.ply && lastMoveOnBoard.uci === lastClassifiedMove.uci && (
                <ClassificationBadge classification={lastClassifiedMove.classification} square={lastClassifiedMove.uci.slice(2, 4)} orientation={orientation} />
              )}
              {/* Subtle "browsing past position" overlay tag */}
              {isBrowsing && (
                <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full bg-amber-500/90 px-3 py-1 text-xs font-semibold text-white shadow-lift">
                  {t('play.browsingPast')}
                </div>
              )}
            </div>
          </div>
          <div className="my-1 flex items-center justify-between gap-2">
            <CapturedPieces fen={fen} side={userColor} />
          </div>
          {phase === 'playing' && (
            <KeyboardChessMove
              fen={displayedFen}
              enabled={movable}
              queue={boardTurn !== userColor || premoves.length > 0}
              onMove={onBoardMove}
            />
          )}
          <ClockBar timeMs={userColor === 'white' ? whiteMs : blackMs} active={phase === 'playing' && canInteract && turn === userColor} label={user?.profile.display_name ?? (userColor === 'white' ? t('play.white') : t('play.black'))} timed={tc !== 'untimed'} waiting={!hasSyncedGame} />

          {/* Rewind nav — visible once at least one move has been played */}
          {phase !== 'setup' && positions.length > 1 && (
            <div className="mt-3 hidden items-center justify-center gap-1.5 sm:gap-2 lg:flex">
              <button onClick={() => setBrowseIndex(0)} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindFirst')}><ChevronsLeft className="h-5 w-5" /></button>
              <button onClick={stepBack} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindPrev')}><ChevronLeft className="h-5 w-5" /></button>
              <div className="flex h-10 min-w-[5rem] items-center justify-center rounded-xl bg-ink-100 px-3 font-mono text-sm tabular-nums dark:bg-ink-800 sm:h-11 sm:min-w-[5.5rem]">
                {(browseIndex ?? liveIndex)} / {liveIndex}
              </div>
              <button onClick={stepForward} disabled={!isBrowsing} className="btn-secondary h-10 w-10 p-0 sm:h-11 sm:w-11" title={t('play.rewindNext')}><ChevronRight className="h-5 w-5" /></button>
              <button onClick={goToLive} disabled={!isBrowsing} className={`h-10 px-3 text-sm sm:h-11 sm:px-4 ${isBrowsing ? 'btn-primary' : 'btn-secondary'}`} title={t('play.rewindLive')}>
                {isBrowsing ? <><Radio className="h-4 w-4" />{t('play.rewindLive')}</> : <ChevronsRight className="h-5 w-5" />}
              </button>
            </div>
          )}

          {phase === 'playing' && (
            <div className="mt-3 hidden flex-wrap items-center justify-between gap-2 lg:flex">
              <div className="text-sm">{statusNode}</div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setFlipped((f) => !f)} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.flip', { defaultValue: 'Flip board' })}>
                  <FlipVertical2 className="h-4 w-4" />
                </button>
                {isPvP && (
                  <>
                    <button onClick={offerDraw} disabled={!canInteract || drawOffer !== null} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.offerDraw')}>
                      <Handshake className="h-4 w-4" />{t('play.offerDraw')}
                    </button>
                    <button onClick={requestTakeback} disabled={!canInteract || takeback !== null || moves.length === 0} className="btn-secondary h-11 px-3 text-sm sm:px-4" title={t('play.takeback')}>
                      <Undo2 className="h-4 w-4" />{t('play.takeback')}
                    </button>
                  </>
                )}
                <button onClick={requestHint} disabled={!canInteract || hintLoading || isBrowsing} className="btn-secondary h-11 px-3 text-sm sm:px-4">
                  {hintLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lightbulb className="h-4 w-4" />}
                  {t('play.hint')}
                </button>
                <button onClick={askResign} disabled={!canInteract} className="btn-danger h-11 px-3 text-sm sm:px-4"><Flag className="h-4 w-4" />{t('play.resign')}</button>
              </div>
            </div>
          )}
          {/* Phone: one-line status under the board; everything else lives in the sticky bar. */}
          {phase === 'playing' && <div className="mt-2 text-center text-sm lg:hidden">{statusNode}</div>}

          {premoves.length > 0 && (
            <div className="mt-2 flex items-center justify-center gap-2">
              <button
                onClick={() => { clearPremoves(); forceBoardSync(); }}
                className="flex items-center gap-2 rounded-full border border-gold-500/50 bg-gold-500/15 px-3 py-1 text-xs font-medium text-chesscom-800 hover:bg-gold-500/25 dark:text-chesscom-100"
                title={t('play.premoveClear', { defaultValue: 'Cancel premoves (Esc)' })}
              >
                <span className="font-mono">{premoves.map((p) => p.san).join(' → ')}</span>
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* SIDE PANEL — on phones the move list moves into the bottom sheet;
            the coach and the post-game pill stay in the flow. */}
        <div className="flex-1 space-y-3 lg:w-[360px] lg:flex-initial lg:max-w-md">
          {showAlwaysCoach && coachReq && (
            <CoachPanel
              systemConfigured={coachConfigured}
              request={coachReq}
              autoPlay
              triggerKey={`${lastClassifiedMove?.ply ?? 'h'}-${moves.length}`}
              debounceMs={500}
            />
          )}

          <div className="card hidden max-h-72 overflow-auto p-4 lg:block">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-chesscom-500">{t('review.moves')}</h3>
            <MovesList moves={moves} startFen={positions[0]?.fen} />
          </div>

          {/* Compact pill in side panel after the user dismisses the modal — lets
              them re-open it later without having to leave the page. */}
          <AnimatePresence>
            {phase === 'over' && result && gameOverDismissed && (
              <motion.button
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                onClick={() => setGameOverDismissed(false)}
                className="card-hover w-full p-3 text-left"
              >
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-semibold">
                    {result.result === '1/2-1/2' ? `½ ½ ${t('play.result.draw')}`
                      : (result.result === '1-0' && userColor === 'white') || (result.result === '0-1' && userColor === 'black') ? `🏆 ${t('play.result.win')}`
                      : `🤝 ${t('play.result.loss')}`}
                  </span>
                  <span className="text-xs text-ink-500">{t('play.showResult')}</span>
                </div>
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* PHONE ACTION BAR — sticky, safe-area aware. Holds everything a
          thumb needs mid-game so the board can take the full width above. */}
      {phase !== 'setup' && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-200 bg-white/95 backdrop-blur dark:border-ink-700 dark:bg-ink-900/95 lg:hidden"
             style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          <div className="mx-auto flex max-w-7xl items-center gap-1.5 px-2 py-2">
            <button onClick={stepBack} disabled={(browseIndex ?? liveIndex) === 0} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.rewindPrev')}><ChevronLeft className="h-5 w-5" /></button>
            <button onClick={isBrowsing ? stepForward : goToLive} disabled={!isBrowsing} className={`h-11 w-11 shrink-0 p-0 ${isBrowsing ? 'btn-primary' : 'btn-secondary'}`} title={isBrowsing ? t('play.rewindNext') : t('play.rewindLive')}>
              {isBrowsing ? <ChevronRight className="h-5 w-5" /> : <Radio className="h-4 w-4" />}
            </button>
            <button
              onClick={() => setSheetOpen(true)}
              onPointerDown={handleMovesPointerDown}
              onPointerUp={handleMovesPointerUp}
              onPointerCancel={() => { movesTouchStartY.current = null; }}
              className="btn-secondary h-11 min-w-0 flex-1 px-2 text-sm"
              title={reduceMotion ? undefined : t('play.swipeMoves', { defaultValue: 'Swipe up to open moves' })}
            >
              <ListOrdered className="h-4 w-4 shrink-0" />
              <span className="truncate">{t('review.moves')}</span>
              <span className="ml-1 rounded-full bg-ink-100 px-1.5 text-[11px] tabular-nums dark:bg-ink-800">{moves.length}</span>
            </button>
            {phase === 'playing' && (
              <button onClick={requestHint} disabled={!canInteract || hintLoading || isBrowsing} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.hint')}>
                {hintLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Lightbulb className="h-5 w-5" />}
              </button>
            )}
            {isPvP && phase === 'playing' ? (
              <div className="relative shrink-0">
                <button onClick={() => setMoreOpen((o) => !o)} className="btn-secondary h-11 w-11 p-0" title={t('play.more', { defaultValue: 'More' })}><MoreHorizontal className="h-5 w-5" /></button>
                {moreOpen && (
                  <>
                    <div className="fixed inset-0 z-[41]" onClick={() => setMoreOpen(false)} />
                    <div className="absolute bottom-full right-0 z-[42] mb-2 w-52 space-y-1 rounded-xl border border-ink-200 bg-white p-1.5 shadow-lift dark:border-ink-700 dark:bg-ink-900">
                      <button onClick={() => { setMoreOpen(false); setFlipped((f) => !f); }} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><FlipVertical2 className="h-4 w-4" />{t('play.flip')}</button>
                      <button onClick={() => { setMoreOpen(false); offerDraw(); }} disabled={!canInteract || drawOffer !== null} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><Handshake className="h-4 w-4" />{t('play.offerDraw')}</button>
                      <button onClick={() => { setMoreOpen(false); requestTakeback(); }} disabled={!canInteract || takeback !== null || moves.length === 0} className="btn-ghost h-10 w-full justify-start px-3 text-sm"><Undo2 className="h-4 w-4" />{t('play.takeback')}</button>
                      <button onClick={(event) => { setMoreOpen(false); askResign(event); }} disabled={!canInteract} className="btn-ghost h-10 w-full justify-start px-3 text-sm text-bad"><Flag className="h-4 w-4" />{t('play.resign')}</button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <button onClick={() => setFlipped((f) => !f)} className="btn-secondary h-11 w-11 shrink-0 p-0" title={t('play.flip', { defaultValue: 'Flip board' })}><FlipVertical2 className="h-5 w-5" /></button>
                {phase === 'playing' && (
                  <button onClick={askResign} disabled={!canInteract} className="btn-danger h-11 w-11 shrink-0 p-0" title={t('play.resign')}><Flag className="h-5 w-5" /></button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* PHONE MOVES SHEET — tap or swipe to open; drag the handle/header down to dismiss. */}
      <AnimatePresence>
        {sheetOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[45] bg-black/40 lg:hidden"
              onClick={() => setSheetOpen(false)}
            />
            <motion.div
              initial={{ y: reduceMotion ? 0 : '100%' }}
              animate={{ y: 0 }}
              exit={{ y: reduceMotion ? 0 : '100%' }}
              transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 36 }}
              drag={reduceMotion ? false : 'y'}
              dragControls={sheetDragControls}
              dragListener={false}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0, bottom: 0.45 }}
              onDragEnd={(_, info) => {
                if (info.offset.y > 80 || info.velocity.y > 500) setSheetOpen(false);
              }}
              className="fixed inset-x-0 bottom-0 z-[46] max-h-[70vh] rounded-t-2xl bg-white shadow-lift dark:bg-ink-900 lg:hidden"
              style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
            >
              <button
                onClick={() => setSheetOpen(false)}
                onPointerDown={(event) => startSheetDrag(event)}
                className="flex w-full flex-col items-center pt-2 touch-none"
                aria-label={t('common.close', { defaultValue: 'Close' })}
              >
                <span className="h-1.5 w-10 rounded-full bg-ink-300 dark:bg-ink-600" />
              </button>

              <div
                className="flex items-center justify-between px-4 pb-2 pt-1 touch-none"
                onPointerDown={(event) => {
                  if (!(event.target as HTMLElement).closest('button')) startSheetDrag(event);
                }}
              >
                <h3 className="text-xs font-semibold uppercase tracking-wide text-chesscom-500">{t('review.moves')}</h3>
                <button
                  onClick={() => setSheetOpen(false)}
                  onPointerDown={(event) => event.stopPropagation()}
                  className="btn-ghost h-8 px-2 text-xs"
                >
                  {t('common.close', { defaultValue: 'Close' })}
                </button>
              </div>

              <div className="max-h-[calc(70vh-4rem)] overflow-y-auto px-4 pb-4">
                <MovesList moves={moves} startFen={positions[0]?.fen} />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Resigning is irreversible. Require a separate deliberate action so a
          stray mobile tap on the bottom bar cannot forfeit a real game. */}
      <AnimatePresence>
        {resignConfirm && phase === 'playing' && (
          <motion.div
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0 }}
            role="presentation"
            className="fixed inset-0 z-[58] flex items-center justify-center bg-black/50 p-4"
            onClick={() => setResignConfirm(false)}
          >
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="play-resign-title"
              aria-describedby="play-resign-description"
              initial={reduceMotion ? false : { y: 12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={reduceMotion ? undefined : { y: 12, opacity: 0 }}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setResignConfirm(false);
                } else if (event.key === 'Tab') {
                  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
                  const first = buttons[0], last = buttons[buttons.length - 1];
                  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                }
                event.stopPropagation();
              }}
              className="card w-full max-w-md space-y-4 p-5 shadow-lift sm:p-6"
            >
              <div className="flex items-center gap-2">
                <Flag aria-hidden="true" className="h-5 w-5 shrink-0 text-bad" />
                <h2 id="play-resign-title" className="text-lg font-semibold text-chesscom-900 dark:text-chesscom-100">
                  {t('play.confirmResignTitle', { defaultValue: 'Resign this game?' })}
                </h2>
              </div>
              <p id="play-resign-description" className="text-sm leading-relaxed text-chesscom-600 dark:text-chesscom-300">
                {t('play.confirmResignDesc', { defaultValue: 'Resigning ends the game immediately and counts as a loss. It cannot be undone.' })}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button type="button" autoFocus onClick={() => setResignConfirm(false)} className="btn-primary min-h-11 flex-1 text-sm">
                  {t('play.keepPlaying', { defaultValue: 'Keep playing' })}
                </button>
                <button type="button" onClick={resign} disabled={!canInteract} className="btn-danger min-h-11 flex-1 text-sm">
                  {t('play.confirmResign', { defaultValue: 'Confirm resignation' })}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* BLUNDER WARNING MODAL */}
      <AnimatePresence>
        {blunder && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[55] flex items-end justify-center bg-black/40 p-4 sm:items-center">
            <motion.div initial={{ y: 20, scale: 0.95 }} animate={{ y: 0, scale: 1 }} exit={{ y: 20, scale: 0.95 }}
              className="card w-full max-w-md overflow-hidden shadow-lift">
              <div className="flex items-center gap-3 border-b border-ink-100 bg-bad/10 px-5 py-3 dark:border-ink-700">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-bad/15 text-bad">
                  <X className="h-4 w-4" />
                </div>
                <div className="font-semibold">{t(`play.warn.${blunder.classification}`, { defaultValue: t('play.warn.mistake') })}</div>
              </div>
              <div className="space-y-3 p-5 text-sm">
                <p>{t('play.warnHelp')}</p>
                {blunder.best_san && <p className="text-ink-500">{t('play.warnHint', { move: blunder.best_san })}</p>}
                <div className="flex gap-2">
                  <button onClick={tryAnotherMove} className="btn-primary flex-1">{t('play.tryAnother')}</button>
                  <button onClick={() => commitMove(blunder.uci)} className="btn-secondary flex-1">{t('play.playAnyway')}</button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* GAME OVER MODAL */}
      <AnimatePresence>
        {phase === 'over' && result && !gameOverDismissed && (() => {
          const isDraw = result.result === '1/2-1/2';
          const isWin = (result.result === '1-0' && userColor === 'white') || (result.result === '0-1' && userColor === 'black');
          const headerClass = isWin
            ? 'border-accent-500/30 bg-accent-500/10 text-accent-700 dark:text-accent-300'
            : isDraw
              ? 'border-ink-300 bg-ink-100 text-ink-700 dark:border-ink-600 dark:bg-ink-800 dark:text-ink-200'
              : 'border-bad/30 bg-bad/10 text-bad';
          const headline = isDraw ? t('play.result.draw') : isWin ? t('play.result.win') : t('play.result.loss');
          const emoji = isDraw ? '½ ½' : isWin ? '🏆' : '🤝';
          return (
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              onClick={() => setGameOverDismissed(true)}
              className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-4 sm:items-center"
            >
              <motion.div
                initial={{ y: 24, scale: 0.92, opacity: 0 }}
                animate={{ y: 0, scale: 1, opacity: 1, transition: { type: 'spring', stiffness: 280, damping: 26 } }}
                exit={{ y: 24, scale: 0.92, opacity: 0 }}
                onClick={(e) => e.stopPropagation()}
                className="card w-full max-w-md overflow-hidden shadow-lift"
              >
                <div className={`relative flex items-center gap-3 border-b px-5 py-4 ${headerClass}`}>
                  <div className="text-3xl leading-none">{emoji}</div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xl font-bold leading-tight">{headline}</div>
                    <div className="mt-0.5 text-xs opacity-80">{t(`play.reason.${result.reason}`, { defaultValue: result.reason })}</div>
                  </div>
                  <button
                    onClick={() => setGameOverDismissed(true)}
                    className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 hover:bg-black/5 dark:hover:bg-white/10"
                    title={t('common.cancel')}
                  ><X className="h-4 w-4" /></button>
                </div>
                <div className="space-y-3 p-5">
                  <p className="text-sm text-ink-600 dark:text-ink-300">{t('play.overPrompt')}</p>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    {isPvP ? (
                      rematch === 'them' ? (
                        <button onClick={acceptRematch} disabled={!canInteract} className="btn-primary flex-1">
                          <RefreshCw className="h-4 w-4" />{t('play.acceptRematch')}
                        </button>
                      ) : rematch === 'me' ? (
                        <button disabled className="btn-primary flex-1">
                          <Loader2 className="h-4 w-4 animate-spin" />{t('play.rematchOffered')}
                        </button>
                      ) : (
                        <button onClick={offerRematch} disabled={!canInteract} className="btn-primary flex-1" title={rematchDeclined ? t('play.rematchDeclined') : undefined}>
                          <RefreshCw className="h-4 w-4" />{t('play.rematch')}
                        </button>
                      )
                    ) : (
                      <button
                        onClick={() => { setPhase('setup'); resetGameState(); }}
                        className="btn-primary flex-1"
                      >
                        <Swords className="h-4 w-4" />{t('play.playAgain')}
                      </button>
                    )}
                    {result.gameId ? (
                      <button onClick={() => nav(`/review/${result.gameId}`)} className="btn-secondary flex-1">
                        <Sparkles className="h-4 w-4" />{t('play.review')}
                      </button>
                    ) : (
                      <button disabled className="btn-secondary flex-1" title={t('play.saving')}>
                        <Loader2 className="h-4 w-4 animate-spin" />{t('play.saving')}
                      </button>
                    )}
                  </div>
                  {isPvP && rematchDeclined && rematch === null && (
                    <p className="text-center text-xs text-ink-500">{t('play.rematchDeclined')}</p>
                  )}
                  {isPvP && (
                    <button onClick={() => { socketRef.current?.disconnect(); setPhase('setup'); resetGameState(); nav('/play'); }} className="btn-ghost w-full text-xs text-ink-500">
                      <Swords className="h-3.5 w-3.5" />{t('play.playAgain')}
                    </button>
                  )}
                  <button
                    onClick={() => setGameOverDismissed(true)}
                    className="btn-ghost w-full text-xs text-ink-500"
                  >
                    {t('play.keepLooking')}
                  </button>
                </div>
              </motion.div>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}

function TabButton({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: React.ElementType; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={`flex min-h-11 items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500
      ${active ? 'bg-chesscom-900 text-white dark:bg-chesscom-100 dark:text-chesscom-900' : 'bg-chesscom-100 text-chesscom-700 hover:bg-chesscom-200 dark:bg-chesscom-800 dark:text-chesscom-200 dark:hover:bg-chesscom-700'}`}>
      <Icon className="h-4 w-4" /> {children}
    </button>
  );
}

export function FriendTab({ onChallengeAccepted }: { onChallengeAccepted: (gameId: number) => void }) {
  const { t } = useTranslation();
  const lobby = useLobby();
  const { user } = useAuth();
  const [color, setColor] = useState<'white' | 'black' | 'random'>('random');
  const [tc, setTc] = useState<typeof TIME_CONTROLS[number]>('rapid');
  const [target, setTarget] = useState<number | null>(null);
  type ChallengeAction = 'send' | 'accept' | 'decline' | 'cancel';
  const [busy, setBusy] = useState<ChallengeAction | null>(null);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<{ action: ChallengeAction; kind: 'error' | 'success' | 'unavailable' } | null>(null);
  const actionSession = useRef({ account: user?.id ?? null, generation: 0 });
  // A request that started for player A may finish after player B signs in.
  // Invalidate its callbacks during render so even an immediate Promise
  // resolution cannot open A's game under B's session.
  if (actionSession.current.account !== (user?.id ?? null)) {
    actionSession.current = { account: user?.id ?? null, generation: actionSession.current.generation + 1 };
  }
  useEffect(() => {
    inFlight.current = false;
    setBusy(null);
    setTarget(null);
    setNotice(null);
    return () => { actionSession.current.generation += 1; };
  }, [user?.id]);

  // Sort: online first, then by name
  const users = useMemo(() => {
    const onlineSet = lobby.online;
    return [...lobby.users].sort((a, b) => {
      const ao = onlineSet.has(a.id) ? 1 : 0; const bo = onlineSet.has(b.id) ? 1 : 0;
      if (ao !== bo) return bo - ao;
      return a.display_name.localeCompare(b.display_name);
    });
  }, [lobby.users, lobby.online]);

  // Mutation failures must never disappear as unhandled Promise rejections.
  // Keep the invitation visible and its action retryable; only report success
  // after the server has acknowledged it. An optional list refresh failing
  // afterward is not evidence that the mutation itself failed.
  async function act<T>(action: ChallengeAction, mutate: () => Promise<T>, onSuccess?: (value: T) => void, challengeId?: number) {
    if (inFlight.current) return;
    const generation = actionSession.current.generation;
    inFlight.current = true;
    setBusy(action);
    setNotice(null);
    try {
      const result = await mutate();
      if (actionSession.current.generation !== generation) return;
      onSuccess?.(result);
      setNotice({ action, kind: 'success' });
      // The mutation has been acknowledged. Updating the sidebar is useful,
      // but a slow or failed refresh must not keep all challenge actions
      // blocked or turn a confirmed invitation into an apparent failure.
      void lobby.refreshChallenges().catch(() => {});
    } catch (err) {
      if (actionSession.current.generation !== generation) return;
      const failure = err as { status?: number; data?: { error?: string } };
      const noLongerPending = (failure.status === 409 && failure.data?.error === 'not_pending')
        || (failure.status === 404 && failure.data?.error === 'not_found');
      if (action !== 'send' && challengeId !== undefined && noLongerPending) {
        // The server is authoritative: this invitation can never succeed on
        // retry, so stop offering futile buttons while preserving other rows.
        lobby.forgetChallenge(action === 'cancel' ? 'outgoing' : 'incoming', challengeId);
        setNotice({ action, kind: 'unavailable' });
        void lobby.refreshChallenges().catch(() => {});
      } else {
        setNotice({ action, kind: 'error' });
      }
    } finally {
      if (actionSession.current.generation === generation) {
        inFlight.current = false;
        setBusy(null);
      }
    }
  }

  function sendChallenge() {
    const recipientId = target;
    if (!recipientId) return;
    void act('send', () => api.post<{ challenge: Challenge }>('/api/challenges',
      { to_user_id: recipientId, color, time_control: tc }),
      (result) => {
        // An HTTP-200 response without the complete server-owned challenge
        // is not confirmation. Preserve the selection for an explicit retry.
        if (!lobby.recordSentChallenge(result?.challenge, recipientId)) {
          throw new Error('Invalid challenge acknowledgment');
        }
        setTarget(null);
      });
  }
  function cancel(id: number) {
    void act('cancel', () => api.del<{ ok: boolean }>(`/api/challenges/${id}`),
      (result) => {
        if (result?.ok !== true) throw new Error('Invalid cancel acknowledgment');
        lobby.forgetChallenge('outgoing', id);
      }, id);
  }
  function accept(id: number) {
    void act('accept', () => api.post<{ game_id: number }>(`/api/challenges/${id}/accept`),
      (result) => {
        if (!Number.isSafeInteger(result?.game_id) || result.game_id <= 0) {
          throw new Error('Invalid accepted game ID');
        }
        lobby.forgetChallenge('incoming', id);
        onChallengeAccepted(result.game_id);
      }, id);
  }
  function decline(id: number) {
    void act('decline', () => api.post<{ ok: boolean }>(`/api/challenges/${id}/decline`),
      (result) => {
        if (result?.ok !== true) throw new Error('Invalid decline acknowledgment');
        lobby.forgetChallenge('incoming', id);
      }, id);
  }

  return (
    <div className="space-y-4">
      {lobby.challengesStatus === 'error' && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-move-mistake/40 bg-move-mistake/5 p-3 text-sm text-chesscom-800 dark:text-chesscom-100">
          <span>{t('challenge.loadError', {
            defaultValue: 'Could not refresh challenges. Any available invitations remain visible.',
          })}</span>
          <button type="button" className="btn-secondary min-h-11 shrink-0 text-xs"
            onClick={() => { void lobby.refreshChallenges(); }}>
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            {t('challenge.retryChallenges', { defaultValue: 'Retry loading challenges' })}
          </button>
        </div>
      )}
      {notice && (
        <div role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-md border px-3 py-2 text-sm ${notice.kind === 'error'
            ? 'border-move-mistake/40 bg-move-mistake/5 text-chesscom-800 dark:text-chesscom-100'
            : notice.kind === 'unavailable'
              ? 'border-amber-500/40 bg-amber-500/10 text-chesscom-800 dark:text-chesscom-100'
              : 'border-board-dark/30 bg-board-dark/5 text-chesscom-800 dark:text-chesscom-100'}`}>
          {notice.kind === 'unavailable'
            ? t('challenge.noLongerAvailable', { defaultValue: 'This invitation has expired or is no longer available.' })
            : t(`challenge.${notice.kind}.${notice.action}`, { defaultValue: CHALLENGE_FEEDBACK[notice.kind][notice.action] })}
        </div>
      )}
      {lobby.incoming.length > 0 && (
        <div className="card overflow-hidden">
          <div className="section-header">
            <div className="section-icon bg-accent-500/15 text-accent-600"><Swords className="h-4 w-4" /></div>
            <div><div className="section-title">{t('challenge.incomingList')}</div></div>
          </div>
          <div className="divide-y divide-ink-100 dark:divide-ink-700">
            {lobby.incoming.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="text-2xl">{c.from.avatar_emoji}</span>
                <div className="flex-1 min-w-0">
                  <div className="truncate font-medium">{c.from.display_name}</div>
                  <div className="text-xs text-ink-500">{t(`play.${c.color}`)} · {t(`play.tc.${c.time_control}`)}</div>
                </div>
                <button type="button" onClick={() => decline(c.id)} disabled={busy !== null}
                  aria-label={t('challenge.decline')} title={t('challenge.decline')}
                  className="btn-ghost min-h-11 min-w-11 p-2"><X className="h-4 w-4" /></button>
                <button type="button" onClick={() => accept(c.id)} disabled={busy !== null}
                  className="btn-primary min-h-11 text-xs"><Check className="h-4 w-4" />{t('challenge.accept')}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {lobby.outgoing.length > 0 && (
        <div className="card overflow-hidden">
          <div className="section-header">
            <div className="section-icon bg-amber-500/15 text-amber-600"><Loader2 className="h-4 w-4 animate-spin" /></div>
            <div><div className="section-title">{t('challenge.waiting')}</div></div>
          </div>
          <div className="divide-y divide-ink-100 dark:divide-ink-700">
            {lobby.outgoing.map((c) => (
              <div key={c.id} className="flex items-center gap-3 p-3 text-sm">
                <span className="text-2xl">{c.to.avatar_emoji}</span>
                <div className="flex-1 min-w-0">
                  <div className="truncate font-medium">{c.to.display_name}</div>
                  <div className="text-xs text-ink-500">{t(`play.${c.color}`)} · {t(`play.tc.${c.time_control}`)}</div>
                </div>
                <button type="button" onClick={() => cancel(c.id)} disabled={busy !== null}
                  className="btn-secondary min-h-11 text-xs">{t('common.cancel')}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-purple-500/15 text-purple-600"><UsersIcon className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('challenge.players')}</div>
            <div className="section-desc">{t('challenge.playersDesc')}</div>
          </div>
        </div>
        <div className="space-y-3 p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="label mb-1">{t('play.color')}</div>
              <div className="grid grid-cols-3 gap-1">
                {(['white','random','black'] as const).map((c) => (
                  <button key={c} type="button" disabled={busy !== null} aria-pressed={color === c}
                    onClick={() => { setColor(c); setNotice(null); }} className={`btn min-h-11 text-xs ${color === c ? 'btn-primary' : 'btn-secondary'}`}>{t(`play.${c}`)}</button>
                ))}
              </div>
            </div>
            <div>
              <div className="label mb-1">{t('play.timeControl')}</div>
              <select className="input min-h-11" value={tc} disabled={busy !== null}
                onChange={(e) => { setTc(e.target.value as typeof TIME_CONTROLS[number]); setNotice(null); }}>
                {TIME_CONTROLS.map((tt) => <option key={tt} value={tt}>{t(`play.tc.${tt}`)}</option>)}
              </select>
            </div>
          </div>
          {lobby.usersStatus === 'error' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-move-mistake/40 bg-move-mistake/5 p-3 text-sm text-chesscom-800 dark:text-chesscom-100">
              <span>{users.length > 0
                ? t('challenge.playersError', { defaultValue: 'Could not load players. Showing the last loaded list.' })
                : t('challenge.playersErrorEmpty', { defaultValue: 'Could not load players. Check your connection and try again.' })}
              </span>
              <button type="button" className="btn-secondary min-h-11 shrink-0 text-xs"
                onClick={() => { void lobby.refreshUsers(); }}>
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
                {t('challenge.retryPlayers', { defaultValue: 'Retry loading players' })}
              </button>
            </div>
          )}
          {users.length === 0 && lobby.usersStatus === 'loading' ? (
            <div role="status" className="flex items-center justify-center gap-2 rounded-xl bg-ink-100 p-4 text-center text-sm text-ink-500 dark:bg-ink-800">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              {t('challenge.loadingPlayers', { defaultValue: 'Loading players…' })}
            </div>
          ) : users.length === 0 && lobby.usersStatus === 'ready' ? (
            <div className="rounded-xl bg-ink-100 p-4 text-center text-sm text-ink-500 dark:bg-ink-800">
              {t('challenge.noPlayers')}
            </div>
          ) : users.length > 0 ? (
            <div className="max-h-72 space-y-1 overflow-auto">
              {users.map((u) => (
                <button key={u.id} type="button" disabled={busy !== null} aria-pressed={target === u.id}
                  onClick={() => { setTarget(u.id); setNotice(null); }}
                  className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors
                    ${target === u.id ? 'bg-chesscom-900 text-white dark:bg-chesscom-100 dark:text-chesscom-900' : 'hover:bg-chesscom-100 dark:hover:bg-chesscom-800'}`}>
                  <span className="text-xl">{u.avatar_emoji}</span>
                  <div className="flex-1">
                    <div className="text-sm font-medium">{u.display_name}</div>
                    <div className="text-xs opacity-70">@{u.username}</div>
                  </div>
                  <span role="img" className={`h-2.5 w-2.5 rounded-full ${lobby.presenceReady && lobby.online.has(u.id) ? 'bg-green-500' : 'bg-chesscom-400/60'}`}
                    aria-label={lobby.presenceReady ? (lobby.online.has(u.id) ? 'online' : 'offline') : t('challenge.presenceUnavailable', { defaultValue: 'Live status unavailable' })}
                    title={lobby.presenceReady ? (lobby.online.has(u.id) ? 'online' : 'offline') : t('challenge.presenceUnavailable', { defaultValue: 'Live status unavailable' })} />
                </button>
              ))}
            </div>
          ) : null}
          <button type="button" onClick={sendChallenge} disabled={!target || busy !== null} className="btn-primary min-h-11 w-full">
            {busy === 'send' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Swords className="h-4 w-4" />}
            {t('challenge.send')}
          </button>
        </div>
      </div>

      {void user}
    </div>
  );
}

function ClockBar({ timeMs, active, label, timed, waiting }: { timeMs: number; active: boolean; label: string; timed: boolean; waiting: boolean }) {
  const { t } = useTranslation();
  // Under 30s the clock is the thing you need to read at a glance, so it grows
  // and the row grows with it; under 10s it also goes red and pulses. Only for
  // the side actually on the clock — a big number on the idle side is noise.
  const urgent = timed && !waiting && active && timeMs > 0 && timeMs <= 30_000;
  const critical = timed && !waiting && active && timeMs > 0 && timeMs < 10_000;
  const clockText = waiting ? '—' : timed ? fmtClock(timeMs) : t('play.tc.untimed', { defaultValue: 'Untimed' });
  return (
    <div className={`flex min-w-0 items-center justify-between gap-3 rounded-md px-3 sm:px-4 transition-colors
      ${urgent ? 'py-2.5' : 'py-2'}
      ${active
        ? (critical ? 'bg-bad text-white animate-pulse-soft' : 'bg-green-500 text-white')
        : 'bg-chesscom-100 text-chesscom-500 dark:bg-chesscom-800 dark:text-chesscom-300'}`}>
      <span className="min-w-0 truncate text-xs font-semibold uppercase tracking-wide" title={label}>{label}</span>
      <span
        role={timed && !waiting ? 'timer' : 'status'}
        aria-label={`${label}: ${clockText}`}
        className={`shrink-0 font-mono font-bold tabular-nums ${urgent ? 'text-2xl leading-none tracking-tight sm:text-3xl' : 'text-lg'}`}
        aria-live="off"
      >
        {clockText}
      </span>
    </div>
  );
}

function MovesList({ moves, startFen }: { moves: Move[]; startFen?: string }) {
  const rows = buildMovePairs(moves, startFen);
  if (rows.length === 0) return <div className="text-sm text-chesscom-400">—</div>;
  return (
    <div className="grid grid-cols-[auto,1fr,1fr] gap-x-3 gap-y-1 text-sm">
      {/* `data-ply` is a stable hook for the browser tests, which need to count
          what is really on the board rather than scrape SAN out of the DOM. */}
      {rows.flatMap((r) => [
        <span key={`n${r.num}`} className="text-chesscom-400">{r.num}.</span>,
        <span key={`w${r.num}`} data-ply={r.white?.ply}>{r.white?.san ?? ''}{r.white?.classification && <ClsGlyph c={r.white.classification} />}</span>,
        <span key={`b${r.num}`} data-ply={r.black?.ply}>{r.black?.san ?? ''}{r.black?.classification && <ClsGlyph c={r.black.classification} />}</span>,
      ])}
    </div>
  );
}

function ClsGlyph({ c }: { c: Classification }) {
  const map: Record<Classification, string> = {
    brilliant: '!!', great: '!', best: '★', excellent: '✓', good: '·', book: '📖',
    forced: '🔒', inaccuracy: '?!', mistake: '?', blunder: '??', miss: '✗',
  };
  const color: Record<Classification, string> = {
    brilliant: 'text-move-brilliant', great: 'text-move-great', best: 'text-move-best',
    excellent: 'text-move-excellent', good: 'text-move-good', book: 'text-move-book',
    forced: 'text-move-forced', inaccuracy: 'text-move-inaccuracy',
    mistake: 'text-move-mistake', blunder: 'text-move-blunder', miss: 'text-move-miss',
  };
  return <span className={`ml-1 text-[11px] font-bold ${color[c]}`}>{map[c]}</span>;
}
