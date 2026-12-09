import { recordedTermination } from './recordedTermination.js';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { Chess } from 'chess.js';
import { startFenOf } from './startFen.js';
import type { AnalysisResult, AnalyzedMove } from '../types.js';
import { evidenceDigest, persistPersonalSummary, type PersonalEvidenceInput } from './personalAnalysisSummary.js';
import { USER_ANALYSIS_COLUMNS } from './currentUserAnalysis.js';
import { SCORING_VERSION } from './classifier.js';
import {
  parseAnalysisPayload, validateAnalysisPayload, type AnalysisPayloadRow,
} from './analysisEvidence.js';

/** Database snapshot of every game field that can affect chess evidence or the
 * player-relative performance estimate. Bookmark, notes and clock changes do
 * not belong here. The revision is incremented by a SQLite trigger, including
 * when the PGN goes A -> B -> A during an in-flight analysis. */
export interface AnalysisGameSource {
  pgn: string;
  start_fen: string | null;
  user_color: 'white' | 'black' | null;
  result: string | null;
  opponent_rating_before: number | null;
  user_rd_before: number | null;
  source_revision: number;
}

export interface OwnedAnalysisGameSource extends AnalysisGameSource {
  user_id: number;
  analysis_epoch: number;
}

export interface AnalysisProvenance {
  source_hash: string | null;
  source_revision: number | null;
}

export interface AnalysisStamp {
  source_hash: string;
  source_revision: number;
  analysis_generation: number;
  scoring_version: number;
}

export interface StoredAnalysisRow extends AnalysisPayloadRow, AnalysisProvenance {
  analysis_generation: number | null;
  scoring_version: number;
}

export type AnalysisEvidenceIssue = 'analysis_scoring_stale' | 'analysis_source_stale'
  | 'analysis_game_mismatch' | 'analysis_malformed';

export type AnalysisAdmission =
  | { status: 'missing' }
  | { status: 'unverified' | 'stale' | 'invalid'; reason: AnalysisEvidenceIssue }
  | { status: 'valid'; analysis: AnalysisResult; stamp: AnalysisStamp; legacyActorCorrected: boolean };

export type AnalysisPersistence =
  | { status: 'saved'; stamp: AnalysisStamp; analysis: AnalysisResult }
  | { status: 'stale' | 'invalid' };

// Rule-derived final coverage may omit a search only when the original
// PGN actually records a claimable draw. FEN alone cannot prove repetition.
function provenanceMatchesSource(chess: Chess, result: AnalysisResult): boolean {
  const p=result.engine_provenance;
  if(!p)return true;
  const automatic=p.positions.some(x=>x.kind==='automatic_draw');
  const claimed=p.positions.some(x=>x.kind==='claimed_draw');
  if(!automatic&&!claimed&&p.version!==4)return true;
  try {
    const termination=recordedTermination(chess);
    if((automatic||p.version===4)&&!termination.valid)return false;
    if(automatic&&(!termination.automatic||termination.automatic==='insufficient_material'))return false;
    if(p.version===4&&termination.automatic&&termination.automatic!=='insufficient_material'&&!automatic)return false;
    if(claimed)return chess.getHeaders().Result==='1/2-1/2'&&(chess.isThreefoldRepetition()||chess.isDrawByFiftyMoves());
    return true;
  }catch{return false;}
}

/** A reproducible, metadata-independent source fingerprint. The starting FEN
 * (including side-to-move and move counters), entire legal UCI line and all
 * scoring inputs are part of the key. A different seven-ply line cannot match
 * another seven-ply line. Do NOT incorporate the revision into the digest:
 * store it separately, so the ABA safety check cannot be bypassed by a match. */
// Reuse the single legally loaded trajectory for source identity and exact
// move matching. chess.js verbose history includes canonical before/after
// FENs (including counters); no second loadPgn or SAN replay is needed.
function loadSourceTrajectory(pgn: string) {
  if (typeof pgn !== 'string' || pgn.length > 256_000) return null;
  const chess = new Chess();
  chess.loadPgn(pgn, { strict: false });
  const history = chess.history({ verbose: true });
  if (history.length > 2048) return null;
  return { chess, history, start: new Chess(startFenOf(chess)).fen() };
}
type Trajectory = NonNullable<ReturnType<typeof loadSourceTrajectory>>;

function trajectoryHash(source: AnalysisGameSource, trajectory: Trajectory): string | null {
  if (!Number.isSafeInteger(source.source_revision) || source.source_revision < 0) return null;
  if (source.start_fen !== null && new Chess(source.start_fen).fen() !== trajectory.start) return null;
  return createHash('sha256').update(JSON.stringify([
    'patzer-analysis-source-v1', trajectory.start, trajectory.history.map(m => m.lan),
    trajectory.chess.getHeaders().Result ?? null, source.user_color,
    source.result, source.opponent_rating_before, source.user_rd_before,
  ])).digest('hex');
}

export function analysisSourceHash(source: AnalysisGameSource): string | null {
  try {
    const trajectory = loadSourceTrajectory(source.pgn);
    return trajectory ? trajectoryHash(source, trajectory) : null;
  } catch { return null; }
}

function matchesTrajectory(trajectory: Trajectory, moves: readonly AnalyzedMove[]): boolean {
  if (!Array.isArray(moves) || trajectory.history.length !== moves.length
    || (trajectory.history.length > 0 && trajectory.history[0]!.before !== trajectory.start)) return false;
  return trajectory.history.every((actual, i) => {
    const move = moves[i];
    return !!move && move.ply === i + 1 && move.san === actual.san
      && move.uci === actual.lan && move.fen_before === actual.before && move.fen_after === actual.after;
  });
}

/** Exact PGN evidence includes the actor, full FEN and stable ply identity. */
export function analysisMovesMatchPgn(pgn: string, moves: readonly AnalyzedMove[]): boolean {
  try {
    const trajectory = loadSourceTrajectory(pgn);
    return !!trajectory && matchesTrajectory(trajectory, moves);
  } catch { return false; }
}

export function analysisMatchesGame(
  game: AnalysisGameSource,
  analysis: AnalysisProvenance & { moves_json: string },
): boolean {
  try {
    const trajectory=loadSourceTrajectory(game.pgn);
    const hash=trajectory ? trajectoryHash(game,trajectory) : null;
    return !!trajectory && !!hash && analysis.source_hash===hash
      && analysis.source_revision===game.source_revision
      && matchesTrajectory(trajectory,JSON.parse(analysis.moves_json) as AnalyzedMove[]);
  } catch { return false; }
}

/** A provenance check by itself cannot attest scores or independent summary
 * JSON. Use this gate for consumers of persisted evidence. */
export function admitStoredAnalysis(
  game: AnalysisGameSource & {analysis_epoch:number}, row: StoredAnalysisRow | undefined | null,
): AnalysisAdmission {
  if (!row) return { status: 'missing' };
  if (row.source_hash == null || row.source_revision == null
    || row.analysis_generation == null || row.analysis_generation === 0) {
    return { status: 'unverified', reason: 'analysis_source_stale' };
  }
  if (!Number.isSafeInteger(game.analysis_epoch) || game.analysis_epoch < (row.analysis_generation ?? 1))
    return {status:'invalid',reason:'analysis_malformed'};
  if (!Number.isSafeInteger(row.analysis_generation) || row.analysis_generation < 1
    || !Number.isSafeInteger(row.source_revision) || row.source_revision < 0
    || !Number.isSafeInteger(row.scoring_version)) {
    return { status: 'invalid', reason: 'analysis_malformed' };
  }
  if (row.scoring_version !== SCORING_VERSION) {
    return { status: 'stale', reason: 'analysis_scoring_stale' };
  }
  let trajectory: Trajectory | null;
  let hash: string | null;
  try {
    trajectory = loadSourceTrajectory(game.pgn);
    hash = trajectory ? trajectoryHash(game, trajectory) : null;
  } catch {
    return { status: 'stale', reason: 'analysis_source_stale' };
  }
  if (!trajectory || !hash || row.source_hash !== hash || row.source_revision !== game.source_revision) {
    return { status: 'stale', reason: 'analysis_source_stale' };
  }
  try {
    const payload = parseAnalysisPayload(row);
    const analysis = validateAnalysisPayload(payload, row.scoring_version,trajectory.history);
    if (!analysis) return { status: 'invalid', reason: 'analysis_malformed' };
    if (!matchesTrajectory(trajectory, analysis.moves) || !provenanceMatchesSource(trajectory.chess, analysis)) {
      return { status: 'invalid', reason: 'analysis_game_mismatch' };
    }
    return {
      status: 'valid', analysis, legacyActorCorrected: analysis !== payload,
      stamp: { source_hash: hash, source_revision: row.source_revision,
        analysis_generation: row.analysis_generation, scoring_version: row.scoring_version },
    };
  } catch {
    return { status: 'invalid', reason: 'analysis_malformed' };
  }
}

/** A short read transaction makes both SELECTs observe one SQLite snapshot,
 * including when another process replaces a game's evidence between reads.
 * Do not hold this transaction during PGN replay or engine work. */
export function loadAnalysisSnapshot(database: Database.Database, gameId: number, userId: number) {
  return database.transaction(() => {
    const game = database.prepare('SELECT * FROM games WHERE id = ? AND user_id = ?')
      .get(gameId, userId) as (OwnedAnalysisGameSource & { id: number }) | undefined;
    if (!game) return undefined;
    const analysis = database.prepare('SELECT * FROM analyses WHERE game_id = ?')
      .get(gameId) as StoredAnalysisRow | undefined;
    return { game, analysis };
  })();
}

export function loadAnalysisGameSource(database: Database.Database, gameId: number): OwnedAnalysisGameSource | undefined {
  return database.prepare(`SELECT user_id, pgn, start_fen, user_color, result,
    opponent_rating_before, user_rd_before, source_revision, analysis_epoch FROM games WHERE id = ?`)
    .get(gameId) as OwnedAnalysisGameSource | undefined;
}

/** One atomic SQLite INSERT..SELECT/UPSERT; never persist an engine result if
 * another process changed the game after we captured its source. Using only a
 * preflight SELECT would introduce a TOCTOU race. The trigger revision handles
 * A -> B -> A changes; source fields are checked again as a defensive CAS. */
export function persistAnalysisIfFresh(
  database: Database.Database,
  gameId: number,
  result: AnalysisResult,
  source: OwnedAnalysisGameSource,
  scoringVersion: number,
): boolean {
  return persistAnalysisSnapshotIfFresh(database, gameId, result, source, scoringVersion).status === 'saved';
}

/** Return the exact generation committed by this write. A post-commit SELECT
 * could observe a different writer's generation and mislabel this result. */
export function persistAnalysisSnapshotIfFresh(
  database: Database.Database,
  gameId: number,
  result: AnalysisResult,
  source: OwnedAnalysisGameSource,
  scoringVersion: number,
): AnalysisPersistence {
  let trajectory: Trajectory | null;
  let hash: string | null;
  try {
    trajectory = loadSourceTrajectory(source.pgn);
    hash = trajectory ? trajectoryHash(source, trajectory) : null;
  } catch { return { status: 'invalid' }; }
  const validated = validateAnalysisPayload(result, scoringVersion,trajectory?.history);
  if (!Number.isSafeInteger(source.user_id) || source.user_id < 1
    || !Number.isSafeInteger(source.analysis_epoch) || source.analysis_epoch<0 || source.analysis_epoch>=Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(scoringVersion) || scoringVersion < 1
    || !trajectory || !hash || !validated || !matchesTrajectory(trajectory, validated.moves)
    || !provenanceMatchesSource(trajectory.chess, validated)) return { status: 'invalid' };
  const moves_json=JSON.stringify(validated.moves);
  const key_moments_json=JSON.stringify(validated.key_moments);
  const phase_split_json=validated.phase_split?JSON.stringify(validated.phase_split):null;
  const engine_provenance_json=validated.engine_provenance?JSON.stringify(validated.engine_provenance):null;
  const mismatch = new Error('analysis_write_mismatch');
  try { return database.transaction(() => {
    const updated = database.prepare(`
      INSERT INTO analyses (game_id, depth, accuracy_white, accuracy_black,
        estimated_elo_white, estimated_elo_black,
        performance_white, performance_black, opening_eco, opening_name,
        key_moments_json, phase_split_json, moves_json, scoring_version,
        source_hash, source_revision, engine_provenance_json, analysis_generation)
      SELECT g.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, MAX(1,g.analysis_epoch+1)
        FROM games g
       WHERE g.id = ? AND g.user_id = ? AND g.source_revision = ? AND g.analysis_epoch = ?
         AND g.pgn IS ? AND g.start_fen IS ? AND g.user_color IS ?
         AND g.result IS ? AND g.opponent_rating_before IS ? AND g.user_rd_before IS ?
      ON CONFLICT(game_id) DO UPDATE SET
        depth = excluded.depth,
        accuracy_white = excluded.accuracy_white, accuracy_black = excluded.accuracy_black,
        estimated_elo_white = excluded.estimated_elo_white, estimated_elo_black = excluded.estimated_elo_black,
        performance_white = excluded.performance_white, performance_black = excluded.performance_black,
        opening_eco = excluded.opening_eco, opening_name = excluded.opening_name,
        key_moments_json = excluded.key_moments_json, phase_split_json = excluded.phase_split_json,
        moves_json = excluded.moves_json, scoring_version = excluded.scoring_version,
        source_hash = excluded.source_hash, source_revision = excluded.source_revision,
        engine_provenance_json = excluded.engine_provenance_json,
        analysis_generation = MAX(analyses.analysis_generation + 1,excluded.analysis_generation),
        prose_json = NULL, prose_version = 0, prose_lang = NULL, prose_audience = NULL,
        created_at = datetime('now')
      RETURNING source_hash, source_revision, analysis_generation, scoring_version
    `).get(
      validated.depth, validated.accuracy_white, validated.accuracy_black,
      validated.estimated_elo_white, validated.estimated_elo_black,
      validated.performance_white, validated.performance_black,
      validated.opening_eco, validated.opening_name,
      key_moments_json,phase_split_json,moves_json,scoringVersion,hash,source.source_revision,engine_provenance_json,
      gameId, source.user_id, source.source_revision, source.analysis_epoch, source.pgn, source.start_fen,
      source.user_color, source.result, source.opponent_rating_before, source.user_rd_before,
    ) as AnalysisStamp | undefined;
    if (!updated) return { status: 'stale' } as const;
    // Opening fields in games are display metadata, never inputs to source_hash.
    if (validated.opening_eco || validated.opening_name) {
      database.prepare('UPDATE games SET eco = ?, opening_name = ? WHERE id = ?')
        .run(validated.opening_eco, validated.opening_name, gameId);
    }
    const expected:PersonalEvidenceInput={
      game_id:gameId,evidence_owner_id:source.user_id,pgn:source.pgn,start_fen:source.start_fen,
      user_color:source.user_color,result:source.result,opponent_rating_before:source.opponent_rating_before,
      user_rd_before:source.user_rd_before,current_source_revision:source.source_revision,
      current_analysis_epoch:Math.max(source.analysis_epoch+1,updated.analysis_generation),...updated,
      depth:validated.depth,accuracy_white:validated.accuracy_white,accuracy_black:validated.accuracy_black,
      estimated_elo_white:validated.estimated_elo_white,estimated_elo_black:validated.estimated_elo_black,
      performance_white:validated.performance_white,performance_black:validated.performance_black,
      opening_eco:validated.opening_eco,opening_name:validated.opening_name,
      key_moments_json,phase_split_json,moves_json,engine_provenance_json,
    };
    persistPersonalSummary(database,expected,validated);
    // RETURNING can precede AFTER triggers. Verify the exact committed evidence
    // before returning it to callers or trusting the derived summary.
    const actual = database.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM games g JOIN analyses a ON a.game_id=g.id WHERE g.id=?`).get(gameId) as PersonalEvidenceInput|undefined;
    const digest = evidenceDigest(expected);
    if (!actual || !digest || evidenceDigest(actual,true)!==digest) throw mismatch;
    return { status: 'saved', stamp: updated, analysis: validated } as const;
  }).immediate(); } catch (error) {
    if (error === mismatch) return { status: 'invalid' };
    throw error;
  }
}
