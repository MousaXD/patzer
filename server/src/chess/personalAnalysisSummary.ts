// Compact, process-local materialization. Only exact joined evidence that has
// passed admission may contribute. Never store a trusted bit in the DB or
// use a matching revision as a substitute for validating the actual bytes.
import type Database from 'better-sqlite3';
import {Chess} from 'chess.js';
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import { admitUserAnalysis, hasMeasuredAccuracy, measuredUserAccuracy, USER_ANALYSIS_COLUMNS,EVIDENCE_TEXT_COLUMNS,CURRENT_USER_EVIDENCE_SQL,type UserAnalysisRow } from './currentUserAnalysis.js';
import { phaseFor, hasBackRankSignature } from './phases.js';
import { isPuzzleMove } from './gamePuzzles.js';
import { CLASSIFICATION_ORDER,SCORING_VERSION } from './classifier.js';
import type { Classification, GamePhase, AnalysisResult } from '../types.js';

export const PHASES = ['opening', 'middlegame', 'endgame'] as const;
export const emptyQuality = () => Object.fromEntries(CLASSIFICATION_ORDER.map(k=>[k,0])) as Record<Classification,number>;
export const emptyTaxonomy = () => ({
  hung_pieces:0, back_rank:0, missed_mate:0, opening_pitfalls:0,
  endgame_drift:0, one_move_blunders:0, promising_to_losing:0,
});
export type Taxonomy = ReturnType<typeof emptyTaxonomy>;
export type PatternKey=keyof Taxonomy;
export type PatternExample={ply:number;san:string;side:"white"|"black";practice_available:boolean};
export interface PersonalSummary {
  readonly accuracy: number | null;
  readonly completeScores: boolean;
  /** Exact admitted bilateral projection; no personal identity inference. */
  readonly library: Readonly<{
    accuracy_white: number|null; accuracy_black: number|null;
    performance_white: number|null; performance_black: number|null;
  }>;
  readonly nonempty: boolean;
  readonly phaseAccuracy: Readonly<Partial<Record<GamePhase, number>>>;
  readonly phaseQuality: Readonly<Record<GamePhase,Readonly<Record<Classification,number>>>>;
  readonly quality: Readonly<Record<Classification,number>>;
  readonly taxonomy: Readonly<Taxonomy>;
  readonly patternExamples:Readonly<Partial<Record<PatternKey,Readonly<PatternExample>>>>;
  readonly missedMateLine:number;
  readonly legacyHung: number;
  readonly hasPuzzle: boolean;
  readonly brilliant: readonly Readonly<{ply:number;san:string;move_number:number;side:'white'|'black'}>[];
}

// All inputs consumed by admission, including nullable optional scalars and
// provenance. Metadata (names, dates, ECO from games) is deliberately not
// cached; each response uses current owner-filtered SQL for those fields.
const fields = [
  'evidence_owner_id','game_id','pgn','start_fen','user_color','result',
  'opponent_rating_before','user_rd_before','current_source_revision','current_analysis_epoch',
  'source_revision','source_hash','analysis_generation','scoring_version',
  'depth','accuracy_white','accuracy_black','estimated_elo_white','estimated_elo_black',
  'performance_white','performance_black','opening_eco','opening_name',
  'moves_json','key_moments_json','phase_split_json','engine_provenance_json',
] as const satisfies readonly (keyof UserAnalysisRow)[];

export type PersonalEvidenceInput=UserAnalysisRow;
export function evidenceDigest(row: PersonalEvidenceInput,requireSqlBytes=false): string | null {
  const hash=createHash('sha256').update('patzer-exact-evidence-v6\0');
  let bytes=0;
  const rawRow=row as unknown as Record<string,unknown>;
  for (const field of fields) {
    const value=row[field];
    if (typeof value==='string') {
      const key='evidence_bytes_'+field;
      const actual=rawRow[key];
      // Bind SQLite storage bytes, not the lossy decoded JS string. For
      // canonical in-memory writes use the bytes SQLite will receive.
      if(requireSqlBytes&&(!Object.hasOwn(EVIDENCE_TEXT_COLUMNS,field)||!Buffer.isBuffer(actual)))return null;
      if(actual!==undefined&&!Buffer.isBuffer(actual))return null;
      const raw=Buffer.isBuffer(actual)?actual:Buffer.from(value,'utf8');
      if(raw.toString('utf8')!==value)return null;
      bytes+=raw.length;
      if(bytes>26_000_000)return null;
      hash.update('s'+raw.length+':').update(raw);
    } else if(typeof value==='number') {
      hash.update('n'+(Object.is(value,-0)?'-0':String(value))+';');
    } else if(value===null) hash.update('z;');
    else return null;
  }
  return hash.digest('hex');
}

function derive(row: UserAnalysisRow): PersonalSummary | null {
  const admitted=admitUserAnalysis(row);
  if(admitted.status!=='valid') return null;
  return deriveValidated(row,admitted.analysis);
}
function deriveValidated(row:PersonalEvidenceInput,analysis:AnalysisResult):PersonalSummary {
  const {moves,phase_split:split}=analysis;
  const accuracy=measuredUserAccuracy(row,analysis);
  const completeScores=moves.every(m=>m.eval_before_cp!==null&&m.eval_after_cp!==null);
  const white=completeScores&&hasMeasuredAccuracy(moves,'white');
  const black=completeScores&&hasMeasuredAccuracy(moves,'black');
  const library=Object.freeze({
    accuracy_white:white?analysis.accuracy_white:null,
    accuracy_black:black?analysis.accuracy_black:null,
    performance_white:white?analysis.performance_white:null,
    performance_black:black?analysis.performance_black:null,
  });
  const phaseAccuracy: Partial<Record<GamePhase,number>>={};
  const phaseQuality={opening:emptyQuality(),middlegame:emptyQuality(),endgame:emptyQuality()};
  const quality=emptyQuality(),taxonomy=emptyTaxonomy();
  const brilliant:{ply:number;san:string;move_number:number;side:'white'|'black'}[]=[];
  const patternExamples:Partial<Record<PatternKey,Readonly<PatternExample>>>={};
  let legacyHung=0,hasPuzzle=false,missedMateLine=0;
  const color=row.user_color;
  if(color==='white'||color==='black') {
    if(accuracy!==null) for(const phase of PHASES) {
      const segment=split?.[phase];
      if(segment&&hasMeasuredAccuracy(moves.slice(segment.from_ply-1,segment.to_ply),color))
        phaseAccuracy[phase]=color==='white'?segment.accuracy_white:segment.accuracy_black;
    }
    const actor=color==='white'?'w':'b',sign=color==='white'?1:-1;
    for(const m of moves) {
      // Admission already proved the exact canonical FEN and actor.
      if(m.fen_before.split(' ')[1]!==actor||m.eval_before_cp===null||m.eval_after_cp===null) continue;
      const phase=phaseFor(m.ply,split);
      quality[m.classification]++;
      phaseQuality[phase][m.classification]++;
      if(m.centipawn_loss>=200) legacyHung++;
      // Admission already proves the exact legal first root and the PV.
      // The personal exercise service can always serve at least that root.
      const puzzleAvailable=()=>isPuzzleMove(m,color);
      let playable:boolean|undefined;
      if(!hasPuzzle){playable=puzzleAvailable();hasPuzzle=playable;}
      const tag=(key:PatternKey)=>{
        taxonomy[key]++;
        if(!patternExamples[key]?.practice_available){
          playable??=puzzleAvailable();
          if(!patternExamples[key]||playable)patternExamples[key]=Object.freeze({ply:m.ply,san:m.san,side:color,practice_available:playable});
        }
      };
      if(m.classification==='brilliant'&&brilliant.length<10) brilliant.push(Object.freeze({ply:m.ply,san:m.san,move_number:Number(m.fen_before.split(' ')[5]),side:color}));
      if(m.classification==='blunder'||m.classification==='mistake') {
        if(m.centipawn_loss>=200) tag('hung_pieces');
        if(m.classification==='blunder'&&hasBackRankSignature(m.fen_after,color)) tag('back_rank');
        if(phase==='opening') tag('opening_pitfalls');
        if(phase==='endgame') tag('endgame_drift');
        if(m.classification==='blunder'&&m.centipawn_loss>=300&&Math.abs(m.eval_before_cp)<200) tag('one_move_blunders');
      }
      if(m.classification==='miss') {
        tag('missed_mate');
        // An admitted PV ending in mate witnesses a possible mating line,
        // not a proof that every defense loses. Do not infer mate from CP.
        try {
          const b=new Chess(m.fen_before);
          for(const san of m.best_pv)b.move(san,{strict:true});
          if(b.isCheckmate()&&b.turn()!==actor)missedMateLine++;
        }catch{/* No legal witness. */}
      }
      if(m.eval_before_cp*sign>=150&&m.eval_after_cp*sign<=50) tag('promising_to_losing');
    }
  }
  for(const phase of PHASES) Object.freeze(phaseQuality[phase]);
  return Object.freeze({
    accuracy, completeScores, library,
    nonempty:moves.length>0,phaseAccuracy:Object.freeze(phaseAccuracy),
    phaseQuality:Object.freeze(phaseQuality),quality:Object.freeze(quality),
    taxonomy:Object.freeze(taxonomy),patternExamples:Object.freeze(patternExamples),missedMateLine,legacyHung,hasPuzzle,brilliant:Object.freeze(brilliant),
  });
}

// Version this domain whenever admission or derived semantics change. A
// database-only edit cannot bless arbitrary evidence or a forged summary:
// the signature uses the installation's separately stored session secret,
// domain-separated from session/grant signatures. Rotation causes cold misses.
export const PERSONAL_SUMMARY_DOMAIN='patzer-personal-evidence-v8';
const registered=new WeakMap<Database.Database,{secret:string}>();
const signedReaders=new WeakMap<Database.Database,Database.Statement>();
export function registerPersonalSummaryDatabase(db:Database.Database,secret:string) {
  if(typeof secret==='string'&&secret.length>=16) registered.set(db,{secret});
  else registered.delete(db);
}
const signature=(secret:string,digest:string,json:string)=>createHmac('sha256',secret)
  .update(JSON.stringify([PERSONAL_SUMMARY_DOMAIN,SCORING_VERSION,digest,json])).digest('hex');
function freezeSummary(value:PersonalSummary):PersonalSummary {
  Object.freeze(value.library);
  for(const entry of value.brilliant) Object.freeze(entry);
  for(const phase of PHASES) Object.freeze(value.phaseQuality[phase]);
  Object.freeze(value.brilliant);Object.freeze(value.phaseQuality);Object.freeze(value.phaseAccuracy);
  Object.freeze(value.quality);Object.freeze(value.taxonomy);
  for(const example of Object.values(value.patternExamples))Object.freeze(example);
  Object.freeze(value.patternExamples);
  return Object.freeze(value);
}
function signedSummary(db:Database.Database,row:PersonalEvidenceInput,digest:string):PersonalSummary|null {
  const key=registered.get(db);
  if(!key) return null;
  try {
    let reader=signedReaders.get(db);
    if(!reader){reader=db.prepare(`SELECT summary_json,signature FROM analysis_personal_summaries
      WHERE game_id=? AND evidence_digest=? AND length(CAST(summary_json AS BLOB))<=8192
      AND length(signature)=64`);signedReaders.set(db,reader);}
    const cached=reader.get(row.game_id,digest) as {summary_json:string;signature:string}|undefined;
    if(!cached||typeof cached.summary_json!=='string'||!/^([0-9a-f]{64})$/.test(cached.signature)) return null;
    if(!timingSafeEqual(Buffer.from(cached.signature,'hex'),Buffer.from(signature(key.secret,digest,cached.summary_json),'hex'))) return null;
    return freezeSummary(JSON.parse(cached.summary_json) as PersonalSummary);
  } catch {return null;}
}
function writeSigned(db:Database.Database,row:PersonalEvidenceInput,digest:string,value:PersonalSummary):boolean {
  const key=registered.get(db);
  if(!key) return false;
  const json=JSON.stringify(value);
  if(Buffer.byteLength(json)>8192) return false;
  db.prepare(`INSERT INTO analysis_personal_summaries(game_id,evidence_digest,summary_json,signature)
    VALUES(?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET
    evidence_digest=excluded.evidence_digest,summary_json=excluded.summary_json,signature=excluded.signature`)
    .run(row.game_id,digest,json,signature(key.secret,digest,json));
  return true;
}
/** Only call with an already validated canonical result and the exact
 * expected persisted bytes, within the same authoritative write transaction. */
export function persistPersonalSummary(db:Database.Database,row:PersonalEvidenceInput,analysis:AnalysisResult) {
  if(!registered.has(db)||row.scoring_version!==SCORING_VERSION) return;
  const digest=evidenceDigest(row);
  if(!digest) return;
  try {writeSigned(db,row,digest,deriveValidated(row,analysis));}
  catch(error) {
    // A derived optimization may not invalidate a correct analysis write.
    // RAISE(ROLLBACK), however, must not be swallowed as a successful commit.
    if(!db.inTransaction) throw error;
  }
}
// Count-bounded because each entry has a fixed number of scalars and at most
// ten SAN strings (validated max 32 chars). No retained PGN, FEN, PV, user
// names or full analysis. Cross-account scope is part of the digest/key.
// Eviction only causes revalidation; a cold start never assumes validity.
export class PersonalSummaryCache {
  private entries = new Map<string,{digest:string;registration:object|undefined;database:Database.Database|undefined;value:PersonalSummary|null}>();
  constructor(private readonly limit=12_000) {
    if(!Number.isSafeInteger(limit)||limit<1) throw new RangeError('invalid evidence cache limit');
  }
  get(row:UserAnalysisRow,db?:Database.Database):PersonalSummary|null {
    const digest=evidenceDigest(row,db!==undefined);
    if(!digest) return derive(row);
    const key=JSON.stringify([row.evidence_owner_id,row.game_id]);
    const existing=this.entries.get(key);
    const registration=db?registered.get(db):undefined;
    if(existing?.digest===digest&&existing.database===db&&existing.registration===registration) {
      this.entries.delete(key);this.entries.set(key,existing);
      return existing.value;
    }
    const value=(db?signedSummary(db,row,digest):null)??derive(row);
    this.entries.delete(key);this.entries.set(key,{digest,registration,database:db,value});
    if(this.entries.size>this.limit) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }
  get size(){return this.entries.size;}
}
const cache=new PersonalSummaryCache();
export const personalAnalysisSummary=(row:UserAnalysisRow,db?:Database.Database)=>cache.get(row,db);

// Operator/maintenance callable, not automatic startup or a public endpoint.
// Bound each batch and avoid keeping the writer lock while replaying PGNs.
export function materializePersonalSummaryBatch(db:Database.Database,afterId=0,limit=50) {
  if(!registered.has(db)||!Number.isSafeInteger(afterId)||afterId<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw Error('invalid_materialization_batch');
  const ids=db.prepare(`SELECT g.id FROM analyses a JOIN games g ON g.id=a.game_id
    WHERE g.id>? AND (${CURRENT_USER_EVIDENCE_SQL}) ORDER BY g.id LIMIT ?`).all(afterId,limit) as {id:number}[];
  const load=db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM analyses a JOIN games g ON g.id=a.game_id
    WHERE g.id=? AND (${CURRENT_USER_EVIDENCE_SQL})`);
  let written=0,already=0,skipped=0;
  for(const {id} of ids) {
    const row=load.get(id) as UserAnalysisRow|undefined;
    const digest=row&&evidenceDigest(row,true);
    if(!row||!digest){skipped++;continue;}
    if(signedSummary(db,row,digest)){already++;continue;}
    const value=derive(row);
    if(!value){skipped++;continue;}
    const saved=db.transaction(()=>{
      const latest=load.get(id) as UserAnalysisRow|undefined;
      return !!latest&&evidenceDigest(latest,true)===digest&&writeSigned(db,row,digest,value);
    }).immediate();
    if(saved)written++;else skipped++;
  }
  return {checked:ids.length,written,already,skipped,last_id:ids.at(-1)?.id??afterId,has_more:ids.length===limit};
}
