import type { EngineBackend } from './engine.js';
import type { EngineMultiEval } from './stockfish.js';
import type { LocalEngineIdentity } from '../types.js';
import { reusableLocalIdentity, sameLocalIdentity, type LocalFingerprint } from './localEngineIdentity.js';

// Both ad-hoc scorers send these commands; include them in cache identity.
export const AD_HOC_OPTIONS = { threads: 2, hash_mb: 64, skill_level: null } as const;

export interface AdHocProvenance {
  version: 2;
  position_mode:'fen_only';
  configured_backend: EngineBackend;
  actual_backend: 'local' | 'unknown';
  local: LocalEngineIdentity | null;
  score_perspective: 'white' | 'side_to_move';
  requested_depth: number;
  searches: { requested_multipv: number; depth: number | null; candidate_count: number; kind: 'search' | 'terminal'; rank_one_nodes:number|null; search_limit:EngineMultiEval['search_limit']|null }[];
}

export function adHocProvenance(
  backend: EngineBackend, perspective: AdHocProvenance['score_perspective'],
  depth: number, results: { requested_multipv: number; evaluation: EngineMultiEval | null; terminal?: boolean }[],
): AdHocProvenance {
  // A null evaluation means a rule-derived terminal, not an unobserved
  // engine. Every actual search must report a matching local session.
  const actual = results.flatMap(r => r.evaluation ? [r.evaluation] : []);
  const first = actual[0]?.local_identity;
  const local = first && actual.every(r => sameLocalIdentity(r.local_identity ?? null, first))
    ? structuredClone(first) : null;
  return {
    version: 2, position_mode:'fen_only', configured_backend: backend, actual_backend: local ? 'local' : 'unknown',
    local, score_perspective: perspective, requested_depth: depth,
    searches: results.map(r => ({
      requested_multipv: r.requested_multipv,
      rank_one_nodes:r.terminal?null:r.evaluation?.rank_one_nodes??null,
      search_limit:r.terminal?null:r.evaluation?.search_limit??null,
      depth: r.evaluation?.depth ?? null,
      candidate_count: r.evaluation?.candidates.length ?? 0,
      kind: r.evaluation && !r.terminal ? 'search' : 'terminal',
    })),
  };
}

/** Only cache search results with an observed, matching local identity.
 * No configured-hosted result (including local fallback) is interchangeable. */
export function reusableAdHoc(p: AdHocProvenance, fingerprint: LocalFingerprint | null): boolean {
  return p.configured_backend === 'local' && p.actual_backend === 'local'
    && p.searches.some(s => s.kind === 'search')
    && reusableLocalIdentity(p.local, fingerprint, AD_HOC_OPTIONS, Math.max(...p.searches.map(s => s.requested_multipv)))
    // A partial result remains displayable, but cannot satisfy another
    // request for the full set. Without legal-root cardinality in this
    // descriptor, forced-move positions are deliberately not cached either.
    && p.searches.every(s => s.kind === 'terminal' || (s.depth !== null && s.depth >= p.requested_depth
      && s.search_limit?.kind==='depth'&&s.search_limit.value===p.requested_depth
      && Number.isSafeInteger(s.rank_one_nodes)&&s.rank_one_nodes!>0
      && s.candidate_count === s.requested_multipv));
}
