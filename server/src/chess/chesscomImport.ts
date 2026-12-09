// Chess.com games → `games` rows. Shared by the "Import" button and any other
// caller that needs chess.com games deduped and labelled identically.

import { db } from '../db.js';
import { fetchRecentGames, type ChessComGame } from './chesscom.js';
import { completedPublicPgn, type ImportPermit } from './importPermit.js';
import { prepareOpeningReplay,persistOpeningPrefix,type PreparedOpening } from './openingExposure.js';
import { importOpeningMetadata, prepareImportedOpeningEnrichment } from './importOpening.js';

export async function importChessComGames(userId: number, username: string, limit: number,permit?:ImportPermit,onCommit?:()=>void): Promise<{ imported: number; total: number; skipped: number; duplicates: number; enriched: number }> {
  const games = await fetchRecentGames(username, limit,permit);
  // Imported chess.com games are NEVER rated in Patzer's pool — they have their
  // own chess.com rating that lives there. Only PvP games inside Patzer count.
  const stmt = db.prepare(`
    INSERT INTO games (user_id, source, external_id, pgn, white, black, result, time_control, time_class, end_time, user_color, rated, eco, opening_name)
    VALUES (?, 'chesscom', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(user_id, source, external_id) DO NOTHING
  `);
  const enrichOpening = prepareImportedOpeningEnrichment(db);
  // Validate PGNs before taking SQLite's writer lock. Only the short insert
  // phase belongs inside the all-or-nothing transaction.
  const rows: ImportRow[] = [];
  for (const game of games) {
    const row = validImportRow(game, username);
    if (row && (!permit||permit.completedOnly===false||completedPublicPgn(row.pgn,row.userColor,row.result))) rows.push(row);
  }
  const skipped = games.length - rows.length;

  // A linked account can be edited while an upstream archive is downloading.
  // Check again *inside* the write transaction, so stale in-flight results
  // cannot be attributed to the newly linked username. A failed insert rolls
  // back the whole manual/auto-sync batch instead of leaving partial claims.
  return db.transaction(() => {
    permit?.assert();
    const linked = db.prepare('SELECT chesscom_username AS username FROM profiles WHERE user_id = ?')
      .get(userId) as { username: string | null } | undefined;
    if (linked?.username?.toLowerCase() !== username.toLowerCase()) throw new Error('linked_account_changed');
    let imported = 0;
    let duplicates = 0;
    let enriched = 0;
    for (const row of rows) {
      const r = stmt.run(userId, row.url, row.pgn, row.white, row.black, row.result,
        row.timeControl, row.timeClass, row.endTime, row.userColor, row.eco, row.openingName);
      if (r.changes > 0) {
        imported++;
        persistOpeningPrefix(db,Number(r.lastInsertRowid),userId,row.openingProof);
      }
      else {
        duplicates++;
        if (enrichOpening(userId, 'chesscom', row.url, row.pgn, {eco: row.eco, openingName: row.openingName})) enriched++;
      }
    }
    permit?.assert();
    onCommit?.();
    return { imported, total: games.length, skipped, duplicates, enriched };
  }).immediate();
}


interface ImportRow {
  url: string;
  pgn: string;
  white: string;
  black: string;
  result: 'win' | 'draw' | 'loss' | null;
  timeControl: string | null;
  timeClass: string | null;
  endTime: string;
  userColor: 'white' | 'black';
  eco: string | null;
  openingName: string | null;
  openingProof: PreparedOpening|null;
}

function validImportRow(game: ChessComGame, username: string): ImportRow | null {
  // Public Chess.com data is not runtime-typed and an archive might contain
  // malformed or unrelated games. Validate each record before any SQL write.
  if (!game || game.rules !== 'chess' || typeof game.url !== 'string' ||
      typeof game.pgn !== 'string' || !game.pgn.trim() || game.pgn.length > 1_000_000 ||
      !Number.isFinite(game.end_time) ||
      typeof game.white?.username !== 'string' || !game.white.username ||
      typeof game.black?.username !== 'string' || !game.black.username) return null;
  let openingProof:PreparedOpening|null;
  try {
    const url = new URL(game.url);
    if (url.protocol !== 'https:' || url.host !== 'www.chess.com' || url.username || url.password) return null;
    // Never store corrupt PGNs: later analysis/review assumes legal chess.
    openingProof=prepareOpeningReplay(game.pgn).proof;
  } catch { return null; }
  const endDate = new Date(game.end_time * 1000);
  if (!Number.isFinite(endDate.getTime())) return null;
  const lc = username.toLowerCase();
  const isWhite=game.white.username.toLowerCase()===lc;
  const isBlack=game.black.username.toLowerCase()===lc;
  const userColor=isWhite===isBlack?null:isWhite?'white':'black';
  if (!userColor) return null;

  const outcome = userColor === 'white' ? game.white.result : game.black.result;
  let result: ImportRow['result'] = null;
  if (outcome === 'win') result = 'win';
  else if (['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(outcome)) result = 'draw';
  else if (['checkmated', 'resigned', 'timeout', 'abandoned', 'lose', 'kingofthehill',
    'threecheck', 'bughousepartnerlose'].includes(outcome)) result = 'loss';
  // Unknown Chess.com outcomes are retained with result=NULL rather than
  // silently being counted as losses in lifetime win/loss statistics.
  return {
    url: game.url, pgn: game.pgn, white: game.white.username, black: game.black.username,
    result, timeControl: typeof game.time_control === 'string' ? game.time_control : null,
    timeClass: ['bullet', 'blitz', 'rapid', 'daily'].includes(game.time_class) ? game.time_class : null,
    endTime: endDate.toISOString(), userColor,
    openingProof,
    ...importOpeningMetadata(game.pgn),
  };
}
