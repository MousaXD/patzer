import { Chess } from 'chess.js';
import { createHash } from 'node:crypto';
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
  return row.start_fen===null&&typeof row.pgn==='string'&&Buffer.isBuffer(row.pgn_bytes)&&row.pgn_bytes.length<=MAX_BYTES&&
    row.pgn_bytes.equals(Buffer.from(row.pgn,'utf8'))&&Number.isSafeInteger(row.source_revision)&&row.source_revision>=0&&!explicitSetup(row.pgn);
}
export function openingPrefix(db:Database.Database,row:OpeningSource):Prefix|null{
  if(!openingSourceShape(row))return null;
  const key=JSON.stringify([row.owner_id,row.id]),digest=createHash('sha256').update(String(row.source_revision)+'\0').update(row.pgn_bytes).digest('hex');
  let entries=cache.get(db);if(!entries){entries=new Map();cache.set(db,entries);}
  const found=entries.get(key);
  if(found?.digest===digest){entries.delete(key);entries.set(key,found);return found.prefix;}
  let prefix:Prefix|null=null;
  try{
    const board=new Chess();board.loadPgn(row.pgn,{strict:false});
    const history=board.history({verbose:true});
    if(history.length>0&&history.length<=MAX_PLIES&&history[0]!.before===STANDARD_OPENING_FEN)
      prefix=Object.freeze(history.slice(0,OPENING_PREFIX_PLIES).map(m=>Object.freeze({san:m.san,fen:m.after})));
  }catch{/* Invalid source cannot contribute exposure. */}
  entries.delete(key);entries.set(key,{digest,prefix});
  if(entries.size>CACHE_ENTRIES)entries.delete(entries.keys().next().value!);
  return prefix;
}

type Group={eco:string;name:string;color:'white'|'black';played:number;wins:number;draws:number;losses:number;analyzed_games:number;accuracy_games:number;accuracySum:number};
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
  constructor(private db:Database.Database){}
  observe(row:OpeningAnalysisRow,summary:PersonalSummary|null){
    const source={id:row.game_id,owner_id:row.evidence_owner_id,source_revision:row.current_source_revision,pgn:row.pgn,pgn_bytes:row.evidence_bytes_pgn,start_fen:row.start_fen};
    if(summary?!(summary.nonempty&&openingSourceShape(source)):!openingPrefix(this.db,source))return;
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
    if(!group){group={eco:row.eco,name:name??'',color:row.user_color as Group['color'],played:0,wins:0,draws:0,losses:0,analyzed_games:0,accuracy_games:0,accuracySum:0};groups.set(key,group);}
    if(name&&(!group.name||Buffer.compare(Buffer.from(name),Buffer.from(group.name))<0))group.name=name;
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
    return {coverage,top};
  }
}
