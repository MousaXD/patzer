import { searchHistoryPrefixDigests } from './searchHistory.js';
import { Chess, type Square, type Move } from 'chess.js';
import {
  BOOK_PLIES, CLASSIFICATION_ORDER, SCORING_VERSION, classifyByWpDrop,
  cpLossForPly, cpToWinPct, normalizeEval, refineClassification, winDropForPly,
} from './classifier.js';
import { validBoardScore, validRawScore } from './engineScore.js';
import { recalculateAnalysisFromMoves } from './accuracyBackfill.js';
import type { AnalysisResult, AnalyzedMove, ArchivedSearchEvidence, EngineProvenance, KeyMomentSummary, PhaseSplit } from '../types.js';

export const MAX_ANALYSIS_JSON = 4_000_000;
const MAX_LEGACY_PROVENANCE_JSON = 256_000;
// At most 2,049 roots, three bounded candidate tuples and six PV plies.
// Legacy v1 retains its original smaller limit.
export const MAX_ENGINE_PROVENANCE_JSON = 1_048_576;
const MAX_PLIES = 2048;
const classes = new Set<string>(CLASSIFICATION_ORDER);
const momentClasses = new Set<string>(['brilliant', 'great', 'miss', 'blunder', 'mistake', 'inaccuracy']);
const uciPattern = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const record = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const range = (x: unknown, min: number, max: number): x is number =>
  finite(x) && x >= min && x <= max;
const rating = (x: unknown) => x === null || (range(x, 300, 2900) && Number.isInteger(x));
const nullableString = (x: unknown) => x === null || typeof x === 'string';
const score = (x: unknown) => x === null || finite(x);
const mate = (x: unknown) => x == null || Number.isSafeInteger(x);
const approximately = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
const sideOf = (fen: string) => fen.split(' ')[1] === 'w' ? 'white' : 'black';

export interface AnalysisPayloadRow {
  depth: number;
  accuracy_white: number | null;
  accuracy_black: number | null;
  estimated_elo_white: number | null;
  estimated_elo_black: number | null;
  performance_white: number | null;
  performance_black: number | null;
  opening_eco: string | null;
  opening_name: string | null;
  key_moments_json: string | null;
  phase_split_json: string | null;
  moves_json: string;
  engine_provenance_json?: string | null;
}

/** JSON is untrusted even when its source revision/hash is correct. Null
 * optional summaries are valid historical absences, not empty JSON strings. */
export function parseAnalysisPayload(row: AnalysisPayloadRow): unknown {
  const parse = (value: unknown, absent: unknown) => {
    if (value === null) return absent;
    if (typeof value !== 'string' || value.length > MAX_ANALYSIS_JSON) throw new Error('invalid_analysis_json');
    return JSON.parse(value) as unknown;
  };
  if (typeof row.moves_json !== 'string') throw new Error('invalid_analysis_json');
  let provenance: unknown;
  if (row.engine_provenance_json != null) {
    if (typeof row.engine_provenance_json !== 'string' || row.engine_provenance_json.length > MAX_ENGINE_PROVENANCE_JSON)
      throw new Error('invalid_analysis_json');
    provenance = JSON.parse(row.engine_provenance_json);
    // SQL NULL means absent. A non-null column must contain a descriptor,
    // not JSON null (or any other scalar).
    if (!record(provenance) || (provenance.version === 1 && row.engine_provenance_json.length > MAX_LEGACY_PROVENANCE_JSON))
      throw new Error('invalid_analysis_json');
  }
  return {
    depth: row.depth,
    accuracy_white: row.accuracy_white, accuracy_black: row.accuracy_black,
    estimated_elo_white: row.estimated_elo_white, estimated_elo_black: row.estimated_elo_black,
    performance_white: row.performance_white, performance_black: row.performance_black,
    opening_eco: row.opening_eco, opening_name: row.opening_name,
    moves: parse(row.moves_json, null),
    key_moments: parse(row.key_moments_json, []),
    phase_split: parse(row.phase_split_json, null),
    ...(row.engine_provenance_json == null ? {} : { engine_provenance: provenance }),
  };
}

// Bounded by the admitted move array and retained only for this validation.
// Cache immutable facts, never a board mutated by PV replay. Preserve the
// same chess.js legal move and terminal semantics, including legacy rules.
/** Legacy classification needs only zero, one or more-than-one legal
 * moves, not SAN for every legal move. Prefer the recorded mover's square,
 * then scan other own pieces until the distinction is established. Public
 * chess.js legal move generation is still used; no pseudo-legal shortcut. */
export function legalMultiplicity(board:Chess,hint?:Square):0|1|2 {
  let count=hint?board.moves({square:hint}).length:0;
  if(count>=2)return 2;
  for(const rank of board.board())for(const piece of rank){
    if(!piece||piece.color!==board.turn()||piece.square===hint)continue;
    count+=board.moves({square:piece.square}).length;
    if(count>=2)return 2;
  }
  return count===1?1:0;
}
function positionFacts(includeLegal:boolean){
  const seen=new Map<string,PositionFacts>();
  return (fen:string,hint?:Square):PositionFacts=>{
    const existing=seen.get(fen);if(existing)return existing;
    const board=new Chess(fen);
    const legal=includeLegal?new Set(board.moves({verbose:true}).map(m=>m.lan)):undefined;
    const legalCount=legal?.size??legalMultiplicity(board,hint);
    const checkmate=legalCount===0&&board.isCheck();
    const stalemate=legalCount===0&&!checkmate;
    const insufficient=board.isInsufficientMaterial();
    const facts={legal,legalCount,turn:board.turn(),isCheckmate:()=>checkmate,isStalemate:()=>stalemate,isInsufficientMaterial:()=>insufficient};
    seen.set(fen,facts);return facts;
  };
}
type PositionFacts=Pick<Chess,'isCheckmate'|'isStalemate'|'isInsufficientMaterial'>&{
  legal?:Set<string>;legalCount:number;turn:'w'|'b';
};
type FactsFor=(fen:string,hint?:Square)=>PositionFacts;

/** A nullable legacy descriptor is not a claim about a historical engine.
 * New descriptors are bounded and consistent with the recorded timeline. */
export function validEngineProvenance(value: unknown, result: AnalysisResult, facts:FactsFor=positionFacts(true)): value is EngineProvenance | null | undefined {
  if (value == null) return true;
  const exactKeys = (o: Record<string, unknown>, keys: string[]) =>
    Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
  if (!record(value) || (value.version !== 1 && value.version !== 2 && value.version !== 3 && value.version !== 4) || value.score_perspective !== 'white'
    || (value.version !== 1 && (value.evidence_score_perspective !== 'side_to_move' || value.position_mode !== ((value.version===3||value.version===4)?'uci_history':'fen_only') || !result.moves.length))
    || ((value.version===3||value.version===4) && (value.configured_backend!=='local'||value.actual_backend!=='local'))
    || !exactKeys(value, ['version', 'configured_backend', 'actual_backend', 'local', 'score_perspective', 'requested_depth', 'requested_multipv', 'positions',
      ...(value.version !== 1 ? ['evidence_score_perspective', 'position_mode'] : [])])
    || (value.configured_backend !== 'local' && value.configured_backend !== 'chessapi')
    || (value.actual_backend !== 'local' && value.actual_backend !== 'unknown')
    || !Number.isInteger(value.requested_depth) || !range(value.requested_depth, 1, 22)
    || value.requested_multipv !== 3 || !Array.isArray(value.positions)
    || value.positions.length !== result.moves.length + 1) return false;
  if (value.actual_backend === 'local') {
    const local = value.local;
    if (!record(local) || !record(local.options_sent)
      || !exactKeys(local, ['uci_name', 'binary_sha256', 'options_sent', ...(Object.hasOwn(local, 'uci_observations') ? ['uci_observations'] : [])])
      || !exactKeys(local.options_sent, ['threads', 'hash_mb', 'skill_level'])
      || !(local.uci_name === null || (typeof local.uci_name === 'string' && /^[a-zA-Z0-9 ._+()-]{1,128}$/.test(local.uci_name)))
      || !(local.binary_sha256 === null || (typeof local.binary_sha256 === 'string' && /^[a-f0-9]{64}$/.test(local.binary_sha256)))) return false;
    const o = local.options_sent;
    for (const [n, lo, hi] of [[o.threads, 1, 16], [o.hash_mb, 16, 4096], [o.skill_level, 0, 20]] as const) {
      if (n !== null && (!Number.isInteger(n) || !range(n, lo, hi))) return false;
    }
    if (Object.hasOwn(local, 'uci_observations')) {
      const obs = local.uci_observations;
      if (!record(obs) || !exactKeys(obs, ['spin_options', 'threads_reported', 'limit_strength_default', 'other_options_sent', 'eval_file', 'eval_file_small'])
        || !record(obs.spin_options) || !exactKeys(obs.spin_options, ['threads', 'hash_mb', 'skill_level', 'multipv'])
        || !(obs.threads_reported === null || (Number.isSafeInteger(obs.threads_reported) && range(obs.threads_reported, 1, 1024)))
        || !(obs.limit_strength_default === null || typeof obs.limit_strength_default === 'boolean')
        || typeof obs.other_options_sent !== 'boolean') return false;
      for (const spin of Object.values(obs.spin_options)) {
        if (spin !== null && (!record(spin) || !exactKeys(spin, ['default', 'min', 'max'])
          || !Number.isSafeInteger(spin.min) || !Number.isSafeInteger(spin.max) || !Number.isSafeInteger(spin.default)
          || (spin.min as number) > (spin.default as number) || (spin.default as number) > (spin.max as number))) return false;
      }
      const validName = (n: unknown) => n === null || (typeof n === 'string' && /^[a-zA-Z0-9._-]{1,128}\.nnue$/i.test(n));
      for (const net of [obs.eval_file, obs.eval_file_small]) {
        if (!record(net) || !exactKeys(net, ['advertised_name', 'reported_name', 'explicit_file_sha256'])
          || !validName(net.advertised_name) || !validName(net.reported_name)
          || !(net.explicit_file_sha256 === null || (net.reported_name !== null && net.advertised_name !== null
            && typeof net.explicit_file_sha256 === 'string' && /^[a-f0-9]{64}$/.test(net.explicit_file_sha256)))) return false;
      }
    }
  } else if (value.local !== null) return false;
  const prefixDigests=(value.version===3||value.version===4)?searchHistoryPrefixDigests(result.moves[0]!.fen_before,result.moves.map(m=>m.uci)):null;
  const depths: number[] = [];
  for (let i = 0; i < value.positions.length; i++) {
    const p: unknown = value.positions[i];
    if (!record(p) || !exactKeys(p, ['depth', 'candidate_count', 'kind', ...(value.version !== 1 ? ['evidence'] : []), ...((value.version===3||value.version===4)?['history_sha256']:[]), ...(value.version===4?['rank_one_nodes']:[])])
      || !Number.isInteger(p.depth) || !range(p.depth, 0, 255)
      || !Number.isInteger(p.candidate_count) || !range(p.candidate_count, 0, 3)) return false;
    if((value.version===3||value.version===4) && p.history_sha256!==(p.kind==='search'
      ?prefixDigests![i]:null)) return false;
    if(value.version===4&&(p.kind==='search'?!Number.isSafeInteger(p.rank_one_nodes)||(p.rank_one_nodes as number)<=0:p.rank_one_nodes!==null))return false;
    if (value.version !== 1 && !validArchivedSearch(p, result.moves, i, (value.version===3||value.version===4),value.version===4,facts)) return false;
    if (p.depth > 0) depths.push(p.depth);
    if (p.kind === 'search') continue;
    if (p.depth !== 0 || p.candidate_count !== 0) return false;
    if (p.kind === 'claimed_draw'||p.kind==='automatic_draw') {
      if (i === 0 || i !== result.moves.length || p.candidate_count !== 0
        || result.moves[i - 1]?.eval_after_cp !== 0) return false;
    } else if (p.kind === 'terminal') {
      const fen = i === 0 ? result.moves[0]?.fen_before : result.moves[i - 1]?.fen_after;
      if (fen) {
        const board = facts(fen);
        if (!board.isCheckmate() && !board.isStalemate() && !board.isInsufficientMaterial()) return false;
      }
    } else return false;
  }
  if (value.version !== 1) {
    const roots = value.positions.map(p => (p as { evidence: ArchivedSearchEvidence }).evidence);
    let leftBook = false;
    for (let i = 0; i < result.moves.length; i++) {
      const m = result.moves[i]!, before = roots[i]!, after = roots[i+1]!;
      if (before.book_eligible && (leftBook || i >= 20)) return false;
      if (!before.book_eligible) leftBook = true;
      const sign = sideOf(m.fen_before) === 'white' ? 1 : -1;
      const playerBefore = sign * m.eval_before_cp!, playerAfter = sign * m.eval_after_cp!;
      const loss = cpLossForPly(playerBefore, playerAfter);
      if (!approximately(m.centipawn_loss, loss)) return false;
      const isBest = m.uci === before.best;
      const drop = winDropForPly(playerBefore, playerAfter, cpToWinPct(playerBefore), cpToWinPct(playerAfter));
      const expected = refineClassification({
        base: classifyByWpDrop(drop, loss, isBest), isBest, cpLoss: loss,
        fenBefore: m.fen_before, fenAfter: m.fen_after, sideToMove: sideOf(m.fen_before),
        playerEvalBeforeCp: playerBefore, playerEvalAfterCp: playerAfter,
        ply: m.ply, legalMoveCount: facts(m.fen_before).legalCount,
        candidatePlayerCps: before.candidates.map(([, cp, mate]) => normalizeEval(cp, mate, 'w')),
        pvAfterPlayed: after.pv, inBook: before.book_eligible!,
      });
      if (m.classification !== expected) return false;
    }
  }
  depths.sort((a, b) => a - b);
  return result.depth === Math.min(value.requested_depth, depths[Math.floor(depths.length / 2)] ?? 0);
}

/** v2 ties raw root scores and actual legal alternatives to the exact
 * timeline. This proves internal consistency, not engine authenticity. */
function validArchivedSearch(position: Record<string, unknown>, moves: AnalyzedMove[], index: number, strictRanks:boolean, strictScore:boolean,facts:FactsFor): boolean {
  const e = position.evidence;
  const final = index === moves.length;
  const move = final ? moves[index-1]! : moves[index]!;
  const fen = final ? move.fen_after : move.fen_before;
  const board = facts(fen);
  if (!record(e) || Object.keys(e).length !== 6
    || !['cp','mate','best','pv','candidates','book_eligible'].every(k => Object.hasOwn(e,k))
    || !score(e.cp) || !(e.mate === null || Number.isSafeInteger(e.mate))
    || !(final ? e.book_eligible === null : typeof e.book_eligible === 'boolean')
    || !Array.isArray(e.pv) || e.pv.length > 6
    || !Array.isArray(e.candidates) || e.candidates.length !== position.candidate_count) return false;
  const raw = {cp: e.cp as number|null, mate: e.mate as number|null};
  const terminal = board.isCheckmate() || board.isStalemate() || board.isInsufficientMaterial();
  const searched = position.kind === 'search';
  const historicalRaw=(x:{cp:number|null;mate:number|null})=>x.mate===null?typeof x.cp==='number'&&Number.isFinite(x.cp):x.cp===null&&Number.isSafeInteger(x.mate)&&x.mate!==0;
  if (!(strictScore||terminal||!searched?validBoardScore(raw, board, position.kind === 'claimed_draw'||position.kind==='automatic_draw'):historicalRaw(raw))
    || (searched && terminal) || (position.kind === 'terminal' && !terminal)
    || (!searched && (e.best !== null || e.pv.length || e.candidates.length))) return false;
  const white = normalizeEval(raw.cp, raw.mate, board.turn);
  const whiteMate = raw.mate === null ? null : board.turn === 'w' ? raw.mate : -raw.mate;
  if ((final ? move.eval_after_cp : move.eval_before_cp) !== white
    || (final ? move.mate_after : move.mate_before) !== whiteMate) return false;
  if (index > 0 && (moves[index-1]!.eval_after_cp !== white || moves[index-1]!.mate_after !== whiteMate)) return false;
  const legal = board.legal!;
  if (!(e.best === null || (typeof e.best === 'string' && legal.has(e.best)))) return false;
  // Newly written history-aware archives cannot assert a root score
  // without its actual scored legal rank one. Legacy descriptors remain
  // readable under their original (weaker) historical contract.
  if(strictRanks && searched && (!e.best || !e.pv.length || !e.candidates.length || position.depth===0))return false;
  const roots = new Set<string>();
  let previous=Infinity;
  for (const tuple of e.candidates) {
    if (!Array.isArray(tuple) || tuple.length !== 3) return false;
    const [uci,cp,mate] = tuple;
    if (typeof uci !== 'string' || !legal.has(uci) || roots.has(uci)
      || !(strictScore?validRawScore({cp,mate}):historicalRaw({cp,mate}))) return false;
    if (!roots.size && (uci !== e.best || cp !== raw.cp || mate !== raw.mate)) return false;
    const candidateScore=normalizeEval(cp,mate,'w');
    if(strictRanks&&candidateScore>previous)return false;
    previous=candidateScore;
    roots.add(uci);
  }
  if (e.pv.length && e.pv[0] !== e.best) return false;
  const san: string[] = [];
  const replay=e.pv.length?new Chess(fen):null;
  for (const uci of e.pv) {
    if (typeof uci !== 'string' || !uciPattern.test(uci)) return false;
    const applied = replay!.move(uci);
    if (applied.lan !== uci) return false;
    san.push(applied.san);
  }
  return final || (move.best_move_uci === e.best && san.length === move.best_pv.length
    && san.every((value,i)=>value === move.best_pv[i]));
}

/** Only call after admission on the same snapshot. The side of an old
 * Black-first key moment may be parity-derived; never pass that legacy value
 * to a report. This projection leaves the stored bytes/digest untouched. */
export function canonicalAnalysis(result: AnalysisResult): AnalysisResult {
  if (result.key_moments.every((moment) =>
    moment.side === sideOf(result.moves[moment.ply - 1]!.fen_before))) return result;
  return {
    ...result,
    key_moments: result.key_moments.map((moment) => ({
      ...moment, side: sideOf(result.moves[moment.ply - 1]!.fen_before),
    })),
  };
}

function validMove(value: unknown, i: number): value is AnalyzedMove {
  if (!record(value) || value.ply !== i + 1
    || typeof value.san !== 'string' || value.san.length > 32
    || typeof value.uci !== 'string' || !uciPattern.test(value.uci)
    || typeof value.fen_before !== 'string' || value.fen_before.length > 128
    || typeof value.fen_after !== 'string' || value.fen_after.length > 128
    || !classes.has(value.classification as string)
    || !score(value.eval_before_cp) || !score(value.eval_after_cp)
    || !mate(value.mate_before) || !mate(value.mate_after)
    || !range(value.centipawn_loss, 0, 1000)
    || !nullableString(value.best_move_uci) || !nullableString(value.best_move_san)
    || !Array.isArray(value.best_pv) || value.best_pv.length > 64
    || !value.best_pv.every((x) => typeof x === 'string' && x.length <= 32)) return false;
  return true;
}

function legalLine(move: AnalyzedMove,played?:Move): boolean {
  if ((move.best_move_uci === null) !== (move.best_move_san === null)) return false;
  if(move.best_move_uci===null&&!move.best_pv.length)return true;
  // A canonical root already proved by the exact source replay need not
  // be played a second time. Still validate SAN and every remaining PV ply.
  if(played&&move.best_move_uci===played.lan){
    if(move.best_move_san!==played.san||(move.best_pv.length&&move.best_pv[0]!==played.san))return false;
    if(move.best_pv.length<=1)return true;
    const suffix=new Chess(played.after);
    return move.best_pv.slice(1).every(san=>suffix.move(san,{strict:true}).san===san);
  }
  const board=new Chess(move.fen_before);
  if (move.best_move_uci !== null) {
    const uci = move.best_move_uci;
    if (!uciPattern.test(uci)) return false;
    // Strict canonical SAN replay already proves the exact first root.
    // With no PV, the UCI move still needs an independent legality check.
    const applied = move.best_pv.length ? board.move(move.best_pv[0]!,{strict:true})
      : board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]});
    if(applied.san!==move.best_move_san||applied.lan!==uci
      || (move.best_pv.length&&move.best_pv[0]!==applied.san))return false;
  }
  for (let i=move.best_move_uci===null?0:1;i<move.best_pv.length;i++) {
    const san=move.best_pv[i]!;
    if (board.move(san, { strict: true }).san !== san) return false;
  }
  return true;
}

function validMate(cp: number | null, count: number | null | undefined, fen: string, currentModel: boolean,facts:FactsFor): boolean {
  if (cp === null) return true;
  if (count == null && !currentModel) return true;
  const board = facts(fen);
  if (currentModel && board.isCheckmate()) {
    return count === 0 && cp === normalizeEval(null, 0, board.turn);
  }
  if (currentModel && (board.isStalemate() || board.isInsufficientMaterial())) {
    return count == null && cp === 0;
  }
  if (count == null) return true;
  if (count === 0 && !board.isCheckmate()) return false;
  const turn = board.turn;
  return approximately(cp, normalizeEval(null, turn === 'w' ? count : -count, turn));
}

function validScoredMove(m: AnalyzedMove, legalCount: number): boolean {
  if (m.classification === 'forced' && legalCount !== 1) return false;
  if (legalCount === 1 && m.classification !== 'forced') return false;
  if (m.eval_before_cp === null || m.eval_after_cp === null) return true;
  const side = sideOf(m.fen_before);
  const sign = side === 'white' ? 1 : -1;
  const before = sign * m.eval_before_cp, after = sign * m.eval_after_cp;
  const loss = cpLossForPly(before, after);
  if (!approximately(m.centipawn_loss, loss)) return false;
  const drop = winDropForPly(before, after, cpToWinPct(before), cpToWinPct(after));
  const isBest = m.uci === m.best_move_uci;
  const base = classifyByWpDrop(drop, loss, isBest);
  if (m.classification === 'book' && m.ply > 20) return false;
  // Candidate search scores and the complete post-move PV were not archived.
  // Check all available prerequisites, but never invent a MultiPV gap.
  const deterministic = refineClassification({
    base, isBest, cpLoss: loss, fenBefore: m.fen_before, fenAfter: m.fen_after,
    sideToMove: side, playerEvalBeforeCp: before, playerEvalAfterCp: after,
    ply: m.ply, legalMoveCount: legalCount, candidatePlayerCps: [],
    inBook: m.classification === 'book',
  });
  if (m.classification === deterministic) return true;
  if (legalCount === 1) return false;
  // A genuine sacrifice may have been rejected by the original full reply PV.
  // A Great move may be supported by an unarchived second candidate's score.
  if (m.classification === 'best' || m.classification === 'great') {
    return isBest && base === 'best' && (m.classification === 'best' || m.ply > BOOK_PLIES);
  }
  return false;
}

function validMoment(value: unknown, moves: AnalyzedMove[], seen: Set<number>, allowLegacyActor:boolean): value is KeyMomentSummary {
  if (!record(value) || !Number.isSafeInteger(value.ply)) return false;
  const ply = value.ply as number;
  const m = moves[ply - 1];
  if (!m || seen.has(ply) || value.san !== m.san || value.fen_before !== m.fen_before
    || value.classification !== m.classification || !momentClasses.has(m.classification)
    || value.cp_loss !== m.centipawn_loss
    || value.best_san !== m.best_move_san
    || !Array.isArray(value.best_pv) || value.best_pv.length !== m.best_pv.length
    || value.best_pv.some((san, i) => san !== m.best_pv[i])
    || !range(value.win_pct_delta, 0, 100)) return false;
  const actualSide = sideOf(m.fen_before);
  // Accept only the known historical parity bug in Black-first FEN games.
  if (value.side !== actualSide && !(allowLegacyActor && sideOf(moves[0]!.fen_before) === 'black'
    && value.side === (ply % 2 ? 'white' : 'black'))) return false;
  if (m.eval_before_cp !== null && m.eval_after_cp !== null
    && !approximately(value.win_pct_delta, Math.abs(cpToWinPct(m.eval_before_cp) - cpToWinPct(m.eval_after_cp)), 0.55)) return false;
  seen.add(ply);
  return true;
}

function validPhases(value: unknown, totalPlies: number): value is PhaseSplit | null {
  if (value === null) return true;
  if (!record(value)) return false;
  let last = 0;
  let omitted = 0;
  for (const name of ['opening', 'middlegame', 'endgame'] as const) {
    const phase = value[name];
    if (phase == null) { omitted++; continue; }
    if (!record(phase) || !Number.isSafeInteger(phase.from_ply) || !Number.isSafeInteger(phase.to_ply)
      || !range(phase.from_ply, last + 1, totalPlies)
      // Phase summaries partition the game; the analyzer hides segments
      // shorter than four plies, so only those omissions may create gaps.
      || phase.from_ply - last - 1 > omitted * 3
      || !range(phase.to_ply, phase.from_ply + 3, totalPlies)
      || !range(phase.accuracy_white, 0, 100) || !range(phase.accuracy_black, 0, 100)
      || !range(phase.acpl_white, 0, 300) || !range(phase.acpl_black, 0, 300)) return false;
    last = phase.to_ply;
    omitted = 0;
  }
  return totalPlies - last <= omitted * 3;
}

/** Validate evidence claims independently of source provenance. The caller
 * separately checks exact legal PGN identity before admitting the payload.
 * Recomputable claims must agree with the current scoring model. Historical
 * missing scores remain missing; they cannot be used to recompute summaries. */
export function validateAnalysisPayload(value: unknown, scoringVersion: number, replayed?:readonly Move[]): AnalysisResult | null {
  try {
    if (!record(value) || !Number.isSafeInteger(value.depth) || !range(value.depth, 0, 22)
      || !range(value.accuracy_white, 0, 100) || !range(value.accuracy_black, 0, 100)
      || !rating(value.estimated_elo_white) || !rating(value.estimated_elo_black)
      || !rating(value.performance_white) || !rating(value.performance_black)
      || !nullableString(value.opening_eco) || !nullableString(value.opening_name)
      || !Array.isArray(value.moves) || value.moves.length > MAX_PLIES
      || !value.moves.every(validMove)
      || !Array.isArray(value.key_moments) || value.key_moments.length > value.moves.length
      || !validPhases(value.phase_split, value.moves.length)) return null;
    const moves = value.moves as AnalyzedMove[];
    // Only trust the actual chess.js source trajectory after comparing all
    // fields. Other callers still use the independent legality path.
    if(replayed&&(replayed.length!==moves.length||!moves.every((m,i)=>{const r=replayed[i]!;return m.uci===r.lan&&m.san===r.san&&m.fen_before===r.before&&m.fen_after===r.after;})))return null;
    const currentModel = scoringVersion === SCORING_VERSION;
    const archived=record(value.engine_provenance)&&[2,3,4].includes(value.engine_provenance.version as number);
    const facts=positionFacts(archived);
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i]!;
      // Exact FEN/trajectory admission still checks the played move; hint
      // only affects the order of legal enumeration, never the result.
      const legalCount = facts(m.fen_before,m.uci.slice(0,2) as Square).legalCount;
      if (!legalLine(m,replayed?.[i]) || !validMate(m.eval_before_cp, m.mate_before, m.fen_before, currentModel,facts)
        || !validMate(m.eval_after_cp, m.mate_after, m.fen_after, currentModel,facts)) return null;
      const previous = moves[i - 1];
      if (previous && previous.eval_after_cp !== null && m.eval_before_cp !== null
        && !approximately(previous.eval_after_cp, m.eval_before_cp)) return null;
      if (currentModel && (!record(value.engine_provenance) || (value.engine_provenance.version !== 2 && value.engine_provenance.version !== 3 && value.engine_provenance.version !== 4)) && !validScoredMove(m, legalCount)) return null;
    }
    const seen = new Set<number>();
    if (!value.key_moments.every((moment) => validMoment(moment, moves, seen, !(record(value.engine_provenance)&&(value.engine_provenance.version===3||value.engine_provenance.version===4))))) return null;
    const analysis = value as unknown as AnalysisResult;
    if (!validEngineProvenance(analysis.engine_provenance, analysis,facts)) return null;
    if (currentModel && moves.every((m) => m.eval_before_cp !== null && m.eval_after_cp !== null)) {
      // Performance uses the same own-strength estimate when opponent RD is
      // unknown, as it is for every persisted analysis in the current model.
      const expected = recalculateAnalysisFromMoves(moves, {
        userColor: null, result: null, opponentRating: null,
      }, analysis.phase_split);
      if (!approximately(analysis.accuracy_white, expected.accuracyWhite, 0.11)
        || !approximately(analysis.accuracy_black, expected.accuracyBlack, 0.11)) return null;
      for (const [actual, calculated] of [
        [analysis.estimated_elo_white, expected.estimatedEloWhite],
        [analysis.estimated_elo_black, expected.estimatedEloBlack],
        [analysis.performance_white, expected.performanceWhite],
        [analysis.performance_black, expected.performanceBlack],
      ]) {
        if (actual !== null && (calculated === null || Math.abs(actual - calculated) > 1)) return null;
      }
      for (const name of ['opening', 'middlegame', 'endgame'] as const) {
        const actual = analysis.phase_split?.[name];
        const calculated = expected.phaseSplit?.[name];
        if (actual && calculated && (
          !approximately(actual.accuracy_white, calculated.accuracy_white, 0.11)
          || !approximately(actual.accuracy_black, calculated.accuracy_black, 0.11)
          || actual.acpl_white !== calculated.acpl_white
          || actual.acpl_black !== calculated.acpl_black)) return null;
      }
    }
    return canonicalAnalysis(analysis);
  } catch {
    return null;
  }
}
