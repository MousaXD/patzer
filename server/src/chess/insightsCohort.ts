import { db } from '../db.js';
import { CURRENT_USER_EVIDENCE_SQL, USER_ANALYSIS_COLUMNS } from './currentUserAnalysis.js';
import { personalAnalysisSummary, PHASES } from './personalAnalysisSummary.js';
import { phaseMeasurements } from './phaseMeasurements.js';
import { SCORING_VERSION } from './classifier.js';
import { OpeningPopulationAccumulator,OPENING_METADATA_COLUMNS,OPENING_SOURCE_SQL,type OpeningAnalysisRow } from './openingExposure.js';

export const SOURCES = ['chesscom','lichess','played','imported','pvp'] as const;
export const TIME_CLASSES = ['bullet','blitz','rapid','daily','classical','correspondence','other'] as const;
const SIDES = ['white','black'] as const;
export type CohortFilter = {
  source?: typeof SOURCES[number];
  time_class?: typeof TIME_CLASSES[number];
  player_color?: typeof SIDES[number];
  eco?: string;
  opponent?: string;
  opponent_user_id?: number;
  from_utc?: string;
  until_utc?: string;
};

// Calendar dates, not local timestamps. The upper bound is exclusive.
function utcDate(s:string) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;
  const d=new Date(s+'T00:00:00.000Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}

/** Strict, common REST/MCP query grammar. Reject duplicate/unknown keys and
 * unqualified opponent names rather than silently widening a selection. */
export function parseCohort(params:URLSearchParams):CohortFilter|null {
  const out:CohortFilter={};
  const seen=new Set<string>();
  for(const [k,v] of params){
    if(seen.has(k))return null;
    seen.add(k);
    switch(k){
      case 'source': if(!SOURCES.includes(v as CohortFilter['source']&string))return null;out.source=v as CohortFilter['source'];break;
      case 'time_class': if(!TIME_CLASSES.includes(v as CohortFilter['time_class']&string))return null;out.time_class=v as CohortFilter['time_class'];break;
      case 'player_color': if(!SIDES.includes(v as CohortFilter['player_color']&string))return null;out.player_color=v as CohortFilter['player_color'];break;
      case 'eco': if(!/^[A-E][0-9]{2}$/.test(v))return null;out.eco=v;break;
      case 'opponent': if(!/^[A-Za-z0-9_-]{2,40}$/.test(v))return null;out.opponent=v.toLowerCase();break;
      case 'opponent_user_id': if(!/^[1-9]\d*$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)>2147483647)return null;out.opponent_user_id=Number(v);break;
      case 'from_utc': case 'until_utc': if(!utcDate(v))return null;out[k]=v;break;
      default:return null;
    }
  }
  if(out.opponent&&(!out.source||!['chesscom','lichess'].includes(out.source)))return null;
  if(out.opponent_user_id&&out.source!=='pvp')return null;
  if(out.from_utc&&out.until_utc&&out.from_utc>=out.until_utc)return null;
  return out;
}

const actorName="CASE WHEN g.user_color='white' THEN g.black WHEN g.user_color='black' THEN g.white ELSE NULL END";
const recognizedEco="g.eco GLOB '[A-E][0-9][0-9]'";
const recognizedOpponent=`((g.source IN ('chesscom','lichess') AND length(trim(${actorName})) BETWEEN 2 AND 40 AND trim(${actorName}) NOT GLOB '*[^A-Za-z0-9_-]*') OR (g.source='pvp' AND g.opponent_user_id IS NOT NULL))`;
const knownResult="g.result IN ('win','draw','loss')";
const eligible='g.start_fen IS NULL';
export function cohortSelection(owner:number,filter:CohortFilter){
  const clauses=['g.user_id=?'];const values:(string|number)[]=[owner];
  const eq=(column:string,value:string|number|undefined)=>{if(value!==undefined){clauses.push(column+'=?');values.push(value);}};
  eq('g.source',filter.source);eq("COALESCE(NULLIF(g.time_class,''),'other')",filter.time_class);
  eq('g.user_color',filter.player_color);eq('g.eco',filter.eco);
  if(filter.opponent!==undefined){eq(`lower(trim(${actorName}))`,filter.opponent);clauses.push(recognizedOpponent);}
  eq('g.opponent_user_id',filter.opponent_user_id);
  if(filter.from_utc){clauses.push('julianday(g.end_time)>=julianday(?)');values.push(filter.from_utc);}
  if(filter.until_utc){clauses.push('julianday(g.end_time)<julianday(?)');values.push(filter.until_utc);}
  return {where:clauses.join(' AND '),values};
}

// These are metadata counts, not a claim that every recorded PGN is legal or
// that a stored ECO is independently corroborated. Never infer unknown actors.
export function cohortPopulation(owner:number,filter:CohortFilter={}){
  const {where,values}=cohortSelection(owner,filter);
  return db.prepare(`SELECT COUNT(*) AS saved_total,
    COUNT(CASE WHEN ${eligible} THEN 1 END) AS no_recorded_custom_start,
    COUNT(CASE WHEN ${eligible} AND ${knownResult} THEN 1 END) AS known_result,
    COUNT(CASE WHEN ${eligible} AND g.user_color IN ('white','black') THEN 1 END) AS player_color_known,
    COUNT(CASE WHEN ${eligible} AND ${recognizedEco} THEN 1 END) AS eco_recognized,
    COUNT(CASE WHEN ${eligible} AND ${recognizedOpponent} THEN 1 END) AS identified_opponent,
    COUNT(CASE WHEN ${eligible} AND g.result='win' THEN 1 END) AS wins,
    COUNT(CASE WHEN ${eligible} AND g.result='draw' THEN 1 END) AS draws,
    COUNT(CASE WHEN ${eligible} AND g.result='loss' THEN 1 END) AS losses,
    COUNT(CASE WHEN ${eligible} AND a.game_id IS NOT NULL THEN 1 END) AS stored_analysis
    FROM games g LEFT JOIN analyses a ON a.game_id=g.id WHERE ${where}`).get(...values) as {
      saved_total:number;no_recorded_custom_start:number;known_result:number;player_color_known:number;
      eco_recognized:number;identified_opponent:number;wins:number;draws:number;losses:number;stored_analysis:number;
    };
}

export function cohortCoverage(population:ReturnType<typeof cohortPopulation>,admitted:number,measured:number,evaluatedActorMoves:number){
  return {...population,current_analysis:admitted,measured_player_accuracy:measured,
    evaluated_actor_moves:evaluatedActorMoves,
    unknown_result:population.no_recorded_custom_start-population.known_result,
    unverified_analysis:population.stored_analysis-admitted,
    missing_analysis:population.no_recorded_custom_start-population.stored_analysis};
}

const round=(n:number)=>Math.round(n*10)/10;
export function cohortRates(population:ReturnType<typeof cohortPopulation>,measured:number,accuracySum:number){
  return {score_pct_known_results:population.known_result?round(100*(population.wins+population.draws/2)/population.known_result):null,
    avg_accuracy:measured?round(accuracySum/measured):null};
}

/** The exact same admitted game summary as lifetime Insights. No analysis is
 * initiated and no historical evidence is changed. The selected cohort and
 * metadata/measurement counts are read in a single SQLite snapshot. */
export function cohortInsights(owner:number,filter:CohortFilter){
  return db.transaction(()=>{
    const population=cohortPopulation(owner,filter);
    const {where,values}=cohortSelection(owner,filter);
    const openingExposure=new OpeningPopulationAccumulator(db);
    const rows=db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS},${OPENING_METADATA_COLUMNS} FROM games g LEFT JOIN analyses a ON a.game_id=g.id AND (${CURRENT_USER_EVIDENCE_SQL})
      WHERE ${where} AND ${OPENING_SOURCE_SQL} ORDER BY g.end_time DESC,g.id DESC`).iterate(...values) as IterableIterator<OpeningAnalysisRow>;
    let admitted=0,measured=0,accuracySum=0,evaluatedActorMoves=0;
    const phases={opening:{sum:0,n:0},middlegame:{sum:0,n:0},endgame:{sum:0,n:0}};
    for(const row of rows){
      const s=row.analysis_generation===null?null:personalAnalysisSummary(row,db);
      openingExposure.observe(row,s);if(!s)continue;
      admitted++;evaluatedActorMoves+=Object.values(s.quality).reduce((a,b)=>a+b,0);
      if(s.accuracy!==null){measured++;accuracySum+=s.accuracy;}
      for(const p of PHASES){const a=s.phaseAccuracy[p];if(a!==undefined){phases[p].sum+=a;phases[p].n++;}}
    }
    const openings=openingExposure.finish(population.no_recorded_custom_start);
    return {schema_version:1,scope:'owner_game_cohort',filters:filter,as_of_utc:new Date().toISOString(),
      semantics:{population:'saved_games_without_recorded_custom_start',date_basis:'utc_end_time_inclusive_from_exclusive_until',
        opening_origin:'stored_eco_not_verified_variation',rating_origin:'not_included',scoring_version:SCORING_VERSION},
      coverage:cohortCoverage(population,admitted,measured,evaluatedActorMoves),
      opening_population:openings.coverage,
      opening_eco_evidence:openings.eco_evidence,
      opening_repertoire:openings.top.map(({name,...row})=>row),
      ...cohortRates(population,measured,accuracySum),
      phase_measurements:phaseMeasurements(phases),
      phase_accuracy:phaseMeasurements(phases).phases,
      truncated:false};
  })();
}
