import type Database from 'better-sqlite3';

// A separate monotonic evidence-write epoch fences even same-generation
// byte mutations and DELETE/reinsert ABA. Prose-only writes are excluded.
export function installAnalysisEpochTriggers(db:Database.Database) {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_analysis_epoch_insert AFTER INSERT ON analyses
    BEGIN UPDATE games SET analysis_epoch=MAX(analysis_epoch+1,NEW.analysis_generation) WHERE id=NEW.game_id; END;
    CREATE TRIGGER IF NOT EXISTS trg_analysis_epoch_delete AFTER DELETE ON analyses
    BEGIN UPDATE games SET analysis_epoch=MAX(analysis_epoch+1,OLD.analysis_generation+1) WHERE id=OLD.game_id; END;
    CREATE TRIGGER IF NOT EXISTS trg_analysis_epoch_update AFTER UPDATE OF
      game_id,depth,accuracy_white,accuracy_black,estimated_elo_white,estimated_elo_black,
      performance_white,performance_black,opening_eco,opening_name,key_moments_json,phase_split_json,
      moves_json,scoring_version,source_hash,source_revision,engine_provenance_json,analysis_generation ON analyses
    WHEN OLD.game_id IS NOT NEW.game_id OR OLD.depth IS NOT NEW.depth
      OR OLD.accuracy_white IS NOT NEW.accuracy_white OR OLD.accuracy_black IS NOT NEW.accuracy_black
      OR OLD.estimated_elo_white IS NOT NEW.estimated_elo_white OR OLD.estimated_elo_black IS NOT NEW.estimated_elo_black
      OR OLD.performance_white IS NOT NEW.performance_white OR OLD.performance_black IS NOT NEW.performance_black
      OR OLD.opening_eco IS NOT NEW.opening_eco OR OLD.opening_name IS NOT NEW.opening_name
      OR OLD.key_moments_json IS NOT NEW.key_moments_json OR OLD.phase_split_json IS NOT NEW.phase_split_json
      OR OLD.moves_json IS NOT NEW.moves_json OR OLD.scoring_version IS NOT NEW.scoring_version
      OR OLD.source_hash IS NOT NEW.source_hash OR OLD.source_revision IS NOT NEW.source_revision
      OR OLD.engine_provenance_json IS NOT NEW.engine_provenance_json OR OLD.analysis_generation IS NOT NEW.analysis_generation
    BEGIN
      UPDATE games SET analysis_epoch=MAX(analysis_epoch+1,OLD.analysis_generation,NEW.analysis_generation)
      WHERE id=OLD.game_id OR id=NEW.game_id;
    END;
  `);
}
