import type { EngineBackend } from './engine.js';
import type { EngineMultiEval } from './stockfish.js';
import type { LocalEngineIdentity } from '../types.js';

// Both ad-hoc scorers send these commands; include them in cache identity.
export const AD_HOC_OPTIONS = { threads: 2, hash_mb: 64, skill_level: null } as const;

export interface AdHocProvenance {
  version: 1;
  configured_backend: EngineBackend;
  actual_backend: 'local' | 'unknown';
  local: LocalEngineIdentity | null;
  score_perspective: 'white' | 'side_to_move';
  requested_depth: number;
  searches: { requested_multipv: number; depth: number | null; candidate_count: number; kind: 'search' | 'terminal' }[];
}

export function adHocProvenance(
  backend: EngineBackend, perspective: AdHocProvenance['score_perspective'],
  depth: number, results: { requested_multipv: number; evaluation: EngineMultiEval | null }[],
): AdHocProvenance {
  // A null evaluation means a rule-derived terminal, not an unobserved
  // engine. Every actual search must report a matching local session.
  const actual = results.flatMap(r => r.evaluation ? [r.evaluation] : []);
  const first = actual[0]?.local_identity;
  const local = first && actual.every(r => {
    const id = r.local_identity;
    return id && id.uci_name === first.uci_name && id.binary_sha256 === first.binary_sha256
      && id.options_sent.threads === first.options_sent.threads
      && id.options_sent.hash_mb === first.options_sent.hash_mb
      && id.options_sent.skill_level === first.options_sent.skill_level;
  }) ? {
    uci_name: first.uci_name, binary_sha256: first.binary_sha256,
    options_sent: {
      threads: first.options_sent.threads, hash_mb: first.options_sent.hash_mb,
      skill_level: first.options_sent.skill_level,
    },
  } : null;
  return {
    version: 1, configured_backend: backend, actual_backend: local ? 'local' : 'unknown',
    local, score_perspective: perspective, requested_depth: depth,
    searches: results.map(r => ({
      requested_multipv: r.requested_multipv,
      depth: r.evaluation?.depth ?? null,
      candidate_count: r.evaluation?.candidates.length ?? 0,
      kind: r.evaluation ? 'search' : 'terminal',
    })),
  };
}

/** Only cache search results with an observed, matching local identity.
 * No configured-hosted result (including local fallback) is interchangeable. */
export function reusableAdHoc(p: AdHocProvenance, digest: string | null): boolean {
  const id = p.local;
  return digest !== null && p.configured_backend === 'local' && p.actual_backend === 'local'
    && !!id?.uci_name && /^[a-zA-Z0-9 ._+()-]{1,128}$/.test(id.uci_name)
    && id.binary_sha256 === digest
    && id.options_sent.threads === AD_HOC_OPTIONS.threads
    && id.options_sent.hash_mb === AD_HOC_OPTIONS.hash_mb
    && id.options_sent.skill_level === AD_HOC_OPTIONS.skill_level
    && p.searches.every(s => s.kind === 'terminal' || (s.depth !== null && s.depth >= p.requested_depth));
}
