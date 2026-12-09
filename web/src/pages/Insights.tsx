// Insights v2 — the "Beyond Chess.com" analytics page. Activity heatmap,
// rating trajectory, opening repertoire, mistake taxonomy, time-class breakdown.
// All charts are inline SVG (no extra deps); calls /api/insights/v2.

import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { resolveDynamicIcon } from '../lib/iconMap';
import { Activity, BarChart3, Target, TrendingUp, Flame, AlertTriangle, BookOpen, Award, Lock, Sparkles, ChevronRight } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../state/auth';
import type { Classification } from '../types';
import ClassificationIcon from '../components/ClassificationIcon';
import { movePrefixFromFen } from '../components/review/moveHistoryModel';
import { buildActivityGrid } from '../lib/insightsActivity';
import { condenseRatingHistory, ratingHistorySeries } from '../lib/ratingHistory';
import InsightsCohort,{MetricCoverage,MetricRates,OpeningCoverage,EcoEvidenceLabel,type EcoEvidence,type CohortCoverage,type OpeningPopulation} from '../components/InsightsCohort';

type Achievement = {
  id: string;
  title: string;
  description: string;
  icon: string;
  category: 'milestone' | 'mastery' | 'tactics' | 'streaks' | 'learning';
  unlocked: boolean;
  unlocked_at: string | null;
  progress: number;
  target: number;
};

type Color = 'white' | 'black';
interface OpeningRow { eco_evidence?:EcoEvidence; eco: string; name: string; color: Color; played: number; wins: number; draws: number; losses: number; analyzed_games?: number; accuracy_games?: number; avg_accuracy: number | null }
type PatternExample={game_id:number;ply:number;san:string;source_revision:number;analysis_generation:number;analysis_epoch:number;practice_available:boolean};
interface InsightsV2 {
  pattern_evidence?:{version:number;denominator:string;missed_opportunities?:{mate_line:{tagged_moves:number;affected_games:number};other:{tagged_moves:number;affected_games:number}};categories:Record<string,{affected_games:number;eligible_games:number;tagged_moves:number;eligible_user_moves:number;opportunity_moves?:number|null;opportunity_games?:number|null;examples:PatternExample[];practice_example:PatternExample|null}>};
  retention?:{scope:string;study_day:string|null;timezone:string|null;
    activity?:{scope:'counted_study_day_receipts';since:string;through:string;window_days:number;days:{day:string;personal:number;openings:number;tactics_daily:number;tactics_recall:number}[]};
    personal:{counted:number;checked_lines:number;checked_alternatives:number;first_failures?:{move:number;hint:number;reveal:number;unknown:number}};tactics:{scheduled:number;due:number;events:{counted:number;verified_solves:number}};openings:{scheduled:number;events:{counted:number;first_answer_correct:number;corrected_after_retry:number}}};
  games_total: number;
  games_eligible?: number;
  games_analyzed: number;
  coverage?:CohortCoverage;
  score_pct_known_results?:number|null;
  avg_accuracy?:number|null;
  personal_puzzle_positions?: boolean;
  activity_heatmap: { day: string; games: number; wins: number }[];
  rating_trajectory: Record<string, { t: string; r: number }[]>;
  rating_trajectory_counts?: Record<string,number>;
  time_class_stats: Record<string, { games: number; results_known?:number; other_results?:number; wins: number; draws: number; losses: number; analyzed_games?: number; accuracy_games?: number; avg_accuracy: number | null }>;
  opening_repertoire: OpeningRow[];
  opening_population?:OpeningPopulation;
  opening_eco_evidence?:EcoEvidence;
  mistake_taxonomy: {
    hung_pieces: number; back_rank: number; missed_mate: number;
    opening_pitfalls: number; endgame_drift: number;
    one_move_blunders: number; promising_to_losing: number;
  };
  phase_accuracy: { opening: number; middlegame: number; endgame: number };
  phase_samples?: { opening: number; middlegame: number; endgame: number };
  phase_measurements?: {version:1;unit:"percent";denominator:"games_with_measured_player_phase";phases:Record<"opening"|"middlegame"|"endgame",{samples:number;accuracy:number|null}>};
  accuracy_trend: { t: string; acc: number; result: string | null }[];
  move_quality?: {
    counts: Record<string, number>;
    brilliant: { game_id: number; ply: number; san: string; move_number?:number; side?:'white'|'black'; fen_before?: string; end_time: string | null; opponent: string }[];
  };
}

export default function Insights() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['insights-v2', user?.id],
    enabled: user?.id != null,
    queryFn: () => api.get<InsightsV2>('/api/insights/v2'),
  });
  const {
    data: achievementsData, isPending: achievementsPending,
    isError: achievementsError, refetch: refetchAchievements,
  } = useQuery({
    queryKey: ['achievements', user?.id],
    enabled: user?.id != null,
    queryFn: () => api.get<{ achievements: Achievement[] }>('/api/achievements'),
  });

  // Anchor-scroll into #achievements when the route hash is present.
  const achievementsRef = useRef<HTMLElement | null>(null) as React.MutableRefObject<HTMLElement | null>;
  const location = useLocation();
  useEffect(() => {
    if (location.hash !== '#achievements') return;
    // Wait a tick so the section has rendered.
    const id = window.setTimeout(() => {
      achievementsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return () => window.clearTimeout(id);
  }, [location.hash, achievementsData]);

  if (isLoading) return <Skeleton />;
  if (isError) return (
    <div role="alert" className="card mx-auto flex max-w-xl flex-col items-center gap-3 p-8 text-center">
      <AlertTriangle className="h-7 w-7 text-mistake" aria-hidden="true" />
      <h1 className="text-base font-semibold">{t('insights.loadFailed', { defaultValue: 'Insights are temporarily unavailable' })}</h1>
      <p className="text-sm text-chesscom-500">{t('insights.retryHint', { defaultValue: 'Your games are safe. Please retry loading your statistics.' })}</p>
      <button type="button" onClick={() => void refetch()} className="btn-primary text-sm">{t('common.retry', { defaultValue: 'Retry' })}</button>
    </div>
  );
  if (!data || (data.games_total === 0&&!data.retention?.tactics.events.counted&&!data.retention?.openings.events.counted)) {
    return (
      <div className="card flex flex-col items-center gap-2 p-10 text-center">
        <BarChart3 className="h-8 w-8 text-chesscom-400" />
        <div className="text-base font-semibold">{t('insights.empty', { defaultValue: 'No insights yet' })}</div>
        <div className="max-w-md text-sm text-chesscom-500">{t('insights.emptyDesc', { defaultValue: 'Play a game or import your history to see your results here. Analyze saved games to explore move quality and mistakes.' })}</div>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Link to="/play" className="btn-primary text-sm">{t('home.playTitle', { defaultValue: 'Play a game' })}</Link>
          <Link to="/review" className="btn-secondary text-sm">{t('review.title', { defaultValue: 'Game Library' })}</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="page-h1">{t('insights.title', { defaultValue: 'Insights' })}</h1>
        <p className="page-sub">{t('insights.historyCoverage', {
          defaultValue: '{{total}} saved games · {{analyzed}} analyzed',
          total: data.games_total, analyzed: data.games_analyzed,
        })}</p>
        <p className="mt-1 text-xs text-chesscom-500 dark:text-chesscom-400">
          {t('insights.statisticsCoverage', {
            defaultValue: 'Saved games include custom positions. Statistics below exclude games marked as custom-start; opening rows include ECO-tagged games with a known side. Accuracy and move quality require current admitted analysis.',
          })}
        </p>
        {!data.coverage&&data.games_eligible !== undefined && <p className="mt-1 text-xs text-chesscom-500 dark:text-chesscom-400">{t('insights.eligibleCoverage',{defaultValue:'{{count}} saved games without a recorded custom start.',count:data.games_eligible})}</p>}
        {data.coverage&&<MetricCoverage data={data.coverage}/>}
        {data.score_pct_known_results!==undefined&&data.avg_accuracy!==undefined&&<MetricRates data={{score_pct_known_results:data.score_pct_known_results,avg_accuracy:data.avg_accuracy}}/>}
      </header>

      {data.coverage&&user?.id!=null&&<InsightsCohort key={user.id} owner={user.id}/>}

      {/* Facts from current-version analyses, translated into a next action. */}
      <NextStepCard data={data} />

      {data.retention&&<RetentionCard data={data.retention}/>}

      {/* Achievements */}
      <AchievementsSection sectionRef={achievementsRef} achievements={achievementsData?.achievements ?? null}
        loading={achievementsPending} error={achievementsError} retry={() => void refetchAchievements()} />

      {/* Phase accuracy + Time-class breakdown side-by-side */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.games_analyzed ? <PhaseAccuracyCard data={data.phase_accuracy} samples={data.phase_samples} measurements={data.phase_measurements} /> : (
          <div className="card flex flex-col justify-center gap-2 p-4">
            <h2 className="text-sm font-semibold">Accuracy requires game analysis</h2>
            <p className="text-xs text-chesscom-500">Your results are already counted below. Analyze a game to unlock move-level accuracy and mistakes.</p>
            <Link to="/review" className="btn-secondary w-fit text-xs">Review games</Link>
          </div>
        )}
        <TimeClassCard data={data.time_class_stats} />
      </div>

      {data.games_analyzed > 0 && data.move_quality && <MoveQualityCard data={data.move_quality} />}

      {/* Activity heatmap */}
      <ActivityHeatmap data={data.activity_heatmap} />

      {/* Rating trajectory + accuracy trend */}
      <div className="grid gap-4 md:grid-cols-2">
        <RatingTrajectoryCard data={data.rating_trajectory} counts={data.rating_trajectory_counts} />
        {data.games_analyzed > 0 && <AccuracyTrendCard data={data.accuracy_trend} />}
      </div>

      {/* Mistake taxonomy + Opening repertoire */}
      <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
        {data.games_analyzed > 0 && <MistakeTaxonomyCard data={data.mistake_taxonomy} evidence={data.pattern_evidence} />}
        <OpeningRepertoireCard data={data.opening_repertoire} population={data.opening_population} evidence={data.opening_eco_evidence} />
      </div>
    </div>
  );
}

function RetentionCard({data}:{data:NonNullable<InsightsV2['retention']>}){
  const {t}=useTranslation();
  return <section className="card p-4 space-y-3" aria-labelledby="retention-heading">
    <h2 id="retention-heading" className="text-sm font-semibold">{t('insights.retentionTitle',{defaultValue:'Recorded learning history'})}</h2>
    <p className="text-xs text-chesscom-500">{t('insights.retentionScope',{defaultValue:'Acknowledged practice observations, not proof of mastery or improved playing strength.'})}</p>
    {data.study_day&&<p className="text-xs">{data.study_day} · {data.timezone}</p>}
    <div className="grid gap-3 sm:grid-cols-3 text-sm">
      <div><p className="font-semibold">{t('insights.personalRecall',{defaultValue:'Personal practice'})}</p><p>{data.personal.checked_lines} {t('insights.checkedLines',{defaultValue:'checked lines'})} · {data.personal.checked_alternatives} {t('insights.checkedAlternatives',{defaultValue:'checked alternatives'})}</p>{data.personal.first_failures&&<p className="text-xs text-chesscom-500">{t('train.mine.firstFailureSummary',{...data.personal.first_failures})}</p>}<Link to="/train" className="underline">{t('insights.practicePositions',{defaultValue:'Practice positions'})}</Link></div>
      <div><p className="font-semibold">{t('insights.tacticsRecall',{defaultValue:'Unrated tactics recall'})}</p><p>{data.tactics.events.verified_solves} {t('insights.checkedSolves',{defaultValue:'checked solves'})} · {data.tactics.due} {t('insights.due',{defaultValue:'due'})}</p><Link to="/train?tab=puzzles" className="underline">{t('insights.openTactics',{defaultValue:'Open tactics'})}</Link></div>
      <div><p className="font-semibold">{t('insights.openingRecall',{defaultValue:'Opening recall'})}</p><p>{data.openings.events.first_answer_correct} {t('insights.firstAnswer',{defaultValue:'correct first answers'})} · {data.openings.events.corrected_after_retry} {t('insights.assisted',{defaultValue:'correct after retry'})}</p><Link to="/openings?tab=trainer" className="underline">{t('insights.openOpeningTrainer',{defaultValue:'Opening trainer'})}</Link></div>
    </div>
    {data.activity&&<details className="text-xs text-chesscom-600 dark:text-chesscom-300">
      <summary className="cursor-pointer font-medium">{t('insights.activityDays',{defaultValue:'Study-day activity (past {{count}} days)',count:data.activity.window_days})}</summary>
      <p className="mt-2 text-chesscom-500">{t('insights.activityScope',{defaultValue:'Counted personal practice, opening attempts, daily tactics and opt-in tactics recall, grouped by recorded study day. Regular tactics without an assigned study day are excluded.'})}</p>
      {data.activity.days.length===0?<p className="mt-2">{t('insights.noStudyDayActivity',{defaultValue:'No counted study-day events in this window.'})}</p>:
        <div className="mt-2 max-h-60 overflow-auto"><table className="w-full min-w-[22rem] text-left tabular-nums">
          <thead><tr><th className="py-1 pr-2">{t('insights.studyDay',{defaultValue:'Study day'})}</th><th className="px-2">{t('insights.personalShort',{defaultValue:'Personal'})}</th><th className="px-2">{t('insights.openingsShort',{defaultValue:'Openings'})}</th><th className="px-2">{t('insights.dailyShort',{defaultValue:'Daily tactics'})}</th><th className="pl-2">{t('insights.recallShort',{defaultValue:'Recall'})}</th></tr></thead>
          <tbody>{data.activity.days.map(day=><tr key={day.day} className="border-t border-chesscom-200 dark:border-chesscom-700"><th className="py-1 pr-2 font-medium">{day.day}</th><td className="px-2">{day.personal}</td><td className="px-2">{day.openings}</td><td className="px-2">{day.tactics_daily}</td><td className="pl-2">{day.tactics_recall}</td></tr>)}</tbody>
        </table></div>}
    </details>}
  </section>;
}

/** The categories are counted from analyzed moves; one move can match more than one. */
function NextStepCard({ data }: { data: InsightsV2 }) {
  const { t } = useTranslation();
  const patterns: { key: keyof InsightsV2['mistake_taxonomy']; label: string }[] = [
    { key: 'hung_pieces', label: t('insights.tax.hung', { defaultValue: 'High-cost mistakes' }) },
    { key: 'one_move_blunders', label: t('insights.tax.oneMove', { defaultValue: 'One-move blunders' }) },
    { key: 'back_rank', label: t('insights.tax.backRankSignature', { defaultValue: 'Back-rank risk signature' }) },
    { key: 'missed_mate', label: t('insights.tax.missedOpportunity', { defaultValue: 'Missed opportunities' }) },
    { key: 'opening_pitfalls', label: t('insights.tax.openingTrap', { defaultValue: 'Opening mistakes' }) },
    { key: 'endgame_drift', label: t('insights.tax.endgameDrift', { defaultValue: 'Endgame drift' }) },
    { key: 'promising_to_losing', label: t('insights.tax.promisingLosing', { defaultValue: 'Squandered advantages' }) },
  ];
  const evidence=(key:string)=>data.pattern_evidence?.categories[key];
  const ranked=patterns.filter(p=>data.mistake_taxonomy[p.key]>0).sort((a,b)=>(evidence(b.key)?.affected_games??0)-(evidence(a.key)?.affected_games??0)||data.mistake_taxonomy[b.key]-data.mistake_taxonomy[a.key]);
  const leading=ranked[0]??null;
  const count=leading?data.mistake_taxonomy[leading.key]:0;
  const support=leading?evidence(leading.key):undefined;
  const practice=support?.practice_example;
  const recurring=!!support&&support.affected_games>=3&&support.eligible_games>=3&&!!practice;
  const practiceHref=practice?'/train?'+new URLSearchParams({game_id:String(practice.game_id),ply:String(practice.ply),source_revision:String(practice.source_revision),analysis_generation:String(practice.analysis_generation),analysis_epoch:String(practice.analysis_epoch)}).toString():null;

  return (
    <section className="card border-board-dark/25 p-4 sm:p-5" aria-labelledby="insights-next-step">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-board-dark">
            <Target className="h-4 w-4" aria-hidden="true" />
            <h2 id="insights-next-step">{t('insights.nextStep', { defaultValue: 'Your next chess step' })}</h2>
          </div>
          {leading ? (
            <>
              <p className="text-base font-semibold text-chesscom-900 dark:text-chesscom-100">{leading.label}</p>
              <p className="text-sm text-chesscom-600 dark:text-chesscom-300">
                {t('insights.nextPattern', {
                  defaultValue: '{{count}} tagged moves across your analyzed games. This is a listed pattern to investigate.',
                  count,
                })}
              </p>
              {support&&<p className="text-sm">{t('insights.patternCoverage',{defaultValue:'{{affected}} of {{eligible}} measured games · {{moves}} of {{total}} measured player moves tagged.',affected:support.affected_games,eligible:support.eligible_games,moves:support.tagged_moves,total:support.eligible_user_moves})}</p>}
              {support?.opportunity_moves!=null&&<p className="text-xs">{support.opportunity_games!=null?t('insights.phaseOpportunityGames',{defaultValue:'{{games}} games with {{moves}} measured player moves in this phase.',games:support.opportunity_games,moves:support.opportunity_moves}):t('insights.phaseOpportunity',{defaultValue:'{{count}} measured player moves in this phase.',count:support.opportunity_moves})}</p>}
              {support&&<p className="text-xs">{recurring?t('insights.recurringEvidence',{defaultValue:'Repeated across separate games; worth focused practice.'}):t('insights.insufficientRecurrence',{defaultValue:'Worth investigating; not enough evidence for a focused recurring-weakness recommendation.'})}</p>}
              {support&&support.examples.length>0&&<div className="flex flex-wrap gap-2">{support.examples.slice(0,3).map(example=><Link key={example.game_id} to={`/review/${example.game_id}?ply=${example.ply}`} className="underline text-xs">{t('insights.patternExample',{defaultValue:'Review game {{game}}, ply {{ply}}',game:example.game_id,ply:example.ply})}</Link>)}</div>}
              <p className="text-xs text-chesscom-500">{t('insights.nextPatternCaveat', { defaultValue: 'Categories are based on move analysis and can overlap; this does not automatically mean a recurring habit.' })}</p>
            </>
          ) : (
            <>
              <p className="text-base font-semibold text-chesscom-900 dark:text-chesscom-100">
                {data.games_analyzed === 0
                  ? t('insights.nextAnalyzeTitle', { defaultValue: 'Review a game to find useful practice positions' })
                  : t('insights.nextNoPatternTitle', { defaultValue: 'No major mistake category recorded yet' })}
              </p>
              <p className="text-sm text-chesscom-600 dark:text-chesscom-300">
                {data.games_analyzed === 0
                  ? t('insights.nextAnalyzeDesc', { defaultValue: 'Your results are available now. Analyze a saved game to unlock personal mistake patterns and practice positions.' })
                  : t('insights.nextNoPatternDesc', { defaultValue: 'Keep analyzing games and use practice to build confidence. A missing pattern here is not a performance score.' })}
              </p>
            </>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 sm:max-w-[14rem] sm:justify-end">
          {recurring&&practiceHref&&<Link to={practiceHref} className="btn-primary text-sm">{t('insights.practicePattern',{defaultValue:'Practice a matching position'})}</Link>}
          {!recurring&&data.games_analyzed > 0 && (data.personal_puzzle_positions
            ? <Link to="/train" className="btn-primary text-sm">{t('insights.explorePositions', { defaultValue: 'Explore my positions' })}</Link>
            : <Link to="/train?tab=puzzles" className="btn-primary text-sm">{t('insights.tryTactics', { defaultValue: 'Try tactical puzzles' })}</Link>)}
          <Link to="/review" className={data.games_analyzed > 0 ? 'btn-secondary text-sm' : 'btn-primary text-sm'}>{t('review.title', { defaultValue: 'Review games' })}</Link>
          <Link to="/learn" className="btn-ghost text-sm">{t('learn.title', { defaultValue: 'Explore lessons' })} <ChevronRight className="h-4 w-4" aria-hidden="true" /></Link>
        </div>
      </div>
    </section>
  );
}

/* ───── Move quality ───────────────────────────────────────────────────── */
// Your moves by classification (chess.com's colors), and your brilliant
// moves to jump back to. Tailwind needs the class names spelled out.
const QUALITY_ROWS: { key: Classification; bar: string }[] = [
  { key: 'brilliant', bar: 'bg-move-brilliant' },
  { key: 'great', bar: 'bg-move-great' },
  { key: 'best', bar: 'bg-move-best' },
  { key: 'excellent', bar: 'bg-move-excellent' },
  { key: 'good', bar: 'bg-move-good' },
  { key: 'book', bar: 'bg-move-book' },
  { key: 'inaccuracy', bar: 'bg-move-inaccuracy' },
  { key: 'mistake', bar: 'bg-move-mistake' },
  { key: 'miss', bar: 'bg-move-miss' },
  { key: 'blunder', bar: 'bg-move-blunder' },
  { key: 'forced', bar: 'bg-move-forced' },
];

function MoveQualityCard({ data }: { data: NonNullable<InsightsV2['move_quality']> }) {
  const { t, i18n } = useTranslation();
  const total = QUALITY_ROWS.reduce((sum, r) => sum + (data.counts[r.key] ?? 0), 0);
  const max = Math.max(1, ...QUALITY_ROWS.map((r) => data.counts[r.key] ?? 0));
  const date = (s: string | null) => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString(i18n.language) : '');
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-move-brilliant" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.moveQuality')}</h2>
        <span className="ml-auto text-[11px] text-chesscom-400">{t('insights.moveQualityTotal', { count: total })}</span>
      </div>
      <div className="grid gap-5 md:grid-cols-[1.2fr_1fr]">
        <div className="space-y-1.5">
          {QUALITY_ROWS.map((r) => {
            const n = data.counts[r.key] ?? 0;
            return (
              <div key={r.key} className="flex items-center gap-2 text-xs">
                <ClassificationIcon classification={r.key} size={24} />
                <span className="w-28 shrink-0 truncate text-chesscom-700 dark:text-chesscom-200">{t(`classification.${r.key}`)}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700/60">
                  <div className={`h-full rounded-full ${r.bar}`} style={{ width: `${(n / max) * 100}%` }} />
                </div>
                <span className="w-10 shrink-0 text-right font-mono tabular-nums text-chesscom-900 dark:text-chesscom-100">{n}</span>
                <span className="w-10 shrink-0 text-right font-mono tabular-nums text-chesscom-400">{total ? `${Math.round((n / total) * 100)}%` : '—'}</span>
              </div>
            );
          })}
        </div>
        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.brilliantMoves')}</div>
          {data.brilliant.length === 0 ? (
            <div className="rounded-md bg-chesscom-50/70 p-3 text-xs text-chesscom-500 dark:bg-chesscom-900/40">{t('insights.noBrilliant')}</div>
          ) : (
            <ul className="space-y-1">
              {data.brilliant.map((b) => (
                <li key={`${b.game_id}-${b.ply}`}>
                  <Link
                    to={`/review/${b.game_id}?ply=${b.ply}`}
                    className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-chesscom-100 dark:hover:bg-chesscom-700/40"
                  >
                    <span className="font-mono font-semibold text-move-brilliant">{Number.isSafeInteger(b.move_number) && b.move_number! > 0 && (b.side === 'white' || b.side === 'black')
                      ? `${b.move_number}${b.side === 'white' ? '.' : '…'}` : movePrefixFromFen(b.fen_before) ?? `#${b.ply} · `}{b.san}!!</span>
                    <span className="truncate text-chesscom-600 dark:text-chesscom-300">{t('insights.vsOpponent', { name: b.opponent })}</span>
                    <span className="ml-auto shrink-0 text-chesscom-400">{date(b.end_time)}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-chesscom-400 transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

/* ───── Phase accuracy ─────────────────────────────────────────────────── */
function PhaseAccuracyCard({ data, samples, measurements }: {
  data: InsightsV2['phase_accuracy']; samples?: InsightsV2['phase_samples']; measurements?:InsightsV2['phase_measurements'];
}) {
  const { t } = useTranslation();
  const phase=(key:"opening"|"middlegame"|"endgame")=>measurements?.version===1?measurements.phases[key]:{accuracy:data[key],samples:samples?.[key]??0};
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <Target className="h-4 w-4 text-gold-500" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.phaseAccuracy', { defaultValue: 'Phase accuracy' })}</h2>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <PhaseStat label={t('review.opening', { defaultValue: 'Opening' })} value={phase("opening").accuracy} samples={phase("opening").samples} />
        <PhaseStat label={t('review.middlegame', { defaultValue: 'Middlegame' })} value={phase("middlegame").accuracy} samples={phase("middlegame").samples} />
        <PhaseStat label={t('review.endgame', { defaultValue: 'Endgame' })} value={phase("endgame").accuracy} samples={phase("endgame").samples} />
      </div>
      <p className="mt-3 text-xs text-chesscom-500">{t('insights.phaseCoverage', { defaultValue: 'Each score averages analyzed games with moves in that phase. A dash means there are no measured games for that phase.' })}</p>
    </section>
  );
}

function PhaseStat({ label, value, samples }: { label: string; value: number|null; samples: number }) {
  const { t } = useTranslation();
  const measured = samples > 0 && value!==null && Number.isFinite(value);
  const tone = !measured ? 'text-chesscom-400' : value >= 80 ? 'text-board-dark' : value >= 60 ? 'text-gold-600' : 'text-mistake';
  return (
    <div className="rounded-md bg-chesscom-50/70 px-3 py-3 text-center dark:bg-chesscom-900/40">
      <div className="text-[11px] uppercase tracking-wide text-chesscom-500">{label}</div>
      <div className={`mt-0.5 font-mono text-2xl font-bold tabular-nums ${tone}`}>{measured ? <>{value.toFixed(1)}<span className="text-xs opacity-70">%</span></> : '—'}</div>
      <div className="mt-0.5 text-[11px] text-chesscom-500">
        {measured
          ? t('insights.phaseGames', { defaultValue: '{{count}} analyzed games', count: samples })
          : t('insights.phaseUnavailable', { defaultValue: 'Not measured' })}
      </div>
    </div>
  );
}

/* ───── Time-class stats ───────────────────────────────────────────────── */
function TimeClassCard({ data }: { data: InsightsV2['time_class_stats'] }) {
  const { t } = useTranslation();
  const standard: { key: string; label: string }[] = [
    { key: 'bullet', label: t('players.tc.bullet') },
    { key: 'blitz', label: t('players.tc.blitz') },
    { key: 'rapid', label: t('players.tc.rapid') },
    { key: 'daily', label: t('players.tc.daily') },
  ];
  // Imported games may have unrecognized or missing time classes. Never hide
  // their real results simply because they are not one of Patzer's four modes.
  const otherClasses = Object.keys(data)
    .filter((key) => !standard.some((item) => item.key === key))
    .sort()
    .map((key) => ({ key, label: key === 'other'
      ? t('insights.tcOtherClass', { defaultValue: 'Other / unspecified' })
      : key }));
  const order = [...standard, ...otherClasses];
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <Activity className="h-4 w-4 text-board-dark" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.timeClass', { defaultValue: 'By time class' })}</h2>
      </div>
      <div className="space-y-2">
        {order.map(({ key, label }) => {
          const s = data[key];
          if (!s || s.games === 0) return (
            <div key={key} className="flex items-center justify-between text-xs text-chesscom-400">
              <span>{label}</span><span>—</span>
            </div>
          );
          const wp = (s.wins / s.games) * 100;
          const dp = (s.draws / s.games) * 100;
          const lp = (s.losses / s.games) * 100;
          const otherResults = Math.max(0, s.games - s.wins - s.draws - s.losses);
          return (
            <div key={key}>
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs">
                <span className="font-medium text-chesscom-700 dark:text-chesscom-200">{label}</span>
                <span className="font-mono tabular-nums text-chesscom-500">
                  {t('insights.tcLine', { games: s.games, wins: s.wins, draws: s.draws, losses: s.losses })}
                </span>
              </div>
              <div role="img" aria-label={t('insights.tcBarLabel', {
                defaultValue: '{{games}} results: {{wins}} wins, {{draws}} draws, {{losses}} losses, {{other}} other results',
                games: s.games, wins: s.wins, draws: s.draws, losses: s.losses, other: otherResults,
              })} className="flex h-2 w-full overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-900">
                <div className="h-full bg-board-dark" style={{ width: `${wp}%` }} />
                <div className="h-full bg-chesscom-300 dark:bg-chesscom-600" style={{ width: `${dp}%` }} />
                <div className="h-full bg-mistake/80" style={{ width: `${lp}%` }} />
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-chesscom-500">
                {s.avg_accuracy != null ? (
                  <span>{s.accuracy_games != null
                    ? t('insights.tcMeasuredAccuracy', {
                      defaultValue: s.accuracy_games === 1
                        ? 'Accuracy {{accuracy}}% · {{count}} measured game'
                        : 'Accuracy {{accuracy}}% · {{count}} measured games',
                      accuracy: s.avg_accuracy.toFixed(1), count: s.accuracy_games,
                    })
                    : t('insights.tcAccuracyLimited', {
                      defaultValue: 'Accuracy {{accuracy}}% · analyzed games only',
                      accuracy: s.avg_accuracy.toFixed(1),
                    })}</span>
                ) : <span>{t('insights.tcNoAccuracy', { defaultValue: 'Accuracy not measured' })}</span>}
                {otherResults > 0 && <span>{t('insights.tcOtherResults', {
                  defaultValue: otherResults === 1 ? '{{count}} other result' : '{{count}} other results',
                  count: otherResults,
                })}</span>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-chesscom-500">
        {t('insights.tcCoverage', { defaultValue: 'Includes saved games without a custom start, even if the result is missing. Accuracy uses measured player-side analysis; other outcomes are not losses.' })}
      </p>
    </section>
  );
}

/* ───── Activity heatmap ───────────────────────────────────────────────── */
function ActivityHeatmap({ data }: { data: InsightsV2['activity_heatmap'] }) {
  const { t } = useTranslation();
  const grid = useMemo(() => buildActivityGrid(data), [data]);

  function tone(games: number, max: number): string {
    if (games === 0) return 'fill-chesscom-100 dark:fill-chesscom-900';
    const ratio = games / Math.max(1, max);
    if (ratio < 0.25) return 'fill-board-dark/30';
    if (ratio < 0.5) return 'fill-board-dark/55';
    if (ratio < 0.75) return 'fill-board-dark/75';
    return 'fill-board-dark';
  }

  const totalGames = data.reduce((a, b) => a + b.games, 0);
  const totalWins = data.reduce((a, b) => a + b.wins, 0);

  // 53 complete Sunday–Saturday columns, with out-of-range dates left blank.
  const cellSize = 11;
  const cellGap = 2;
  const cols = 53;
  const rows = 7;
  const W = cols * (cellSize + cellGap);
  const H = rows * (cellSize + cellGap);

  return (
    <section className="card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame className="h-4 w-4 text-mistake" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.activity', { defaultValue: 'Activity' })}</h2>
        </div>
        <div className="text-xs text-chesscom-500">
          {t('insights.activityFooter', { defaultValue: '{{games}} games · {{wins}} wins in last 12 months', games: totalGames, wins: totalWins })}
        </div>
      </div>
      <div className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label={t('insights.activity', { defaultValue: 'Activity chart' })}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block" role="img"
          aria-label={t('insights.activityChart', { defaultValue: 'Games played by UTC date during the last 365 days; hover over a day for details.' })}>
          {grid.cells.map((c, i) => {
            const col = Math.floor(i / 7);
            const row = i % 7;
            const x = col * (cellSize + cellGap);
            const y = row * (cellSize + cellGap);
            return (
              <rect
                key={c.date}
                x={x}
                y={y}
                width={cellSize}
                height={cellSize}
                rx={2}
                className={c.inRange ? tone(c.games, grid.max) : 'fill-transparent'}
              >
                {c.inRange && <title>{t('insights.dayGames', { date: c.date, count: c.games }) + (c.games > 0 ? t('insights.dayWins', { wins: c.wins }) : '')}</title>}
              </rect>
            );
          })}
        </svg>
      </div>
      <p className="mt-2 text-[11px] text-chesscom-500">{t('insights.activityUtcNote', { defaultValue: 'Dates use UTC to match saved game timestamps. Blank edges are outside the 365-day period.' })}</p>
      <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-chesscom-400">
        <span>{t('insights.less', { defaultValue: 'Less' })}</span>
        <span className="h-2.5 w-2.5 rounded-sm bg-chesscom-100 dark:bg-chesscom-900" />
        <span className="h-2.5 w-2.5 rounded-sm bg-board-dark/30" />
        <span className="h-2.5 w-2.5 rounded-sm bg-board-dark/55" />
        <span className="h-2.5 w-2.5 rounded-sm bg-board-dark/75" />
        <span className="h-2.5 w-2.5 rounded-sm bg-board-dark" />
        <span>{t('insights.more', { defaultValue: 'More' })}</span>
      </div>
    </section>
  );
}

/* ───── Rating trajectory ─────────────────────────────────────────────── */
function RatingTrajectoryCard({ data,counts }: { data: InsightsV2['rating_trajectory'];counts?:Record<string,number> }) {
  const { t, i18n } = useTranslation();
  const series = ratingHistorySeries(data);

  if (series.length === 0) {
    return (
      <section className="card p-4">
        <div className="mb-3 flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-board-dark" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.ratingTrend', { defaultValue: 'Rating trajectory' })}</h2>
        </div>
        <div className="py-6 text-center text-xs text-chesscom-400">{t('insights.noRatedGames', { defaultValue: 'No rated PvP games yet.' })}</div>
      </section>
    );
  }

  // Use all authoritative records for the axes and summaries. Avoid spreading
  // a very long history into Math.min/Math.max (which can exceed JS argument
  // limits) and bound only the plotted SVG nodes below.
  let min = Infinity;
  let max = -Infinity;
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const s of series) {
    for (const point of s.points) {
      min = Math.min(min, point.r);
      max = Math.max(max, point.r);
      const when = Date.parse(point.t);
      tMin = Math.min(tMin, when);
      tMax = Math.max(tMax, when);
    }
  }
  if (min === max) { min -= 50; max += 50; }
  const pad = Math.max(20, Math.round((max - min) * 0.08));
  min -= pad; max += pad;
  const plotted = series.map((s) => ({ ...s, plotPoints: condenseRatingHistory(s.points) }));
  const condensed = plotted.some((s) => s.plotPoints.length < (counts?.[s.key] ?? s.points.length));

  const W = 480, H = 140, padX = 28, padY = 14;
  const colors: Record<string, string> = {
    rapid: '#769656',
    blitz: '#e0a02b',
    bullet: '#c63b3a',
    daily: '#6c7a89',
  };
  // One recorded rating is a data point, not a rising/falling trend. Center
  // it rather than leaving a tiny dot glued to the chart's left edge.
  const xScale = (t: number) => tMin === tMax ? W / 2 : padX + ((t - tMin) / (tMax - tMin)) * (W - 2 * padX);
  const yScale = (r: number) => H - padY - ((r - min) / (max - min)) * (H - 2 * padY);
  const date = (t: string | number) => new Date(t).toLocaleDateString(i18n.language, { month: 'short', day: 'numeric', year: 'numeric',timeZone:'UTC' });

  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-board-dark" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.ratingTrend', { defaultValue: 'Rating trajectory' })}</h2>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
        aria-label={t('insights.ratingTrend', { defaultValue: 'Rating trajectory' })}>
        {/* y axis labels */}
        {[min, (min + max) / 2, max].map((v, i) => (
          <g key={i}>
            <line x1={padX} x2={W - padX} y1={yScale(v)} y2={yScale(v)} className="stroke-chesscom-200 dark:stroke-chesscom-700" strokeWidth={0.5} strokeDasharray="2 3" />
            <text x={padX - 4} y={yScale(v) + 3} textAnchor="end" fontSize={9} className="fill-chesscom-400">{Math.round(v)}</text>
          </g>
        ))}
        {plotted.map((s) => {
          const path = s.plotPoints.map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(new Date(p.t).getTime()).toFixed(1)},${yScale(p.r).toFixed(1)}`).join(' ');
          return (
            <g key={s.key}>
              <path d={path} fill="none" stroke={colors[s.key]} strokeWidth={1.5} />
              {s.plotPoints.map((p, i) => (
                <circle key={i} cx={xScale(new Date(p.t).getTime())} cy={yScale(p.r)} r={s.plotPoints.length === 1 ? 3.6 : 2.5} fill={colors[s.key]}>
                  <title>{`${t(`players.tc.${s.key}`)} ${p.r} · ${date(p.t)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div className={`mt-1 flex text-[11px] text-chesscom-500 ${tMin === tMax ? 'justify-center' : 'justify-between'}`}>
        <span>{date(tMin)}</span>
        {tMin !== tMax && <span>{date(tMax)}</span>}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-chesscom-500">
        {t('insights.ratingSource',{defaultValue:'Local rated PvP history · dates in UTC'})}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-chesscom-500">
        {t('insights.ratingExplanation', { defaultValue: 'Only recorded rating updates appear here. Changes compare the first and last recorded value in each time class.' })}
      </p>
      {condensed && (
        <p className="mt-1 text-xs leading-relaxed text-chesscom-500">
          {t('insights.ratingCondensed', { defaultValue: 'Long histories are condensed on the chart, keeping recorded endpoints and high/low values. The summaries use every rating entry.' })}
        </p>
      )}
      <div role="list" className="mt-3 grid gap-2 sm:grid-cols-2">
        {series.map((s) => (
          <div key={s.key} role="listitem" className="min-w-0 rounded-lg bg-chesscom-50/70 p-3 dark:bg-chesscom-900/40">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-chesscom-700 dark:text-chesscom-200">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: colors[s.key] }} aria-hidden="true" />
                {t(`players.tc.${s.key}`)}
              </span>
              <span className="font-mono text-lg font-semibold tabular-nums text-chesscom-900 dark:text-chesscom-100">{s.last.r}</span>
            </div>
            <p className="mt-0.5 text-xs text-chesscom-600 dark:text-chesscom-300">
              {s.change === null
                ? t('insights.ratingSingle', { defaultValue: 'One rating recorded — no trend to compare' })
                : t('insights.ratingChange', {
                  defaultValue: '{{change}} since first recorded rating',
                  change: `${s.change > 0 ? '+' : ''}${s.change}`,
                })}
            </p>
            <p className="mt-1 text-[11px] text-chesscom-500">
              {t('insights.ratingEntries', {
                defaultValue: (counts?.[s.key] ?? s.points.length) === 1 ? '{{count}} recorded rating' : '{{count}} recorded ratings',
                count: counts?.[s.key] ?? s.points.length,
              })}
              {s.points.length > 1 && ` · ${date(s.first.t)} – ${date(s.last.t)}`}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ───── Accuracy trend ─────────────────────────────────────────────────── */
function AccuracyTrendCard({ data }: { data: InsightsV2['accuracy_trend'] }) {
  const { t, i18n } = useTranslation();
  if (data.length === 0) {
    return (
      <section className="card p-4">
        <div className="mb-3 flex items-center gap-2">
          <Target className="h-4 w-4 text-gold-500" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.accuracyTrend', { defaultValue: 'Accuracy trend' })}</h2>
        </div>
        <div className="py-6 text-center text-xs text-chesscom-400">{t('insights.noAccuracyGames', { defaultValue: 'Analyze games to see your accuracy trend.' })}</div>
      </section>
    );
  }
  const W = 480, H = 140, padX = 28, padY = 14;
  const yMin = 0, yMax = 100;
  // These are the latest analyzed games, chronologically ordered by the
  // server; one game is a point, not a trend line.
  const xScale = (i: number) => data.length === 1 ? W / 2 : padX + (i / (data.length - 1)) * (W - 2 * padX);
  const yScale = (v: number) => H - padY - ((v - yMin) / (yMax - yMin)) * (H - 2 * padY);
  const path = data.map((p, i) => `${i === 0 ? 'M' : 'L'}${xScale(i).toFixed(1)},${yScale(p.acc).toFixed(1)}`).join(' ');
  const avg = data.reduce((a, b) => a + b.acc, 0) / data.length;
  const date = (timestamp: string) => new Date(timestamp).toLocaleDateString(i18n.language, { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Target className="h-4 w-4 text-gold-500" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.accuracyTrend', { defaultValue: 'Accuracy trend' })}</h2>
        </div>
        <span className="shrink-0 font-mono text-xs tabular-nums text-chesscom-500">{t('insights.avg', { defaultValue: 'avg' })} {avg.toFixed(1)}%</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
        aria-label={t('insights.accuracyTrend', { defaultValue: 'Accuracy trend across analyzed games' })}>
        {[0, 50, 100].map((v) => (
          <line key={v} x1={padX} x2={W - padX} y1={yScale(v)} y2={yScale(v)} className="stroke-chesscom-200 dark:stroke-chesscom-700" strokeWidth={0.5} strokeDasharray="2 3" />
        ))}
        {/* avg line */}
        {data.length > 1 && <line x1={padX} x2={W - padX} y1={yScale(avg)} y2={yScale(avg)} stroke="#e0a02b" strokeWidth={0.7} strokeDasharray="3 3" opacity={0.7} />}
        {data.length > 1 && <path d={path} fill="none" stroke="#769656" strokeWidth={1.5} />}
        {data.map((p, i) => (
          <circle key={i} cx={xScale(i)} cy={yScale(p.acc)} r={data.length === 1 ? 3.5 : 2.4} fill={p.result === 'win' ? '#769656' : p.result === 'loss' ? '#c63b3a' : '#6c7a89'}>
            <title>{`${p.acc.toFixed(1)}% · ${p.result ? t(`insights.result.${p.result}`) : '—'} · ${new Date(p.t).toLocaleDateString()}`}</title>
          </circle>
        ))}
        <text x={padX - 4} y={yScale(0) + 3} textAnchor="end" fontSize={9} className="fill-chesscom-400">0</text>
        <text x={padX - 4} y={yScale(50) + 3} textAnchor="end" fontSize={9} className="fill-chesscom-400">50</text>
        <text x={padX - 4} y={yScale(100) + 3} textAnchor="end" fontSize={9} className="fill-chesscom-400">100</text>
      </svg>
      <div className={`mt-1 flex text-[11px] text-chesscom-500 ${data.length === 1 ? 'justify-center' : 'justify-between'}`}>
        <span>{date(data[0]!.t)}</span>
        {data.length > 1 && <span>{date(data[data.length - 1]!.t)}</span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-chesscom-500">
        <span>{t('insights.accuracySampleCount', {
          defaultValue: data.length === 1 ? '{{count}} analyzed game' : '{{count}} analyzed games',
          count: data.length,
        })}</span>
        <span className="inline-flex items-center gap-2">
          {([
            ['#769656', t('insights.result.win', { defaultValue: 'Win' })],
            ['#c63b3a', t('insights.result.loss', { defaultValue: 'Loss' })],
            ['#6c7a89', t('insights.accuracyDrawOther', { defaultValue: 'Draw / unknown' })],
          ] as const).map(([color, label]) => (
            <span key={color} className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />{label}
            </span>
          ))}
        </span>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-chesscom-500">
        {data.length === 1
          ? t('insights.accuracySingle', { defaultValue: 'One analyzed game is not enough to show an accuracy trend.' })
          : t('insights.accuracyExplanation', { defaultValue: 'Each point is one of your latest analyzed games. The average covers only the games shown; changes between individual games do not automatically mean you are improving or declining.' })}
      </p>
    </section>
  );
}

/* ───── Mistake taxonomy ──────────────────────────────────────────────── */
function MistakeTaxonomyCard({ data,evidence }: { data: InsightsV2['mistake_taxonomy'];evidence?:InsightsV2['pattern_evidence'] }) {
  const { t } = useTranslation();
  const buckets: { key: keyof InsightsV2['mistake_taxonomy']; label: string; desc: string }[] = [
    { key: 'hung_pieces', label: t('insights.tax.hung', { defaultValue: 'High-cost mistakes' }), desc: t('insights.tax.hungDesc', { defaultValue: 'Moves losing ≥2 pawns of engine evaluation, not necessarily material.' }) },
    { key: 'one_move_blunders', label: t('insights.tax.oneMove', { defaultValue: 'One-move blunders' }), desc: t('insights.tax.oneMoveDesc', { defaultValue: 'Sudden cliff edges' }) },
    { key: 'back_rank', label: t('insights.tax.backRankSignature', { defaultValue: 'Back-rank risk signature' }), desc: t('insights.tax.backRankDesc', { defaultValue: 'King exposed on home rank' }) },
    { key: 'missed_mate', label: t('insights.tax.missedOpportunity', { defaultValue: 'Missed opportunities' }), desc: t('insights.tax.missedOpportunityDesc', { defaultValue: 'Classifier-tagged missed opportunity; not necessarily a proven forced mate.' }) },
    { key: 'opening_pitfalls', label: t('insights.tax.openingTrap', { defaultValue: 'Opening mistakes' }), desc: t('insights.tax.openingTrapDesc', { defaultValue: 'Mistakes in positions classified as the opening phase.' }) },
    { key: 'endgame_drift', label: t('insights.tax.endgameDrift', { defaultValue: 'Endgame drift' }), desc: t('insights.tax.endgameDriftDesc', { defaultValue: 'Errors in technical positions' }) },
    { key: 'promising_to_losing', label: t('insights.tax.promisingLosing', { defaultValue: 'Squandered advantages' }), desc: t('insights.tax.promisingLosingDesc', { defaultValue: '+1.5 → flat in one move' }) },
  ];
  const max = Math.max(1, ...buckets.map((b) => data[b.key]));
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-mistake" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.taxonomy', { defaultValue: 'Mistake taxonomy' })}</h2>
        </div>
        <Link to="/train" className="text-xs font-medium text-board-dark hover:underline">{t('insights.explorePractice', { defaultValue: 'Explore practice' })}</Link>
      </div>
      <div className="space-y-1.5">
        {buckets.sort((a, b) => data[b.key] - data[a.key]).map((b) => {
          const v = data[b.key];
          const pct = (v / max) * 100;
          const support=evidence?.categories[b.key];
          const example=support?.practice_example;
          const first=support?.examples[0];
          const exercise=example?'/train?'+new URLSearchParams({game_id:String(example.game_id),ply:String(example.ply),source_revision:String(example.source_revision),analysis_generation:String(example.analysis_generation),analysis_epoch:String(example.analysis_epoch)}).toString():null;
          return (
            <div key={b.key} className="grid grid-cols-[1fr_auto] items-center gap-2">
              <div className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-xs font-medium text-chesscom-700 dark:text-chesscom-200">{b.label}</span>
                  <span className="font-mono text-xs tabular-nums text-chesscom-500">{v}</span>
                </div>
                <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-900">
                  <div className="h-full bg-mistake/70" style={{ width: `${pct}%` }} />
                </div>
                <div className="mt-0.5 break-words text-[11px] leading-relaxed text-chesscom-600 dark:text-chesscom-300">{b.desc}</div>
                {v>0&&support&&<p className="mt-1 text-[11px] text-chesscom-500">{t('insights.taxonomyCoverage',{defaultValue:'{{games}} / {{eligible}} measured games · {{moves}} tagged moves',games:support.affected_games,eligible:support.eligible_games,moves:support.tagged_moves})}</p>}
                {b.key==='missed_mate'&&evidence?.missed_opportunities&&<p className="mt-1 text-[11px] text-chesscom-500">{t('insights.missBreakdown',{mate:evidence.missed_opportunities.mate_line.tagged_moves,other:evidence.missed_opportunities.other.tagged_moves})}</p>}
                {support?.opportunity_games!=null&&support.opportunity_moves!=null&&<p className="mt-1 text-[11px] text-chesscom-500">{t('insights.phaseOpportunityGames',{defaultValue:'{{games}} games with {{moves}} measured player moves in this phase.',games:support.opportunity_games,moves:support.opportunity_moves})}</p>}
                {v>0&&(exercise||first)&&<div className="mt-1 flex flex-wrap gap-3 text-xs">
                  {exercise&&<Link to={exercise} className="text-board-dark underline underline-offset-2">{t('insights.practiceTaggedExample',{defaultValue:'Practice a saved example'})}</Link>}
                  {first&&<Link to={`/review/${first.game_id}?ply=${first.ply}`} className="text-chesscom-600 underline underline-offset-2 dark:text-chesscom-300">{t('insights.reviewTaggedExample',{defaultValue:'Review supporting game'})}</Link>}
                </div>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ───── Opening repertoire ────────────────────────────────────────────── */
function OpeningRepertoireCard({ data,population,evidence }: { data: OpeningRow[];population?:OpeningPopulation;evidence?:EcoEvidence }) {
  const { t } = useTranslation();
  if (data.length === 0) {
    return (
      <section className="card p-4">
        <div className="mb-3 flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-gold-500" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.openings', { defaultValue: 'Top openings' })}</h2>
        </div>
        {population&&<OpeningCoverage data={population}/>}
        {evidence&&<EcoEvidenceLabel data={evidence}/>}
        <div className="py-6 text-center text-xs text-chesscom-400">—</div>
      </section>
    );
  }
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-chesscom-200 px-4 py-3 dark:border-chesscom-700">
        <BookOpen className="h-4 w-4 text-gold-500" />
        <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.openings', { defaultValue: 'Top openings' })}</h2>
      </div>
      {population&&<div className="px-4 py-2"><OpeningCoverage data={population}/>{evidence&&<EcoEvidenceLabel data={evidence}/>}</div>}
      <div className="overflow-x-auto">
      <table className="w-full min-w-[28rem] text-xs">
        <thead className="bg-chesscom-50/50 text-[11px] uppercase tracking-wide text-chesscom-500 dark:bg-chesscom-900/40">
          <tr>
            <th className="px-3 py-1.5 text-left">{t('insights.opening', { defaultValue: 'Opening' })}</th>
            <th className="whitespace-nowrap px-2 py-1.5 text-center" title={t('insights.sideTitle')}><span className="sr-only">{t('insights.side')}</span>♔/♚</th>
            <th className="whitespace-nowrap px-2 py-1.5 text-right">{t('insights.played', { defaultValue: 'Games' })}</th>
            <th className="whitespace-nowrap px-2 py-1.5 text-right">{t('insights.score', { defaultValue: 'Score' })}</th>
            <th className="whitespace-nowrap px-2 py-1.5 text-right">{t('insights.acc', { defaultValue: 'Acc' })}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((o) => {
            const known = o.wins + o.draws + o.losses;
            const score = known ? (o.wins + 0.5 * o.draws) / known : null;
            const tone = score !== null && score >= 0.55 ? 'text-board-dark' : score !== null && score <= 0.4 ? 'text-mistake' : 'text-chesscom-700 dark:text-chesscom-200';
            return (
              <tr key={`${o.color}|${o.eco}`} className="border-t border-chesscom-100 dark:border-chesscom-700/60">
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-1.5 truncate">
                    <span className="rounded bg-chesscom-100 px-1 py-px text-[11px] font-mono text-chesscom-600 dark:bg-chesscom-900/60 dark:text-chesscom-300">{o.eco}</span>
                    <span className="truncate font-medium text-chesscom-800 dark:text-chesscom-100">{o.name}</span>
                  </div>
                  {o.eco_evidence&&<EcoEvidenceLabel data={o.eco_evidence}/>}
                </td>
                <td className="px-2 py-1.5 text-center">{o.color === 'white' ? '♔' : '♚'}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums">{o.played}</td>
                <td className="px-2 py-1.5 text-right">
                  <span className={`font-mono tabular-nums ${tone}`}>{score === null ? '—' : `${(score * 100).toFixed(0)}%`}</span>
                  <span className="ml-1 text-[11px] text-chesscom-400">{o.wins}/{o.draws}/{o.losses}</span>
                  <span className="block text-[11px] text-chesscom-500">{t('insights.knownResults',{defaultValue:'{{known}} known · {{unknown}} unknown',known,unknown:o.played-known})}</span>
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono tabular-nums">{o.avg_accuracy != null ? `${o.avg_accuracy.toFixed(1)}` : '—'}{o.accuracy_games !== undefined && <span className="block text-[11px] text-chesscom-500">{t('insights.measuredCoverage',{defaultValue:'{{measured}} measured / {{analyzed}} analyzed',measured:o.accuracy_games,analyzed:o.analyzed_games??0})}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
    </section>
  );
}

/* ───── Achievements ───────────────────────────────────────────────────── */
const AchievementsSection = ({ achievements, sectionRef, loading, error, retry }: {
  achievements: Achievement[] | null; sectionRef: React.MutableRefObject<HTMLElement | null>;
  loading: boolean; error: boolean; retry: () => void;
}) => {
  const { t } = useTranslation();
  const list = achievements ?? [];
  const order: { key: Achievement['category']; label: string }[] = [
    { key: 'milestone', label: t('insights.ach.milestone', { defaultValue: 'Milestones' }) },
    { key: 'mastery', label: t('insights.ach.mastery', { defaultValue: 'Mastery' }) },
    { key: 'tactics', label: t('insights.ach.tactics', { defaultValue: 'Tactics' }) },
    { key: 'streaks', label: t('insights.ach.streaks', { defaultValue: 'Streaks' }) },
    { key: 'learning', label: t('insights.ach.learning') },
  ];
  const grouped = order.map((g) => ({ ...g, items: list.filter((a) => a.category === g.key) })).filter((g) => g.items.length > 0);
  const unlocked = list.filter((a) => a.unlocked).length;

  return (
    <section ref={(node) => { sectionRef.current = node; }} id="achievements" className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Award className="h-4 w-4 text-gold-500" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">{t('insights.achievements', { defaultValue: 'Achievements' })}</h2>
        </div>
        {achievements && <span className="font-mono text-[11px] tabular-nums text-chesscom-500">
          {unlocked}/{list.length || '—'} {t('insights.achUnlocked', { defaultValue: 'unlocked' })}
        </span>}
      </div>
      {!achievements && (loading || error) ? (
        <div role={loading ? 'status' : 'alert'} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-chesscom-50/70 p-3 text-xs text-chesscom-500 dark:bg-chesscom-900/40">
          <span>{loading
            ? t('insights.achLoading', { defaultValue: 'Loading achievements…' })
            : t('insights.achUnavailable', { defaultValue: 'Achievements could not be loaded.' })}</span>
          {!loading && <button type="button" onClick={retry} className="btn-secondary text-xs">
            {t('common.retry', { defaultValue: 'Retry' })}
          </button>}
        </div>
      ) : list.length === 0 ? (
        <div className="py-4 text-center text-xs text-chesscom-400">
          {t('insights.achEmpty', { defaultValue: 'Play and analyze games to start earning badges.' })}
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map((g) => (
            <div key={g.key}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-chesscom-500">{g.label}</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {g.items.map((a) => <AchievementBadge key={a.id} a={a} />)}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

function AchievementBadge({ a }: { a: Achievement }) {
  const { t } = useTranslation();
  const Icon = resolveLucide(a.icon);
  const pct = Math.min(100, Math.round((a.progress / Math.max(1, a.target)) * 100));
  return (
    <div className={`rounded-lg border p-3 transition-colors ${
      a.unlocked
        ? 'border-gold-500/40 bg-gold-500/5 ring-1 ring-gold-500/30'
        : 'border-chesscom-200 bg-chesscom-50/40 opacity-70 dark:border-chesscom-700 dark:bg-chesscom-900/40'
    }`}>
      <div className="flex items-start gap-2">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
          a.unlocked ? 'bg-gold-500/15 text-gold-600' : 'bg-chesscom-100 text-chesscom-400 dark:bg-chesscom-800'
        }`}>
          {a.unlocked ? <Icon className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold">{t(`achievements.${a.id}.title`, { defaultValue: a.title })}</div>
          <div className="mt-0.5 line-clamp-2 text-[11px] text-chesscom-500">{t(`achievements.${a.id}.description`, { defaultValue: a.description })}</div>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-900">
          <div className={`h-full ${a.unlocked ? 'bg-gold-500' : 'bg-board-dark/50'}`} style={{ width: `${pct}%` }} />
        </div>
        <span className="font-mono text-[11px] tabular-nums text-chesscom-500">{a.progress}/{a.target}</span>
      </div>
      {a.unlocked && a.unlocked_at && (
        <div className="mt-1 text-[11px] text-chesscom-400">{new Date(a.unlocked_at).toLocaleDateString()}</div>
      )}
    </div>
  );
}

function resolveLucide(name: string): React.ComponentType<{ className?: string }> {
  return resolveDynamicIcon(name, Award);
}

function Skeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="h-7 w-40 rounded bg-chesscom-200 dark:bg-chesscom-700" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-28 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
        <div className="h-28 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
      </div>
      <div className="h-32 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-40 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
        <div className="h-40 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
      </div>
    </div>
  );
}

