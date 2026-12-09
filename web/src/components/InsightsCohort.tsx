import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../api';

export type CohortCoverage={saved_total:number;no_recorded_custom_start:number;known_result:number;unknown_result:number;player_color_known:number;eco_recognized:number;identified_opponent:number;stored_analysis:number;current_analysis:number;measured_player_accuracy:number;evaluated_actor_moves:number;wins:number;draws:number;losses:number;unverified_analysis:number;missing_analysis:number};
export type CohortRates={score_pct_known_results:number|null;avg_accuracy:number|null};
export type OpeningPopulation={scope:'legal_standard_start_main_line';legal_replay:number;excluded_no_custom_start:number;known_side:number;stored_eco:number;grouped:number;known_result:number};
export type EcoEvidence={curated_prefix_match:number;pgn_header_only:number;unverified_stored:number};
type CohortResult=CohortRates&{opening_eco_evidence?:EcoEvidence;coverage:CohortCoverage;as_of_utc:string;opening_population?:OpeningPopulation};

export function EcoEvidenceLabel({data}:{data:EcoEvidence}){
  const {t}=useTranslation();
  return <p className="text-xs text-chesscom-600 dark:text-chesscom-300">{t('insights.cohort.ecoEvidence',{defaultValue:'{{matched}} curated prefix matches · {{header}} PGN header only · {{unknown}} unverified stored codes',matched:data.curated_prefix_match,header:data.pgn_header_only,unknown:data.unverified_stored})}</p>;
}

export function OpeningCoverage({data}:{data:OpeningPopulation}){
  const {t}=useTranslation();
  return <div className="space-y-1 text-xs text-chesscom-600 dark:text-chesscom-300">
    <p>{t('insights.cohort.openingReplay',{defaultValue:'{{legal}} legal standard-start replays · {{excluded}} excluded among games without a recorded custom start',legal:data.legal_replay,excluded:data.excluded_no_custom_start})}</p>
    <p>{t('insights.cohort.openingGroups',{defaultValue:'{{grouped}} with stored ECO and known side · ECO is not a verified variation',grouped:data.grouped})}</p>
  </div>;
}

export function MetricRates({data}:{data:CohortRates}){
  const {t}=useTranslation();
  return <p className="text-sm font-medium">{t('insights.cohort.score',{defaultValue:'Known-result score'})}: {data.score_pct_known_results===null?'—':data.score_pct_known_results+'%'} · {t('insights.cohort.accuracy',{defaultValue:'Measured accuracy'})}: {data.avg_accuracy===null?'—':data.avg_accuracy+'%'}</p>;
}

export function MetricCoverage({data}:{data:CohortCoverage}){
  const {t}=useTranslation();
  return <div className="text-xs text-chesscom-600 dark:text-chesscom-300 space-y-1">
    <p>{t('insights.cohort.population',{defaultValue:'{{saved}} saved · {{eligible}} without a recorded custom start',saved:data.saved_total,eligible:data.no_recorded_custom_start})}</p>
    <p>{t('insights.cohort.outcomes',{defaultValue:'{{known}} known results · {{unknown}} unknown · W/D/L {{wins}}/{{draws}}/{{losses}}',known:data.known_result,unknown:data.unknown_result,wins:data.wins,draws:data.draws,losses:data.losses})}</p>
    <p>{t('insights.cohort.measurement',{defaultValue:'{{current}} admitted analyses · {{measured}} measured accuracy · {{unverified}} unverified · {{missing}} missing',current:data.current_analysis,measured:data.measured_player_accuracy,unverified:data.unverified_analysis,missing:data.missing_analysis})}</p>
    <p>{t('insights.cohort.evaluatedMoves',{count:data.evaluated_actor_moves})}</p>
    <p>{t('insights.cohort.identity',{defaultValue:'{{side}} known sides · {{eco}} stored ECO codes · {{opponents}} identified opponents',side:data.player_color_known,eco:data.eco_recognized,opponents:data.identified_opponent})}</p>
  </div>;
}

/** On-demand separate cohort, not a silently filtered lifetime dashboard.
 * Edits clear the previous result; owner-keyed mount/query isolate accounts. */
export default function InsightsCohort({owner}:{owner:number}){
  const {t}=useTranslation();
  const [source,setSource]=useState('');
  const [submitted,setSubmitted]=useState<string|null>(null);
  const query=useQuery({queryKey:['insights-cohort',owner,submitted],enabled:submitted!==null,
    queryFn:({signal})=>api.get<CohortResult>('/api/insights/v2/cohort?'+submitted,{signal})});
  const fieldClass='w-full min-w-0 rounded border border-chesscom-300 bg-transparent px-2 py-2 text-sm dark:border-chesscom-600';
  return <section className="card p-4 space-y-3" aria-labelledby="cohort-heading">
    <h2 id="cohort-heading" className="text-sm font-semibold">{t('insights.cohort.title',{defaultValue:'Compare a game cohort'})}</h2>
    <p className="text-xs text-chesscom-500">{t('insights.cohort.help',{defaultValue:'Compare a selected group with the lifetime figures above. Dates use UTC game end times; the end date is excluded. ECO is a stored code, not a verified variation.'})}</p>
    <form className="space-y-3" onChange={()=>setSubmitted(null)} onSubmit={e=>{
      e.preventDefault();const params=new URLSearchParams();
      for(const [key,value] of new FormData(e.currentTarget))if(typeof value==='string'&&value.trim())params.set(key,value.trim());
      const next=params.toString();if(next===submitted)void query.refetch();else setSubmitted(next);
    }}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-xs space-y-1"><span>{t('review.libraryFilterLabel.source',{defaultValue:'Game source'})}</span><select aria-label={t('review.libraryFilterLabel.source',{defaultValue:'Game source'})} name="source" className={fieldClass} value={source} onChange={e=>setSource(e.target.value)}>{['','chesscom','lichess','played','pvp','imported'].map(v=><option key={v} value={v}>{t('review.libraryFilterOptions.source.'+(v||'all'))}</option>)}</select></label>
        <label className="text-xs space-y-1"><span>{t('review.libraryFilterLabel.time_class',{defaultValue:'Time class'})}</span><select aria-label={t('review.libraryFilterLabel.time_class',{defaultValue:'Time class'})} name="time_class" className={fieldClass}>{['','bullet','blitz','rapid','daily'].map(v=><option key={v} value={v}>{t('review.libraryFilterOptions.time_class.'+(v||'all'))}</option>)}<option value="classical">{t('insights.cohort.classical',{defaultValue:'Classical'})}</option><option value="correspondence">{t('insights.cohort.correspondence',{defaultValue:'Correspondence'})}</option><option value="other">{t('insights.tcOtherClass',{defaultValue:'Other / unspecified'})}</option></select></label>
        <label className="text-xs space-y-1"><span>{t('insights.cohort.side',{defaultValue:'Player side'})}</span><select aria-label={t('insights.cohort.side',{defaultValue:'Player side'})} name="player_color" className={fieldClass}><option value="">{t('insights.cohort.anySide',{defaultValue:'Any side'})}</option><option value="white">{t('openings.trainer.white',{defaultValue:'White'})}</option><option value="black">{t('openings.trainer.black',{defaultValue:'Black'})}</option></select></label>
        <label className="text-xs space-y-1"><span>ECO</span><input name="eco" className={fieldClass} pattern="[A-E][0-9]{2}" maxLength={3} placeholder="C20" /></label>
        <label className="text-xs space-y-1"><span>{t('insights.cohort.from',{defaultValue:'From UTC date (inclusive)'})}</span><input type="date" name="from_utc" className={fieldClass}/></label>
        <label className="text-xs space-y-1"><span>{t('insights.cohort.until',{defaultValue:'Until UTC date (exclusive)'})}</span><input type="date" name="until_utc" className={fieldClass}/></label>
        {(source==='chesscom'||source==='lichess')&&<label className="text-xs space-y-1"><span>{t('insights.cohort.opponent',{defaultValue:'Exact provider opponent username'})}</span><input name="opponent" className={fieldClass} maxLength={40} pattern="[A-Za-z0-9_\-]{2,40}" /></label>}
        {source==='pvp'&&<label className="text-xs space-y-1"><span>{t('insights.cohort.localOpponent',{defaultValue:'Local opponent ID (optional)'})}</span><input name="opponent_user_id" className={fieldClass} type="number" min={1} max={2147483647} step={1}/></label>}
      </div>
      <button className="btn-secondary min-h-11 text-sm" type="submit" disabled={submitted!==null&&query.isFetching}>{t('insights.cohort.compare',{defaultValue:'Compare selected games'})}</button>
    </form>
    {submitted!==null&&<div aria-live="polite" aria-busy={query.isFetching} className="space-y-2">
      {query.isFetching?<p role="status" className="text-xs">{t('insights.cohort.loading',{defaultValue:'Measuring selected games…'})}</p>:query.isError?<p role="alert" className="text-xs text-mistake">{t('insights.cohort.error',{defaultValue:'Could not measure this selection. Check the date range and retry.'})}</p>:query.data&&<>
        <MetricCoverage data={query.data.coverage}/>
        {query.data.opening_population&&<OpeningCoverage data={query.data.opening_population}/>}
        {query.data.opening_eco_evidence&&<EcoEvidenceLabel data={query.data.opening_eco_evidence}/>}
        {query.data.opening_population&&<Link className="text-sm underline" to={'/openings?'+submitted}>{t('insights.cohort.openRepertoire',{defaultValue:'Explore this cohort’s repertoire'})}</Link>}
        <MetricRates data={query.data}/>
        <p className="text-xs text-chesscom-500">{t('insights.cohort.descriptive',{defaultValue:'These are descriptive samples, not proof of skill or improvement.'})}</p>
      </>}
    </div>}
  </section>;
}
