import { randomUUID } from 'node:crypto';
import { Chess } from 'chess.js';
import { db } from '../db.js';

// A bot game in progress.
//
// Until v7.14.0 a game against the engine existed only inside the WebSocket
// handler's closure, so closing the tab — or a phone freezing the browser while
// you answered a message — destroyed it outright. Nothing was written down
// until the game ended. Now every move snapshots the game here and
// reconnecting replays it.
//
// PvP already survived this way against its `games` row. Bot games get their
// own table instead, because a half-played position has no business in `games`:
// those rows are finished games and feed the game list, Insights, ratings and
// the analysis pipeline.

export interface LiveBotLease {
  game_uid: string;
  controller_token: string;
  state_revision: number;
}
export interface LiveBotRow {
  game_uid: string | null;
  controller_token: string | null;
  state_revision: number;
  difficulty: string;
  user_color: 'white' | 'black';
  time_control: string;
  pgn: string;
  white_time_ms: number | null;
  black_time_ms: number | null;
  last_move_at: string;
  updated_at: string;
}

export interface LiveBotSnapshot {
  user_id: number;
  difficulty: string;
  user_color: 'white' | 'black';
  /** The preset key ('blitz', 'untimed', …), not a "600+0" string. */
  tcKey: string;
  pgn: string;
  whiteTimeMs: number;
  blackTimeMs: number;
  lastMoveAt: number;
}

/** What the client needs to offer "resume" — never the PGN itself. */
export interface Resumable {
  difficulty: string;
  user_color: 'white' | 'black';
  time_control: string;
  ply: number;
  finalization_pending?: boolean;
  updated_at: string;
}

function assertExpected(userId: number, expected: LiveBotRow | null): void {
  const current = loadLiveBotGame(userId);
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('bot_state_changed');
}

/** Explicit start replaces a snapshot; resume adopts its stable game identity.
 * Both check the row observed before asynchronous engine startup. */
export function persistLiveBotGame(snap: LiveBotSnapshot, expected?: LiveBotRow | null, resume = false): LiveBotLease {
  return db.transaction(() => {
    if (expected !== undefined) assertExpected(snap.user_id, expected);
    if (resume && !expected) throw new Error('bot_state_changed');
    const lease = {
      game_uid: resume && expected?.game_uid ? expected.game_uid : 'local-' + randomUUID(),
      controller_token: randomUUID(),
      state_revision: 0,
    };
    db.prepare(`
      INSERT INTO live_bot_games (user_id, difficulty, user_color, time_control, pgn,
          white_time_ms, black_time_ms, last_move_at, updated_at, game_uid, controller_token, state_revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        difficulty=excluded.difficulty, user_color=excluded.user_color, time_control=excluded.time_control,
        pgn=excluded.pgn, white_time_ms=excluded.white_time_ms, black_time_ms=excluded.black_time_ms,
        last_move_at=excluded.last_move_at, updated_at=excluded.updated_at,
        game_uid=excluded.game_uid, controller_token=excluded.controller_token, state_revision=excluded.state_revision
    `).run(snap.user_id, snap.difficulty, snap.user_color, snap.tcKey, snap.pgn,
      snap.whiteTimeMs, snap.blackTimeMs, new Date(snap.lastMoveAt).toISOString(),
      new Date().toISOString(), lease.game_uid, lease.controller_token, lease.state_revision);
    return lease;
  }).immediate();
}

export function isLiveBotController(userId: number, lease: LiveBotLease): boolean {
  return !!db.prepare(`SELECT 1 FROM live_bot_games WHERE user_id=? AND game_uid=?
    AND controller_token=? AND state_revision=?`).get(userId, lease.game_uid, lease.controller_token, lease.state_revision);
}

/** Move writes cannot recreate a discarded snapshot or overwrite a new controller. */
export function updateLiveBotGame(snap: LiveBotSnapshot, lease: LiveBotLease): LiveBotLease {
  const r = db.prepare(`UPDATE live_bot_games SET pgn=?, white_time_ms=?, black_time_ms=?,
    last_move_at=?, updated_at=?, state_revision=state_revision+1
    WHERE user_id=? AND game_uid=? AND controller_token=? AND state_revision=?`)
    .run(snap.pgn, snap.whiteTimeMs, snap.blackTimeMs, new Date(snap.lastMoveAt).toISOString(),
      new Date().toISOString(), snap.user_id, lease.game_uid, lease.controller_token, lease.state_revision);
  if (r.changes !== 1) throw new Error('bot_state_changed');
  return { ...lease, state_revision: lease.state_revision + 1 };
}

/** The receipt insert and exact snapshot deletion commit together. */
export function finalizeLiveBotGame(userId: number, lease: LiveBotLease, insert: (externalId: string) => number): number {
  return db.transaction(() => {
    if (!isLiveBotController(userId, lease)) throw new Error('bot_state_changed');
    const id = insert(lease.game_uid);
    const removed = db.prepare(`DELETE FROM live_bot_games WHERE user_id=? AND game_uid=?
      AND controller_token=? AND state_revision=?`).run(userId, lease.game_uid, lease.controller_token, lease.state_revision);
    if (removed.changes !== 1) throw new Error('bot_state_changed');
    return id;
  }).immediate();
}

/** Whether the saved snapshot was successfully cleared. Callers that promise
 * deletion to the player must not silently acknowledge a failed disk write. */
export function clearLiveBotGame(userId: number): boolean {
  try {
    db.prepare(`DELETE FROM live_bot_games WHERE user_id = ?`).run(userId);
    return true;
  } catch (err) {
    console.warn('[live-bot] clear failed', err);
    return false;
  }
}

export function loadLiveBotGame(userId: number): LiveBotRow | null {
  const row = db.prepare(`SELECT game_uid, controller_token, state_revision, difficulty, user_color, time_control, pgn,
                                 white_time_ms, black_time_ms, last_move_at, updated_at
                          FROM live_bot_games WHERE user_id = ?`).get(userId) as LiveBotRow | undefined;
  return row ?? null;
}

/**
 * Summarise a stored game for the "you have a game waiting" card. A row whose
 * PGN no longer loads is not offered. A terminal position is offered for
 * recovery so a failed finalization cannot lose a completed game.
 */
export function resumableSummary(row: LiveBotRow | null): Resumable | null {
  if (!row) return null;
  let ply = 0;
  let terminal = false;
  try {
    const probe = new Chess();
    if (row.pgn.trim()) probe.loadPgn(row.pgn, { strict: false });
    terminal = probe.isGameOver();
    ply = probe.history().length;
  } catch {
    return null;
  }
  return {
    difficulty: row.difficulty,
    user_color: row.user_color,
    time_control: row.time_control,
    ply,
    ...(terminal ? { finalization_pending: true } : {}),
    updated_at: row.updated_at,
  };
}
