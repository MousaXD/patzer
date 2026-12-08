import { Chess } from 'chess.js';
import { db } from '../db.js';
import type { AnalysisGameSource } from '../chess/analysisSource.js';

type SavedGame = AnalysisGameSource & { source: string; finalized: number };
export function loadBoundedGame(id: number, owner: number): SavedGame | undefined {
  return db.prepare(`SELECT pgn, start_fen, user_color, result, source_revision,
    opponent_rating_before, user_rd_before, source, end_time IS NOT NULL AS finalized FROM games
    WHERE id=? AND user_id=? AND length(CAST(pgn AS BLOB)) <= 256000
    AND result IN ('win','loss','draw')
    AND (start_fen IS NULL OR length(CAST(start_fen AS BLOB)) <= 128)`)
    .get(id, owner) as SavedGame | undefined;
}

export function completedReplay(game: SavedGame) {
  if (!['win','loss','draw'].includes(game.result ?? '')
    || (game.source === 'pvp' && game.finalized !== 1)
    || typeof game.pgn !== 'string' || game.pgn.length > 256_000) return null;
  try {
    const board = new Chess();
    board.loadPgn(game.pgn);
    const result = board.getHeaders().Result;
    if (!result || !['1-0', '0-1', '1/2-1/2'].includes(result)) return null;
    if (board.isCheckmate() && result!==(board.turn()==='w'?'0-1':'1-0')) return null;
    if ((board.isStalemate()||board.isInsufficientMaterial()) && result!=='1/2-1/2') return null;
    if ((result === '1/2-1/2') !== (game.result === 'draw')) return null;
    const color = game.user_color === 'white' || game.user_color === 'black' ? game.user_color : null;
    if (color && game.result !== 'draw' && ((result === '1-0') === (color === 'white')) !== (game.result === 'win')) return null;
    const history = board.history({ verbose: true });
    if (history.length > 2048) return null;
    const initial = history[0]?.before ?? board.fen();
    if (game.start_fen !== null && new Chess(game.start_fen).fen() !== initial) return null;
    return { result, player_color: color, start_fen: initial, total_plies: history.length,
      moves: history.slice(0, 256).map(m => m.lan), moves_truncated: history.length > 256 };
  } catch { return null; }
}
