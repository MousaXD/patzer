import { Chess } from 'chess.js';
import {fenToEpd,lookupOpeningByEpd} from './openings.js';
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { UserAnalysisRow } from './currentUserAnalysis.js';
import type { PersonalSummary } from './personalAnalysisSummary.js';

export const STANDARD_OPENING_FEN=new Chess().fen();
export const OPENING_PREFIX_PLIES=20;
const MAX_BYTES=256000,MAX_PLIES=2048,CACHE_ENTRIES=4096;
export const OPENING_SOURCE_SQL=`g.start_fen IS NULL AND typeof(g.pgn)='text' AND length(CAST(g.pgn AS BLOB))<=${MAX_BYTES}`;
export type OpeningSource={id:number;owner_id:number;source_revision:number;pgn:string;pgn_bytes:Buffer;start_fen:string|null};
type Prefix=readonly Readonly<{san:string;fen:string}>[];
type Cached={digest:string;prefix:Prefix|null};
const cache=new WeakMap<Database.Database,Map<string,Cached>>();
const registered=new WeakMap<Database.Database,string>();
const DOMAIN='patzer-opening-prefix-v1',MAX_PREFIX_BYTES=4096;
export function registerOpeningExposureDatabase(db:Database.Database,secret:string){
  cache.delete(db);
  if(secret.length>=16)registered.set(db,secret);else registered.delete(db);
}
function explicitSetup(pgn:string):boolean{
  // Match only leading tag pairs (the chess.js PGN grammar), not quoted
  // examples inside a comment or the value of an unrelated header.
  const tag=/[ \t\r\n]*\[[ \t\r\n]*([A-Za-z]+)[ \t\r\n]*"([^"]*)"[ \t\r\n]*\]/gy;
  for(let match; (match=tag.exec(pgn));){
    const name=match[1]!.toLowerCase();
    if(name==='fen'||(name==='setup'&&match[2]==='1'))return true;
  }
  return false;
}

/** Exposure requires a nonempty legal main-line replay from the ordinary
 * initial position. This does not certify termination, outcome, player
 * identity or the stored ECO variation. Explicit setup/FEN tags (including
 * normal-board custom starts) are conservatively excluded. */
export function openingSourceShape(row:OpeningSource):boolean{
  return Number.isSafeInteger(row.id)&&row.id>0&&Number.isSafeInteger(row.owner_id)&&row.owner_id>0&&
    row.start_fen===null&&typeof row.pgn==='string'&&Buffer.isBuffer(row.pgn_bytes)&&row.pgn_bytes.length<=MAX_BYTES&&
    row.pgn_bytes.equals(Buffer.from(row.pgn,'utf8'))&&Number.isSafeInteger(row.source_revision)&&row.source_revision>=0&&!explicitSetup(row.pgn);
}
const sourceDigest=(row:OpeningSource)=>createHash('sha256')
  .update(JSON.stringify([DOMAIN,row.owner_id,row.id,row.source_revision])+'\0').update(row.pgn_bytes).digest('hex');
const signature=(secret:string,digest:string,json:string)=>createHmac('sha256',secret)
  .update(JSON.stringify([DOMAIN,digest,json])).digest('hex');
const signedReaders=new WeakMap<Database.Database,Database.Statement>();
function signedPrefix(db:Database.Database,row:OpeningSource,digest:string):Prefix|null{
  const secret=registered.get(db);if(!secret)return null;
  try{
    let stmt=signedReaders.get(db);
    if(!stmt){stmt=db.prepare(`SELECT prefix_json,signature FROM opening_source_prefixes WHERE game_id=? AND source_digest=?
      AND typeof(prefix_json)='text' AND length(CAST(prefix_json AS BLOB))<=${MAX_PREFIX_BYTES} AND length(signature)=64`);signedReaders.set(db,stmt);}
    const saved=stmt.get(row.id,digest) as {prefix_json:string;signature:string}|undefined;
    if(!saved||typeof saved.signature!=='string'||!/^[a-f0-9]{64}$/.test(saved.signature))return null;
    if(!timingSafeEqual(Buffer.from(saved.signature,'hex'),Buffer.from(signature(secret,digest,saved.prefix_json),'hex')))return null;
    const value=JSON.parse(saved.prefix_json) as Prefix;
    if(!Array.isArray(value)||value.length<1||value.length>OPENING_PREFIX_PLIES)return null;
    return Object.freeze(value.map(m=>Object.freeze(m)));
  }catch{return null;}
}
function prefixFromBoard(pgn:string,board:Chess):Prefix|null{
  if(Buffer.byteLength(pgn)>MAX_BYTES||Buffer.from(pgn).toString('utf8')!==pgn||explicitSetup(pgn))return null;
  const history=board.history({verbose:true});
  return history.length>0&&history.length<=MAX_PLIES&&history[0]!.before===STANDARD_OPENING_FEN
    ?Object.freeze(history.slice(0,OPENING_PREFIX_PLIES).map(m=>Object.freeze({san:m.san,fen:m.after}))):null;
}
// Only internally minted, immutable preparations may be persisted. The
// original board is returned for existing import metadata/validation, but
// changing it cannot change the captured proof.
export type PreparedOpening=Readonly<{pgnHash:string;prefix:Prefix}>;
const preparedProofs=new WeakSet<PreparedOpening>();
export function prepareOpeningReplay(pgn:string){
  const board=new Chess();board.loadPgn(pgn,{strict:false});
  const prefix=prefixFromBoard(pgn,board);
  const proof=prefix?Object.freeze({pgnHash:createHash('sha256').update(pgn).digest('hex'),prefix}):null;
  if(proof)preparedProofs.add(proof);
  return {board,proof};
}
const sourceColumns='g.id,g.user_id AS owner_id,g.source_revision,g.pgn,CAST(g.pgn AS BLOB) AS pgn_bytes,g.start_fen';
/** Called only during the authoritative import or explicit maintenance
 * transaction. Never trusts an insert ID without checking actual bytes. */
export function persistOpeningPrefix(db:Database.Database,id:number,owner:number,proof:PreparedOpening|null,expectedRevision?:number):boolean{
  const secret=registered.get(db);
  if(!secret||!proof||!preparedProofs.has(proof))return false;
  if(!db.inTransaction)throw Error('opening_prefix_requires_transaction');
  const row=db.prepare(`SELECT ${sourceColumns} FROM games g WHERE g.id=? AND g.user_id=? AND ${OPENING_SOURCE_SQL}`).get(id,owner) as OpeningSource|undefined;
  if(!row||!openingSourceShape(row)||(expectedRevision!==undefined&&row.source_revision!==expectedRevision)||
    createHash('sha256').update(row.pgn_bytes).digest('hex')!==proof.pgnHash)return false;
  const digest=sourceDigest(row),json=JSON.stringify(proof.prefix);
  if(Buffer.byteLength(json)>MAX_PREFIX_BYTES)return false;
  try{
    db.prepare(`INSERT INTO opening_source_prefixes(game_id,source_digest,prefix_json,signature) VALUES(?,?,?,?)
      ON CONFLICT(game_id) DO UPDATE SET source_digest=excluded.source_digest,prefix_json=excluded.prefix_json,signature=excluded.signature`)
      .run(id,digest,json,signature(secret,digest,json));
    return true;
  }catch(error){if(!db.inTransaction)throw error;return false;}
}
/** Explicit operator maintenance, not automatic startup or a read side
 * effect. Replay outside the writer lock; CAS exact source identity inside. */
export function materializeOpeningPrefixBatch(db:Database.Database,afterId=0,limit=50){
  if(!registered.has(db)||!Number.isSafeInteger(afterId)||afterId<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
    throw Error('invalid_opening_prefix_batch');
  const ids=db.prepare(`SELECT g.id FROM games g WHERE g.id>? AND ${OPENING_SOURCE_SQL} ORDER BY g.id LIMIT ?`).all(afterId,limit+1) as {id:number}[];
  const load=db.prepare(`SELECT ${sourceColumns} FROM games g WHERE g.id=? AND ${OPENING_SOURCE_SQL}`);
  let written=0,already=0,skipped=0;
  const page=ids.slice(0,limit);
  for(const {id} of page){
    const row=load.get(id) as OpeningSource|undefined;
    if(!row||!openingSourceShape(row)){skipped++;continue;}
    if(signedPrefix(db,row,sourceDigest(row))){already++;continue;}
    let proof:PreparedOpening|null;
    try{proof=prepareOpeningReplay(row.pgn).proof;}catch{skipped++;continue;}
    if(db.transaction(()=>persistOpeningPrefix(db,id,row.owner_id,proof,row.source_revision)).immediate())written++;else skipped++;
  }
  return {checked:page.length,written,already,skipped,last_id:page.at(-1)?.id??afterId,has_more:ids.length>limit};
}
export function openingPrefix(db:Database.Database,row:OpeningSource):Prefix|null{
  if(!openingSourceShape(row))return null;
  const key=JSON.stringify([row.owner_id,row.id]),digest=sourceDigest(row);
  let entries=cache.get(db);if(!entries){entries=new Map();cache.set(db,entries);}
  const found=entries.get(key);
  if(found?.digest===digest){entries.delete(key);entries.set(key,found);return found.prefix;}
  let prefix:Prefix|null=signedPrefix(db,row,digest);
  if(!prefix)try{prefix=prepareOpeningReplay(row.pgn).proof?.prefix??null;}catch{/* Invalid source cannot contribute exposure. */}
  entries.delete(key);entries.set(key,{digest,prefix});
  if(entries.size>CACHE_ENTRIES)entries.delete(entries.keys().next().value!);
  return prefix;
}

/** Request-local memo of a pure chess trajectory, not a game/analysis
 * attestation. Repeated exact short PGNs need not be replayed for every
 * saved game. Check each row's source shape and storage bytes first; the
 * caller still counts each row, checks its own evidence and stamps its own
 * identity. No cache reuse across scans or owners, no persisted proof writes.
 * Bound retained text to 128 * 4096 bytes plus at most 20 moves per entry. */
export class OpeningReplayMemo {
  private entries=new Map<string,Prefix|null>();
  constructor(private db:Database.Database){}
  read(row:OpeningSource):Prefix|null {
    if(!openingSourceShape(row))return null;
    if(row.pgn_bytes.length>4096)return openingPrefix(this.db,row);
    const key=row.owner_id+'\0'+row.pgn;
    if(this.entries.has(key)){
      const value=this.entries.get(key)!;
      this.entries.delete(key);this.entries.set(key,value);
      return value;
    }
    const value=openingPrefix(this.db,row);
    this.entries.set(key,value);
    if(this.entries.size>128)this.entries.delete(this.entries.keys().next().value!);
    return value;
  }
}

// Retrospective corroboration, not a claim about which importer originally
// supplied a code. The curated prefix is bounded; it does not establish the
// complete variation or engine evaluation. Keep stored-code cohort membership.
export type EcoEvidence={curated_prefix_match:number;pgn_header_only:number;unverified_stored:number};
const emptyEcoEvidence=():EcoEvidence=>({curated_prefix_match:0,pgn_header_only:0,unverified_stored:0});
function ecoEvidence(pgn:string,stored:string,prefix:Prefix|null):keyof EcoEvidence{
  let recognized:string|null=null;
  for(const move of prefix??[]){
    const found=lookupOpeningByEpd(fenToEpd(move.fen));
    if(found&&/^[A-E][0-9]{2}$/.test(found.eco))recognized=found.eco;
  }
  if(recognized===stored)return 'curated_prefix_match';
  // Only inspect leading tag pairs. A comment or a later quoted example
  // cannot supply PGN-header provenance. Conflicting duplicate tags are
  // unverified, not a basis for selecting one preferred header.
  const tag=/[ \t\r\n]*\[[ \t\r\n]*([A-Za-z]+)[ \t\r\n]*"([^"]*)"[ \t\r\n]*\]/gy;
  const headers:string[]=[];
  for(let m;(m=tag.exec(pgn));)if(m[1]!.toLowerCase()==='eco')headers.push(m[2]!);
  return headers.length===1&&headers[0]===stored?'pgn_header_only':'unverified_stored';
}
type Group={eco_evidence:EcoEvidence;eco:string;name:string;color:'white'|'black';played:number;wins:number;draws:number;losses:number;analyzed_games:number;accuracy_games:number;accuracySum:number};
export type OpeningPopulation={scope:'legal_standard_start_main_line';legal_replay:number;excluded_no_custom_start:number;known_side:number;stored_eco:number;grouped:number;known_result:number};
export type OpeningAnalysisRow=UserAnalysisRow&{evidence_bytes_pgn:Buffer;eco:string|null;game_opening_name:string|null};
export const OPENING_METADATA_COLUMNS=`
    CASE WHEN typeof(g.eco)='text' AND g.eco GLOB '[A-E][0-9][0-9]' THEN g.eco END AS eco,
    CASE WHEN typeof(g.opening_name)='text' AND length(CAST(g.opening_name AS BLOB))<=256 THEN NULLIF(g.opening_name,'') END AS game_opening_name`;

/** One streaming population pass shared with analysis metrics. A previously
 * admitted exact summary proves a nonempty legal trajectory (including the
 * admission ply limit). With no setup/FEN tag and no recorded custom start,
 * the parser necessarily loaded the ordinary initial position. Reuse that
 * proof; only absent/invalid analysis needs independent source replay. */
export class OpeningPopulationAccumulator {
  private coverage:OpeningPopulation={scope:'legal_standard_start_main_line',legal_replay:0,excluded_no_custom_start:0,known_side:0,stored_eco:0,grouped:0,known_result:0};
  private groups=new Map<string,Group>();
  private evidence=emptyEcoEvidence();
  private replay:OpeningReplayMemo;
  constructor(db:Database.Database){this.replay=new OpeningReplayMemo(db);}
  observe(row:OpeningAnalysisRow,summary:PersonalSummary|null){
    const source={id:row.game_id,owner_id:row.evidence_owner_id,source_revision:row.current_source_revision,pgn:row.pgn,pgn_bytes:row.evidence_bytes_pgn,start_fen:row.start_fen};
    const prefix=summary?null:this.replay.read(source);
    if(summary?!(summary.nonempty&&openingSourceShape(source)):!prefix)return;
    const {coverage,groups}=this;
    coverage.legal_replay++;
    const knownSide=row.user_color==='white'||row.user_color==='black';
    const knownResult=row.result==='win'||row.result==='draw'||row.result==='loss';
    if(knownSide)coverage.known_side++;
    if(row.eco)coverage.stored_eco++;
    if(knownResult)coverage.known_result++;
    if(!row.eco||!knownSide)return;
    coverage.grouped++;
    const key=JSON.stringify([row.eco,row.user_color]);
    let group=groups.get(key);
    const name=row.game_opening_name;
    if(!group){group={eco_evidence:emptyEcoEvidence(),eco:row.eco,name:name??'',color:row.user_color as Group['color'],played:0,wins:0,draws:0,losses:0,analyzed_games:0,accuracy_games:0,accuracySum:0};groups.set(key,group);}
    if(name&&(!group.name||Buffer.compare(Buffer.from(name),Buffer.from(group.name))<0))group.name=name;
    const evidence=ecoEvidence(row.pgn,row.eco,prefix??this.replay.read(source));
    group.eco_evidence[evidence]++;this.evidence[evidence]++;
    group.played++;
    if(row.result==='win')group.wins++;else if(row.result==='draw')group.draws++;else if(row.result==='loss')group.losses++;
    if(summary){group.analyzed_games++;if(summary.accuracy!==null){group.accuracy_games++;group.accuracySum+=summary.accuracy;}}
  }
  finish(noCustomStart:number){
    const coverage={...this.coverage,excluded_no_custom_start:noCustomStart-this.coverage.legal_replay};
    const top=[...this.groups.values()].sort((a,b)=>b.played-a.played||a.eco.localeCompare(b.eco)||a.color.localeCompare(b.color)).slice(0,10).map(({accuracySum,...g})=>{
      const known=g.wins+g.draws+g.losses;
      return {...g,name:g.name||g.eco,results_known:known,other_results:g.played-known,
        score_pct_known_results:known?Math.round(1000*(g.wins+g.draws/2)/known)/10:null,
        avg_accuracy:g.accuracy_games?Math.round(10*accuracySum/g.accuracy_games)/10:null};
    });
    return {coverage,top,eco_evidence:{...this.evidence}};
  }
}
