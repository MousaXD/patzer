// Plan — weekly improvement goals derived from the user's recent play.
// The backend curates 3-5 goals each week (puzzles to solve, openings to
// rep, etc.). The user can regenerate to refresh the active set.

import { useMemo, useRef, useState } from 'react';
import { operationId } from '../lib/operationId';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { goalText } from '../lib/goalText';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { resolveDynamicIcon } from '../lib/iconMap';
import {
  ListChecks, RefreshCw, Sparkles, Check, ChevronDown, ChevronRight, ArrowRight,
  Target as TargetFallback,
} from 'lucide-react';

type GoalKind = 'puzzles_solve' | 'opening_play' | 'review_games' | 'accuracy' | 'win_streak';
type GoalStatus = 'active' | 'completed' | 'expired';

interface PlanGoal {
  id: number;
  kind: GoalKind;
  title: string;
  description: string;
  target: number;
  progress: number;
  status: GoalStatus;
  icon: string;
  created_at: string;
  completes_at: string;
  metadata: Record<string, unknown> | null;
}

import { api } from '../api';
import { useAuth } from '../state/auth';
import BackgroundAnalysisJobs from '../components/BackgroundAnalysisJobs';

const CTA_HREF: Record<GoalKind, { href: string; label: string }> = {
  puzzles_solve: { href: '/train', label: 'Train' },
  opening_play:  { href: '/play',  label: 'Play' },
  review_games:  { href: '/review', label: 'Review' },
  accuracy:      { href: '/review', label: 'Review' },
  win_streak:    { href: '/play',  label: 'Play' },
};

export default function Plan() {
  const {user,sessionEpoch}=useAuth();
  return <PlanSession key={JSON.stringify([user?.id,user?.created_at,sessionEpoch])} />;
}
function PlanSession() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [expiredOpen, setExpiredOpen] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['plan', user?.id],
    enabled: user?.id != null,
    queryFn: () => api.get<{ goals: PlanGoal[] }>(`/api/plan?owner_id=${user?.id}`),
  });

  type Command={owner_id:number;operation_id:string};
  const pendingCommand=useRef<Command|null>(null);
  const inFlight=useRef(false);
  const regen=useMutation({
    mutationFn: async (command:Command) => {
      if (useAuth.getState().user?.id!==command.owner_id) throw new Error('account_changed');
      const response=await api.post<{goals:PlanGoal[];regeneration?:{operation_id:string;goal_ids:number[]}}>('/api/plan/regenerate',command);
      if (response.regeneration?.operation_id!==command.operation_id || !Array.isArray(response.regeneration.goal_ids)) {
        throw new Error('missing_acknowledgement');
      }
      return response;
    },
    onSuccess: (_response,command) => {
      if (pendingCommand.current?.operation_id===command.operation_id) pendingCommand.current=null;
      if (useAuth.getState().user?.id===command.owner_id) void qc.invalidateQueries({queryKey:['plan',command.owner_id]});
    },
    onSettled:()=>{inFlight.current=false;},
  });
  function regenerate() {
    const owner=user?.id;
    if (owner===undefined || useAuth.getState().user?.id!==owner || inFlight.current) return;
    pendingCommand.current ??= {owner_id:owner,operation_id:operationId()};
    inFlight.current=true;
    regen.mutate(pendingCommand.current);
  }

  const groups = useMemo(() => {
    const goals = data?.goals ?? [];
    const active = goals
      .filter((g) => g.status === 'active')
      .sort((a, b) => progressPct(b) - progressPct(a));
    const completed = goals.filter((g) => g.status === 'completed');
    const expired = goals.filter((g) => g.status === 'expired');
    return { active, completed, expired };
  }, [data]);

  if (isLoading || user?.id == null) return <div className="mx-auto max-w-5xl space-y-5">
    <Skeleton />
    <BackgroundAnalysisJobs />
  </div>;

  if (isError || !data) return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div role="alert" className="card mx-auto flex max-w-xl flex-col items-center gap-3 p-8 text-center">
        <h1 className="text-base font-semibold">{t('plan.loadFailed', { defaultValue: 'Your improvement plan is unavailable' })}</h1>
        <p className="text-sm text-chesscom-500">{t('plan.loadFailedDesc', { defaultValue: 'This does not mean your goals are gone. Please retry loading them.' })}</p>
        <button type="button" onClick={() => void refetch()} className="btn-primary text-sm">{t('common.retry', { defaultValue: 'Retry' })}</button>
      </div>
      <BackgroundAnalysisJobs />
    </div>
  );

  const total = (data?.goals?.length ?? 0);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="page-h1 flex items-center gap-2">
            <ListChecks className="h-6 w-6 text-board-dark" />
            {t('plan.title', { defaultValue: 'Improvement plan' })}
          </h1>
          <p className="page-sub">
            {t('plan.subtitle', { defaultValue: 'A focused set of weekly goals based on your recent play.' })}
          </p>
        </div>
        <button
          onClick={regenerate}
          disabled={regen.isPending}
          className="btn-secondary text-sm"
        >
          <RefreshCw className={`h-4 w-4 ${regen.isPending ? 'animate-spin' : ''}`} />
          {regen.isPending
            ? t('plan.regenerating', { defaultValue: 'Regenerating…' })
            : t('plan.regenerate', { defaultValue: 'Regenerate' })}
        </button>
      </header>

      <BackgroundAnalysisJobs />

      {regen.isError && (
        <div role="alert" className="card flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
          <span>{t('plan.regenerateUnconfirmed', { defaultValue: 'The change was not confirmed. Retry the same request without creating another plan.' })}</span>
          <button type="button" onClick={regenerate} className="btn-secondary text-xs">{t('common.retry', { defaultValue: 'Retry' })}</button>
        </div>
      )}

      <FocusSelection onAccepted={()=>void refetch()} disabled={groups.active.concat(groups.completed).some(g=>g.metadata?.focus_version===1&&new Date(g.completes_at).getTime()>Date.now())}/>

      {total === 0 ? (
        <div className="card flex flex-col items-center gap-3 p-10 text-center">
          <Sparkles className="h-8 w-8 text-gold-500" />
          <div className="text-base font-semibold">
            {t('plan.empty', { defaultValue: 'No goals yet — generate your first plan.' })}
          </div>
          <p className="max-w-md text-sm text-chesscom-500">
            {t('plan.emptyDesc', { defaultValue: 'Your plan refreshes weekly with focused targets drawn from what you actually need to improve.' })}
          </p>
          <button onClick={regenerate} disabled={regen.isPending} className="btn-primary mt-2 text-sm">
            <Sparkles className="h-4 w-4" />
            {t('plan.generate', { defaultValue: 'Generate plan' })}
          </button>
        </div>
      ) : (
        <>
          {groups.active.length > 0 && (
            <section className="space-y-3">
              <SectionHeader
                label={t('plan.activeGroup', { defaultValue: 'Active' })}
                count={groups.active.length}
              />
              <div className="grid gap-3 md:grid-cols-2">
                {groups.active.map((g) => <GoalCard key={g.id} goal={g} />)}
              </div>
            </section>
          )}

          {groups.completed.length > 0 && (
            <section className="space-y-3">
              <SectionHeader
                label={t('plan.completedGroup', { defaultValue: 'Completed goals' })}
                count={groups.completed.length}
                tone="board-dark"
              />
              <div className="grid gap-3 md:grid-cols-2">
                {groups.completed.map((g) => <GoalCard key={g.id} goal={g} />)}
              </div>
            </section>
          )}

          {groups.expired.length > 0 && (
            <section className="space-y-3">
              <button
                onClick={() => setExpiredOpen((v) => !v)}
                className="flex w-full items-center gap-2 text-left"
              >
                {expiredOpen ? <ChevronDown className="h-3.5 w-3.5 text-chesscom-400" /> : <ChevronRight className="h-3.5 w-3.5 text-chesscom-400" />}
                <SectionHeader
                  label={t('plan.expiredGroup', { defaultValue: 'Expired' })}
                  count={groups.expired.length}
                  tone="chesscom-400"
                />
              </button>
              {expiredOpen && (
                <div className="grid gap-3 md:grid-cols-2">
                  {groups.expired.map((g) => <GoalCard key={g.id} goal={g} />)}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

type FocusPosition=Record<'game_id'|'ply'|'source_revision'|'analysis_generation'|'analysis_epoch',number>;
type FocusOffer={offer_hash:string;objective:{pattern:string;affected_games:number;eligible_games:number;positions:FocusPosition[]}};
function focusPositions(raw:unknown):FocusPosition[]{
  if(!Array.isArray(raw))return [];
  const keys=['game_id','ply','source_revision','analysis_generation','analysis_epoch'] as const;
  return raw.slice(0,3).flatMap(p=>p&&keys.every(k=>Number.isSafeInteger(p[k])&&p[k]>=0)?[Object.fromEntries(keys.map(k=>[k,p[k]])) as FocusPosition]:[]);
}
function patternLabel(t:ReturnType<typeof useTranslation>['t'],pattern:string){
  const keys:Record<string,string>={hung_pieces:'hung',one_move_blunders:'oneMove',back_rank:'backRankSignature',missed_mate:'missedOpportunity',opening_pitfalls:'openingTrap',endgame_drift:'endgameDrift',promising_to_losing:'promisingLosing'};
  return keys[pattern]?t('insights.tax.'+keys[pattern]):t('plan.focus.goalTitle');
}
function FocusSelection({onAccepted,disabled}:{onAccepted:()=>void;disabled:boolean}){
  const {t}=useTranslation(),{user}=useAuth();
  const [offer,setOffer]=useState<FocusOffer|null>(null),[state,setState]=useState<'idle'|'loading'|'empty'|'ready'|'saving'|'error'>('idle');
  const pending=useRef<{owner_id:number;operation_id:string;offer_hash:string}|null>(null),busy=useRef(false);
  const header={'X-Patzer-Account-Created-At':user?.created_at??''};
  async function preview(){
    if(busy.current||!user||pending.current)return;
    busy.current=true;setState('loading');setOffer(null);
    try{const result=await api.get<{offer:FocusOffer|null}>('/api/plan/focus',{headers:header});setOffer(result.offer);setState(result.offer?'ready':'empty');}catch{setState('error');}finally{busy.current=false;}
  }
  async function accept(){
    if(busy.current||!user||!offer)return;
    busy.current=true;setState('saving');
    const command=pending.current??={owner_id:user.id,operation_id:operationId(),offer_hash:offer.offer_hash};
    try{const r=await api.post<{operation_id:string;goal_id:number}>('/api/plan/focus',command,{headers:header});if(r.operation_id!==command.operation_id||!Number.isSafeInteger(r.goal_id))throw Error('unconfirmed');pending.current=null;setOffer(null);setState('idle');onAccepted();}
    catch(e){if((e as {status?:number}).status===409){pending.current=null;setOffer(null);}setState('error');}finally{busy.current=false;}
  }
  if(disabled)return null;
  return <section className="card p-4 space-y-3" aria-label={t('plan.focus.goalTitle')}>
    <h2 className="font-semibold">{t('plan.focus.goalTitle')}</h2>
    <p className="text-sm">{t('plan.focus.intro')}</p>
    {offer&&<p className="text-sm">{t('plan.focus.reason',{affected:offer.objective.affected_games,eligible:offer.objective.eligible_games,pattern:patternLabel(t,offer.objective.pattern)})}</p>}
    {state==='empty'&&<p role="status">{t('plan.focus.empty')}</p>}
    {state==='error'&&<p role="alert">{t('plan.focus.error')}</p>}
    {offer?<button type="button" className="btn-primary min-h-11" disabled={state==='saving'} onClick={()=>void accept()}>{t('plan.focus.accept')}</button>:<button type="button" className="btn-secondary min-h-11" disabled={state==='loading'} onClick={()=>void preview()}>{t('plan.focus.preview')}</button>}
  </section>;
}

function SectionHeader({ label, count, tone = 'chesscom-500' }: { label: string; count: number; tone?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <h2 className={`text-xs font-semibold uppercase tracking-wider text-${tone}`}>{label}</h2>
      <span className="text-[11px] text-chesscom-400">{count}</span>
    </div>
  );
}

function GoalCard({ goal }: { goal: PlanGoal }) {
  const { t } = useTranslation();
  const Icon = resolveIcon(goal.icon);
  const text = goalText(t, goal);

  const pct = progressPct(goal);
  const completed = goal.status === 'completed';
  const expired = goal.status === 'expired';

  // Status-driven tones
  const borderTone = completed
    ? 'border-gold-500/60'
    : expired
    ? 'border-chesscom-300 dark:border-chesscom-700 opacity-70'
    : 'border-chesscom-200 dark:border-chesscom-700';
  const accentBg = completed
    ? 'bg-gold-500/15 text-gold-600'
    : expired
    ? 'bg-chesscom-100 text-chesscom-400 dark:bg-chesscom-700/40 dark:text-chesscom-300'
    : 'bg-board-dark/15 text-board-dark';

  const days = daysRemaining(goal.completes_at);
  const cta = CTA_HREF[goal.kind];
  const eco=goal.metadata?.eco,color=goal.metadata?.color;
  const openingScope=goal.kind==='opening_play'&&typeof eco==='string'&&/^[A-E][0-9]{2}$/.test(eco)&&(color==='white'||color==='black')
    ? '/openings?'+new URLSearchParams({eco,color}).toString():null;
  const focus=goal.metadata?.focus_version===1;
  const measurement=focus?t('plan.focus.measurement'):goal.kind==='accuracy'||goal.kind==='review_games'
    ? t('plan.analysisMeasurement',{defaultValue:'Progress counts analyses made during this plan week while their current, verified game analysis remains available. Older saved games can qualify.'})
    : goal.kind==='opening_play'
      ? t('plan.openingMeasurement',{defaultValue:'Progress counts recorded games with this stored ECO and player color, based on game end time. An ECO tag does not prove an exact variation.'})
      : goal.kind==='win_streak'
        ? t('plan.streakMeasurement',{defaultValue:'Progress counts recorded wins in game end-time order; unrated and imported results may qualify.'})
        : t('plan.puzzleMeasurement',{defaultValue:'Progress counts distinct recorded solved puzzle positions during this plan week. A completed attempt is historical practice, not proof of mastery.'});

  return (
    <div className={`card relative overflow-hidden p-4 ${borderTone}`}>
      <div className="flex items-start gap-3">
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${accentBg}`}>
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="break-words text-sm font-semibold leading-snug text-chesscom-900 dark:text-chesscom-100">
              {focus?t('plan.focus.goalTitle'):text.title}
            </h3>
            {completed && <Check className="h-4 w-4 shrink-0 text-gold-600" />}
          </div>
          <p className="mt-0.5 text-xs text-chesscom-600 dark:text-chesscom-300">{focus?t('plan.focus.reason',{affected:goal.metadata?.affected_games,eligible:goal.metadata?.eligible_games,pattern:patternLabel(t,String(goal.metadata?.pattern))}):text.description}</p>
          <p className="mt-2 text-[11px] leading-relaxed text-chesscom-500">{measurement}</p>
        </div>
      </div>

      <div className="mt-3 space-y-1.5">
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-chesscom-600 dark:text-chesscom-300">
            {t('plan.progress', { defaultValue: 'Progress' })}
          </span>
          <span className="font-mono tabular-nums text-chesscom-700 dark:text-chesscom-200">
            {goal.progress} / {goal.target}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-900">
          <div
            className={`h-full transition-all ${
              completed ? 'bg-gold-500' : expired ? 'bg-chesscom-400' : 'bg-board-dark'
            }`}
            style={{ width: `${Math.min(100, pct)}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-chesscom-400">
          <span>
            {expired
              ? t('plan.expired', { defaultValue: 'Expired' })
              : completed
              ? t('plan.done', { defaultValue: 'Done' })
              : days <= 0
              ? t('plan.endsToday', { defaultValue: 'ends today' })
              : t('plan.daysLeft', { defaultValue: '{{n}}d left', n: days })}
          </span>
          <span className="font-mono tabular-nums">{pct}%</span>
        </div>
      </div>

      {!completed&&!expired&&openingScope&&<Link to={openingScope} className="btn-secondary mt-3 w-full text-sm">{t('plan.reviewOpening',{defaultValue:'Study this opening repertoire'})}<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>}
      {!completed&&!expired&&focus&&focusPositions(goal.metadata?.positions).map((pos,i)=><Link key={pos.game_id+':'+pos.ply} to={'/train?'+new URLSearchParams(Object.entries(pos).map(([k,v])=>[k,String(v)])).toString()} className="btn-secondary mt-3 w-full min-h-11 text-sm">{t('plan.focus.position',{number:i+1})}<ArrowRight className="h-4 w-4" aria-hidden="true"/></Link>)}
      {!completed && !expired && !focus && (
        <Link to={cta.href} className="btn-secondary mt-3 w-full text-sm">
          {t(`plan.cta.${goal.kind}`, { defaultValue: cta.label })}
          <ArrowRight className="h-4 w-4" />
        </Link>
      )}
    </div>
  );
}

function resolveIcon(name: string): React.ElementType {
  return resolveDynamicIcon(name, TargetFallback);
}

function progressPct(g: PlanGoal): number {
  if (g.target <= 0) return 0;
  return Math.min(100, Math.round((g.progress / g.target) * 100));
}

function daysRemaining(completesAt: string): number {
  const end = new Date(completesAt).getTime();
  const now = Date.now();
  return Math.max(0, Math.ceil((end - now) / (24 * 60 * 60 * 1000)));
}

function Skeleton() {
  return (
    <div className="mx-auto max-w-5xl animate-pulse space-y-5">
      <div className="h-7 w-48 rounded bg-chesscom-200 dark:bg-chesscom-700" />
      <div className="h-4 w-72 rounded bg-chesscom-200 dark:bg-chesscom-700" />
      <div className="grid gap-3 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-32 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
        ))}
      </div>
    </div>
  );
}
