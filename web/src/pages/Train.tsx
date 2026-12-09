import {practiceScopeCurrent,practiceIncarnationHeaders} from '../lib/practiceAuthScope';
// Tactic Trainer — solve puzzles extracted from your own analyzed games.
// The point: chess.com puzzles are generic. Patzer's are *yours* — every
// position is a real moment from your own play where you missed something.
// A second tab (?tab=puzzles) has general puzzles for when you've run out of
// your own, or have no analyzed games yet (components/TacticsPuzzles.tsx).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useBlocker, useSearchParams, type BlockerFunction } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Chess } from 'chess.js';
import { Target, RotateCcw, ArrowRight, Lightbulb, Check, X, Trophy, BookOpen, Zap, Eye, Loader2, Repeat } from 'lucide-react';
import BetaBadge from '../components/BetaBadge';
import TacticsPuzzles from '../components/TacticsPuzzles';
import ChessBoard from '../components/ChessBoard';
import KeyboardChessMove from '../components/KeyboardChessMove';
import BackgroundAnalysisJobs from '../components/BackgroundAnalysisJobs';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { localDay } from '../lib/openingTrainer';
import { positionAt, sanAt, type TacticsPuzzle } from '../lib/tactics';
import { soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import { coachRequest, playedMoveArrow, type GamePuzzle as Puzzle } from '../lib/gamePuzzle';
import CoachPanel from '../components/CoachPanel';
import { Tabs } from '../components/ui';
import { operationId } from '../lib/operationId';
import { invalidateLearningProjections } from '../lib/learningQueries';
import { clearDispatchedAttempt, restoreDispatchedAttempts, retainDispatchedAttempt } from '../lib/dispatchedAttemptRecovery';
import { personalReceiptHash, personalReceiptMatches, validPersonalReceipt, type PersonalReceipt } from '../lib/personalReceiptReconcile';


interface Stats {
  recall_scheduled?:number;
  total: number; solved: number; failed: number; accuracy: number; due: number;
  current_total?: number; current_solved?: number; current_accuracy?: number | null; outdated_attempts?: number;
  practice_events?: {total:number;solved:number;canonical:number;alternatives?:number;self_reported:number;first_failures?:{move:number;hint:number;reveal:number;unknown:number}};
}

interface PersonalSelection {
  puzzle: Puzzle|null;
  due: number;
  awaiting_analysis?: number;
  target_status?:'ready'|'stale'|'unavailable';
  // The server deliberately bounds its game scan. Never call a partial page
  // "caught up" or assume its awaiting-analysis total is a lifetime total.
  scan_incomplete?:boolean;
  scan_cursor?:string|null;
  scanned_games?:number;
}

export default function Train() {
  const { t } = useTranslation();
  const {user,sessionEpoch}=useAuth();
  // A newly authenticated incarnation starts a fresh local study-day and
  // unsaved-skip session, even if SQLite later reuses the numeric owner ID.
  // Active submitted operations already have their own immutable receipt.
  const practiceVisitKey=JSON.stringify([user?.id,user?.created_at,sessionEpoch]);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'puzzles' ? 'puzzles' : 'mine';
  const setTab = (next: 'mine' | 'puzzles') => {if(next!==tab)setParams(next === 'puzzles' ? { tab: 'puzzles' } : {});};
  return (
    <div className="mx-auto w-full min-w-0 max-w-5xl space-y-4">
      <Tabs pill unmountInactive label={t('train.tabs.mine')+' / '+t('train.tabs.puzzles')} value={tab}
        onValueChange={next=>setTab(next==='puzzles'?'puzzles':'mine')} items={[
          {value:'mine',label:<><Target aria-hidden="true" className="h-4 w-4" /> {t('train.tabs.mine')}</>,
            content:<FromYourGames key={practiceVisitKey} onPuzzles={() => setTab('puzzles')} />},
          {value:'puzzles',label:<><Zap aria-hidden="true" className="h-4 w-4" /> {t('train.tabs.puzzles')} <BetaBadge /></>,content:(
        <>
          <header>
            <h1 className="page-h1 flex items-center gap-2"><Zap className="h-6 w-6 text-gold-600" />{t('train.tabs.puzzles')}</h1>
            <p className="page-sub">{t('train.puzzles.intro')}</p>
          </header>
          <TacticsPuzzles key={practiceVisitKey}
            daily={params.get('daily') === '1'}
            onLeaveDaily={() => setParams({ tab: 'puzzles' }, { replace: true })}
          />
          <footer className="pt-2 text-center text-xs text-chesscom-400">
            {t('train.puzzles.credit')}{' '}
            <a href="https://database.lichess.org/#puzzles" target="_blank" rel="noreferrer noopener" className="underline underline-offset-2 hover:text-chesscom-600 dark:hover:text-chesscom-200">database.lichess.org</a>
          </footer>
        </>
      )}]} />
      <BackgroundAnalysisJobs />
    </div>
  );
}

function FromYourGames({ onPuzzles }: { onPuzzles: () => void }) {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  const recoveryScope = personalRecoveryScope(user);
  const recoveryKey = recoveryScope ? personalRecoverySlot(recoveryScope)+':'+sessionEpoch : '';
  const [recoveryRevision,setRecoveryRevision] = useState(0);
  const [recoveredConfirmed,setRecoveredConfirmed] = useState<string | null>(null);
  // Restore only on a new tab/account incarnation or deliberate resolution,
  // never when a live first attempt is dispatched within this page.
  const pendingRecovery = useMemo(() => restorePersonalCommand(recoveryScope),[recoveryKey,recoveryRevision]);
  const [params,setParams]=useSearchParams();
  const targetKeys=['game_id','ply','source_revision','analysis_generation','analysis_epoch'];
  const target=new URLSearchParams();
  for(const key of targetKeys){const value=params.get(key);if(value!==null)target.set(key,value);}
  const targetScope=target.toString();
  const targeted=targetScope.length>0;
  const [run, setRun] = useState(0);
  const [continuation,setContinuation]=useState<{scope:string;cursor:string}|null>(null);
  // Keep an offered puzzle and its pending first-attempt receipt together.
  // A stats update after midnight must not replace the active assignment.
  const [today,setToday]=useState(localDay);
  const nextRun=()=>{setContinuation(null);setToday(localDay());setRun(r=>r+1);};
  const clearTarget=()=>{const next=new URLSearchParams(params);for(const key of targetKeys)next.delete(key);setContinuation(null);setToday(localDay());setParams(next);};
  // Only suppress attempts the player explicitly chose to leave unsaved.
  // This is an account-scoped, in-memory queue filter, NOT saved progress.
  const [skipState, setSkipState] = useState<{ userId: number | null; keys: string[] }>({ userId: null, keys: [] });
  const skipped = skipState.userId === user?.id ? skipState.keys : [];
  const skipParam = skipped.join(',');
  const selectionScope=JSON.stringify([user?.id,user?.created_at,sessionEpoch,today,run,skipParam,targetScope]);
  const scanCursor=continuation?.scope===selectionScope&&!targeted?continuation.cursor:null;

  function leaveUnsaved(puzzle: Puzzle) {
    const key = `${puzzle.game_id}:${puzzle.ply}`;
    setSkipState((prev) => {
      const keys = prev.userId === user?.id ? prev.keys : [];
      return { userId: user?.id ?? null, keys: [...new Set([...keys, key])].slice(-200) };
    });
    if(targeted)clearTarget();else nextRun();
  }

  const { data, isLoading, isError, refetch } = useQuery({
    // A personal puzzle contains the player's private game position. Never
    // reuse it across accounts on a shared browser or after the day changes.
    queryKey: ['train-next', user?.id, user?.created_at, today, run, skipParam,targetScope,sessionEpoch,scanCursor],
    enabled: user?.id != null,
    queryFn: () => api.get<PersonalSelection>(
      `/api/train/next?today=${today}&owner_id=${user?.id}${targetScope?'&'+targetScope:''}${skipParam ? `&skip=${encodeURIComponent(skipParam)}` : ''}${scanCursor ? `&scan_cursor=${encodeURIComponent(scanCursor)}` : ''}`,
    ),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const { data: stats, isError: statsError, refetch: retryStats } = useQuery({
    queryKey: ['train-stats', user?.id, user?.created_at, today,sessionEpoch],
    enabled: user?.id != null,
    queryFn: () => api.get<Stats>(`/api/train/stats?today=${today}`),
  });

  const puzzle = data?.puzzle ?? null;
  const header = (
    <header className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="page-h1 flex items-center gap-2"><Target className="h-6 w-6 text-board-dark" />{t('train.title', { defaultValue: 'Tactic Trainer' })}</h1>
        <p className="page-sub">{t('train.intro', { defaultValue: 'Personal puzzles drawn from your own analyzed games.' })}</p>
      </div>
      {stats && stats.total > 0 && (
        <div className="flex flex-col items-end gap-1">
          <div className="flex items-center gap-3 text-xs text-chesscom-500">
            <Stat label={t('train.mine.currentSolved', { defaultValue: 'Current solves' })}
              value={stats.current_solved ?? stats.solved} tone="text-board-dark" />
            <Stat label={t('train.mine.dueLabel')} value={stats.due} tone={stats.due > 0 ? 'text-gold-600' : undefined} />
            <Stat label={t('train.mine.solveRate', { defaultValue: 'Puzzle solve rate' })}
              value={(stats.current_total ?? stats.total) > 0
                ? `${stats.current_accuracy ?? stats.accuracy}%`
                : '—'} />
          </div>
          {(stats.outdated_attempts ?? 0) > 0 && (
            <p className="max-w-sm text-right text-[11px] leading-relaxed text-chesscom-600 dark:text-chesscom-300">
              {t('train.mine.historicalAttempts', {
                count: stats.outdated_attempts,
                defaultValue: '{{count}} previous practice attempts are kept in your history but no longer match current game analysis.',
              })}
            </p>
          )}
          {!!stats.recall_scheduled&&<p className="text-xs text-chesscom-500" role="status">{t('train.recallScheduled',{defaultValue:'{{count}} current positions scheduled for recall',count:stats.recall_scheduled})}</p>}
          {!!stats.practice_events?.total && <p className="text-[11px] text-chesscom-500" role="status">
            {t('train.mine.retainedPractice',{defaultValue:'Recorded practice: {{solved}} / {{total}} reported solves · {{canonical}} checked solution lines',...stats.practice_events})}
            {!!stats.practice_events.alternatives&&<span> · {t('train.mine.checkedAlternatives',{defaultValue:'{{count}} checked alternative positions',count:stats.practice_events.alternatives})}</span>}
          </p>}
          {stats.practice_events?.first_failures&&<p className="text-[11px] text-chesscom-500">
            {t('train.mine.firstFailureSummary',{...stats.practice_events.first_failures})}
          </p>}
        </div>
      )}
      {statsError && (
        <div role="alert" className="flex items-center gap-2 text-xs text-chesscom-500">
          <span>{t('train.statsUnavailable', { defaultValue: 'Practice totals are unavailable.' })}</span>
          <button type="button" onClick={() => void retryStats()} className="underline underline-offset-2">{t('common.retry', { defaultValue: 'Retry' })}</button>
        </div>
      )}
    </header>
  );

  const history=recoveryScope&&<PersonalReceiptHistory key={recoveryKey} scope={recoveryScope}/>;
  if (pendingRecovery && recoveryScope) return (
    <PersonalPracticeRecovery key={recoveryKey+':'+pendingRecovery.operation_id} scope={recoveryScope} command={pendingRecovery}
      onResolved={(confirmed) => {
        setRecoveredConfirmed(confirmed ? recoveryKey : null);
        setRecoveryRevision(n=>n+1);
        nextRun(); // current server offer, no new credit for replayed receipt
      }} />
  );
  const confirmed = recoveredConfirmed===recoveryKey && (
    <p role="status" className="mb-3 text-xs text-chesscom-500">
      {t('train.mine.recoveryConfirmed',{defaultValue:'Previous practice save confirmed. Retrying the identical operation does not create a second result.'})}
    </p>
  );

  if (isLoading || user?.id == null) return <div role="status" className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;

  if (isError || !data) return (
    <div className="mx-auto max-w-2xl space-y-4">
      {header}{confirmed}{history}
      <div role="alert" className="card flex flex-col items-center gap-3 p-8 text-center">
        <div className="text-base font-semibold">{t('train.loadFailed', { defaultValue: 'Your personal puzzles could not be loaded' })}</div>
        <p className="max-w-md text-sm text-chesscom-500">{t('train.loadFailedDesc', { defaultValue: 'This is a loading problem, not a completed practice queue. Your games and earlier attempts are safe.' })}</p>
        {scanCursor?<button type="button" onClick={nextRun} className="btn-primary min-h-11 text-sm">{t('train.mine.restartScan',{defaultValue:'Restart checking saved games'})}</button>:<button type="button" onClick={() => void refetch()} className="btn-primary text-sm">{t('common.retry', { defaultValue: 'Retry' })}</button>}
      </div>
    </div>
  );

  if(targeted&&!puzzle)return <div className="mx-auto max-w-2xl space-y-4">{header}{confirmed}{history}<div className="card flex flex-col items-center gap-3 p-8 text-center"><p role="status">{data.target_status==='stale'?t('train.targetStale',{defaultValue:'This reviewed position has changed. Open the current Review to select it again.'}):t('train.targetUnavailable',{defaultValue:'This exact position is no longer available for personal practice.'})}</p><button type="button" className="btn-primary" onClick={clearTarget}>{t('train.clearTarget',{defaultValue:'Return to personal practice queue'})}</button></div></div>;
  if(!puzzle&&data.scan_incomplete){
    const cursor=typeof data.scan_cursor==='string'&&data.scan_cursor.length>0&&data.scan_cursor.length<=2048?data.scan_cursor:null;
    return <div className="mx-auto max-w-2xl space-y-4">
      {header}{confirmed}{history}
      <div className="card flex flex-col items-center gap-3 p-8 text-center">
        <BookOpen className="h-8 w-8 text-board-dark" aria-hidden="true"/>
        <p role="status" className="text-base font-semibold">
          {t('train.mine.moreGamesToCheck',{defaultValue:'More saved games remain to be checked for practice.'})}
        </p>
        <p className="max-w-md text-sm text-chesscom-600 dark:text-chesscom-300">
          {t('train.mine.partialScanExplanation',{defaultValue:'No eligible position was found in this batch. Your personal practice queue is not yet known to be complete; checking another batch does not save or count any attempt.'})}
        </p>
        {cursor?<button type="button" className="btn-primary min-h-11 text-sm" onClick={()=>setContinuation({scope:selectionScope,cursor})}>
          {t('train.mine.continueChecking',{defaultValue:'Continue checking saved games'})}
        </button>:<p role="alert" className="text-sm text-move-mistake">
          {t('train.mine.continuationUnavailable',{defaultValue:'The next scan page is unavailable. Reload this queue instead of treating it as complete.'})}
        </p>}
        <button type="button" className="btn-secondary min-h-11 text-sm" onClick={nextRun}>
          {t('common.retry',{defaultValue:'Check again from the beginning'})}
        </button>
      </div>
    </div>;
  }
  if (!puzzle) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        {header}{confirmed}{history}
        <div className="card flex flex-col items-center gap-3 p-10 text-center">
          {skipped.length > 0
            ? <RotateCcw className="h-8 w-8 text-chesscom-500" aria-hidden="true" />
            : (data.awaiting_analysis ?? 0) > 0
              ? <BookOpen className="h-8 w-8 text-board-dark" aria-hidden="true" />
            : <Trophy className="h-8 w-8 text-gold-500" aria-hidden="true" />}
          <div role="status" aria-atomic="true" className="text-base font-semibold">{skipped.length
            ? t('train.mine.sessionSkippedTitle', { defaultValue: 'No more unskipped puzzles in this session' })
            : (data.awaiting_analysis ?? 0) > 0
              ? t('train.mine.needsAnalysisTitle', { defaultValue: 'Your games have more lessons to uncover' })
            : t('train.allClear', { defaultValue: "No current eligible personal positions" })}</div>
          <p className="max-w-md text-sm text-chesscom-600 dark:text-chesscom-300">{skipped.length
            ? t('train.mine.sessionSkippedDesc', {
              defaultValue: 'You chose to continue without recording {{count}} attempts. They are still available when you retry or return later.',
              count: skipped.length,
            })
            : (data.awaiting_analysis ?? 0) > 0
              ? t('train.mine.needsAnalysisDesc', {
                count: data.awaiting_analysis,
                defaultValue: '{{count}} saved games still need a current analysis before Patzer can find personal puzzles in them.',
              })
            : t('train.mine.noCurrentEligibleDesc', { defaultValue: 'No current eligible personal positions were found in the games checked. Play or analyze more games to find new practice opportunities; practice does not guarantee a later-game result.' })}</p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {skipped.length > 0 && (
              <button type="button" onClick={() => { setSkipState({ userId: user?.id ?? null, keys: [] }); nextRun(); }} className="btn-primary text-sm">
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t('train.mine.retrySkipped', { defaultValue: 'Retry skipped puzzles' })}
              </button>
            )}
            {skipped.length === 0 && (data.awaiting_analysis ?? 0) > 0 && (
              <Link to="/review" className="btn-primary text-sm">
                <BookOpen className="h-4 w-4" aria-hidden="true" />
                {t('train.mine.analyzeGames', { defaultValue: 'Analyze your games' })}
              </Link>
            )}
            <button onClick={onPuzzles}
              className={`${skipped.length === 0 && (data.awaiting_analysis ?? 0) > 0 ? 'btn-secondary' : 'btn-primary'} text-sm`}>
              <Zap className="h-4 w-4" /> {t('train.tabs.puzzles')}
            </button>
            <Link to="/play" className="btn-secondary text-sm">{t('home.playTitle')}</Link>
            {(skipped.length > 0 || !(data.awaiting_analysis ?? 0)) && (
              <Link to="/review" className="btn-secondary text-sm">{t('review.title')}</Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-5xl">
      {header}{confirmed}{history}
      {targeted&&<div className="mb-3 flex flex-wrap items-center justify-between gap-2 card p-3"><p role="status">{t('train.reviewTarget',{defaultValue:'Specific position selected from Review'})}</p><button type="button" onClick={clearTarget} className="btn-secondary text-sm">{t('train.clearTarget',{defaultValue:'Return to personal practice queue'})}</button></div>}
      <OwnPuzzle key={`${recoveryKey}:${puzzle.game_id}:${puzzle.ply}:${puzzle.source_revision}:${puzzle.analysis_generation}:${puzzle.analysis_epoch}:${today}:${run}`} puzzle={puzzle} assignmentDay={today}
        onNext={() => targeted?clearTarget():nextRun()} onLeaveUnsaved={() => leaveUnsaved(puzzle)} />
    </div>
  );
}

// 'play': your move; 'checking': the engine looks at a move that isn't the
// line's; 'wrong': a wrong try, the board went back; 'solved': done;
// 'shown': "show me" plays the rest of the line.
type Status = 'play' | 'checking' | 'unavailable' | 'wrong' | 'solved' | 'shown';

type AlternativeKind='terminal_mate'|'terminal_draw'|'engine_estimate';
interface AlternativeReceipt {operation_id:string;alternative_receipt:string;alternative_kind:AlternativeKind;today?:string}
type FirstFailure={kind:'move'|'hint'|'reveal';step:number;prefix:string[]};
interface AttemptResult { counted: boolean; done: boolean; due_on: string | null; operation_id:string; verification:'canonical_line'|'self_reported'|'verified_alternative';completion_scope?:'canonical_line_completed'|'position_solved'|'unverified';alternative_kind?:AlternativeKind;first_failure?:FirstFailure&{move_legal?:boolean} }
interface AttemptPayload {
  game_id: number; ply: number; source_revision: number; analysis_generation: number; analysis_epoch?: number;
  evidence_digest?:string;study_day?:string;study_offer?:string;
  solved: boolean; attempted_uci?: string; today: string;
  owner_id:number;operation_id:string;played_line?:string[];alternative_receipt?:string;first_failure?:FirstFailure;
}
type AttemptSaveState = 'idle' | 'pending' | 'saved' | 'error' | 'stale';

// One exact, actually dispatched command per operation/account incarnation,
// with no private board position or server credential. The historical receipt is
// idempotent by (owner, operation_id, request hash); never rebase to a newly
// offered puzzle/day or turn the replay into a fresh mastery result. Legacy
// sessionStorage remains readable for in-flight retries from earlier clients.
type PersonalRecoveryScope={owner:number;incarnation:string};
const PERSONAL_PENDING='patzer.personal.pending.v1:';
const personalRecoveryScope=(user:ReturnType<typeof useAuth.getState>['user']):PersonalRecoveryScope|null=>
  user&&Number.isSafeInteger(user.id)&&user.id>0&&typeof user.created_at==='string'&&user.created_at.length>0
    ?{owner:user.id,incarnation:user.created_at}:null;
const personalRecoverySlot=(scope:PersonalRecoveryScope)=>PERSONAL_PENDING+JSON.stringify([scope.owner,scope.incarnation]);
const personalUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const personalDate=/^\d{4}-\d{2}-\d{2}$/;
const personalUci=/^[a-h][1-8][a-h][1-8][nbrq]?$/i;
const intIn=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
function validPersonalCommand(value:unknown,scope:PersonalRecoveryScope):value is AttemptPayload{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const c=value as Record<string,unknown>;
  const allowed=['game_id','ply','source_revision','analysis_generation','analysis_epoch','evidence_digest','study_day','study_offer',
    'solved','attempted_uci','today','owner_id','operation_id','played_line','alternative_receipt','first_failure'];
  if(Object.keys(c).some(k=>!allowed.includes(k))||c.owner_id!==scope.owner||
    !intIn(c.game_id,1,2147483647)||!intIn(c.ply,1,2048)||
    !intIn(c.source_revision,0,Number.MAX_SAFE_INTEGER)||!intIn(c.analysis_generation,1,Number.MAX_SAFE_INTEGER)||
    (c.analysis_epoch!==undefined&&!intIn(c.analysis_epoch,0,Number.MAX_SAFE_INTEGER))||
    typeof c.solved!=='boolean'||typeof c.operation_id!=='string'||!personalUuid.test(c.operation_id)||
    typeof c.today!=='string'||!personalDate.test(c.today))return false;
  if(c.evidence_digest!==undefined&&(typeof c.evidence_digest!=='string'||!/^[a-f0-9]{64}$/.test(c.evidence_digest)))return false;
  if(c.study_day!==undefined&&(typeof c.study_day!=='string'||!personalDate.test(c.study_day)||
    typeof c.study_offer!=='string'||!/^[a-f0-9]{64}$/.test(c.study_offer)||c.evidence_digest===undefined))return false;
  if(c.study_offer!==undefined&&c.study_day===undefined)return false;
  if(c.attempted_uci!==undefined&&(typeof c.attempted_uci!=='string'||!personalUci.test(c.attempted_uci)))return false;
  if(c.played_line!==undefined&&(!c.solved||!Array.isArray(c.played_line)||c.played_line.length<1||
    c.played_line.length>5||!c.played_line.every(m=>typeof m==='string'&&personalUci.test(m))))return false;
  if(c.alternative_receipt!==undefined&&(typeof c.alternative_receipt!=='string'||
    c.alternative_receipt.length===0||c.alternative_receipt.length>4096||!c.solved||
    c.played_line===undefined||c.attempted_uci===undefined))return false;
  if(c.first_failure!==undefined){
    if(c.solved||c.played_line!==undefined||c.alternative_receipt!==undefined||
      !c.first_failure||typeof c.first_failure!=='object'||Array.isArray(c.first_failure))return false;
    const f=c.first_failure as Record<string,unknown>;
    if(Object.keys(f).sort().join(',')!=='kind,prefix,step'||!['move','hint','reveal'].includes(String(f.kind))||
      !intIn(f.step,0,4)||!Array.isArray(f.prefix)||f.prefix.length!==f.step||
      !f.prefix.every(m=>typeof m==='string'&&personalUci.test(m))||
      (f.kind==='move')!==(c.attempted_uci!==undefined))return false;
  }
  return true;
}
function restorePersonalSessionCommand(scope:PersonalRecoveryScope|null):AttemptPayload|null{
  if(!scope)return null;
  try{
    const raw=sessionStorage.getItem(personalRecoverySlot(scope));
    if(!raw||raw.length>8192)return null;
    const saved=JSON.parse(raw) as {scope?:PersonalRecoveryScope;command?:unknown};
    return saved?.scope?.owner===scope.owner&&saved.scope.incarnation===scope.incarnation&&
      validPersonalCommand(saved.command,scope)?saved.command:null;
  }catch{return null;}
}
const validDurablePersonalCommand=(value:unknown,scope:PersonalRecoveryScope):value is AttemptPayload=>
  validPersonalCommand(value,scope)&&value.alternative_receipt===undefined;
function restorePersonalCommand(scope:PersonalRecoveryScope|null):AttemptPayload|null{
  // Per-operation durable keys never overwrite a different browser tab's
  // first attempt. Recover one at a time; each resolution reveals the next.
  return restoreDispatchedAttempts('personal',scope,validDurablePersonalCommand,8192)[0]??
    restorePersonalSessionCommand(scope);
}
function retainPersonalCommand(scope:PersonalRecoveryScope|null,command:AttemptPayload):boolean{
  if(!scope||!validPersonalCommand(command,scope))return false;
  try{
    const raw=JSON.stringify({scope,command});
    if(raw.length<=8192)sessionStorage.setItem(personalRecoverySlot(scope),raw);
  }catch{/* legacy tab-reload fallback is best-effort */}
  // Signed alternative evidence is base64url JSON and embeds the actual
  // private resulting FEN. Never copy that token into long-lived localStorage;
  // the same-tab exact retry remains available through sessionStorage.
  return retainDispatchedAttempt('personal',scope,command,validDurablePersonalCommand,8192);
}
function clearPersonalCommand(scope:PersonalRecoveryScope|null,command:AttemptPayload){
  if(!scope)return;
  clearDispatchedAttempt('personal',scope,command);
  try{
    if(JSON.stringify(restorePersonalSessionCommand(scope))===JSON.stringify(command))
      sessionStorage.removeItem(personalRecoverySlot(scope));
  }catch{/* unavailable storage does not alter recorded history */}
}
function validPersonalAck(result:AttemptResult,body:AttemptPayload){
  return result?.operation_id===body.operation_id&&typeof result.counted==='boolean'&&
    typeof result.done==='boolean'&&
    ['canonical_line','self_reported','verified_alternative'].includes(result.verification)&&
    (result.due_on===null||typeof result.due_on==='string')&&
    (body.first_failure===undefined||(result.verification==='self_reported'&&
      result.first_failure?.kind===body.first_failure.kind&&result.first_failure.step===body.first_failure.step&&
      JSON.stringify(result.first_failure.prefix)===JSON.stringify(body.first_failure.prefix)&&
      (body.first_failure.kind!=='move'||typeof result.first_failure.move_legal==='boolean')))&&
    (body.alternative_receipt===undefined||(result.verification==='verified_alternative'&&
      ['terminal_mate','terminal_draw','engine_estimate'].includes(result.alternative_kind??'')));
}
function personalReceiptUrl(scope:PersonalRecoveryScope,extra:Record<string,string>={}){
  return '/api/train/receipts?'+new URLSearchParams({owner_id:String(scope.owner),account_created_at:scope.incarnation,...extra});
}
function PersonalReceiptHistory({scope}:{scope:PersonalRecoveryScope}){
  const {t}=useTranslation();
  const [state,setState]=useState<'idle'|'loading'|'ready'|'error'>('idle');
  const [receipts,setReceipts]=useState<PersonalReceipt[]>([]);
  const {sessionEpoch}=useAuth();
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  async function check(){
    if(active.current||!practiceScopeCurrent(scope,sessionEpoch))return;
    const ac=new AbortController();active.current=ac;setState('loading');setReceipts([]);
    try{
      const result=await api.get<{receipts:unknown[]}>(personalReceiptUrl(scope),{signal:ac.signal});
      if(ac.signal.aborted||!practiceScopeCurrent(scope,sessionEpoch))return;
      if(!Array.isArray(result.receipts)||result.receipts.length>20||!result.receipts.every(validPersonalReceipt)||new Set(result.receipts.map(r=>r.operation_id)).size!==result.receipts.length)throw Error('invalid_receipt');
      setReceipts(result.receipts);setState('ready');
    }catch{if(!ac.signal.aborted&&practiceScopeCurrent(scope,sessionEpoch))setState('error');}
    finally{if(active.current===ac)active.current=null;}
  }
  return <section className="mb-3 space-y-2 text-xs" aria-label={t('train.mine.receiptHistoryRegion',{defaultValue:'Confirmed personal practice history'})}>
    <button type="button" className="btn-secondary min-h-11" disabled={state==='loading'} onClick={()=>void check()}>{state==='loading'?t('common.loading'):t('train.puzzles.receiptHistoryCheck',{defaultValue:'Check saved attempts (read only)'})}</button>
    {state==='error'&&<p role="alert">{t('train.puzzles.receiptHistoryError',{defaultValue:'Saved attempts could not be checked. No attempts were sent or changed.'})}</p>}
    {state==='ready'&&<div className="card max-w-xl space-y-2 p-3">
      <p className="font-semibold">{t('train.mine.receiptHistoryTitle',{defaultValue:'Most recent committed personal attempts (up to 20)'})}</p>
      <p>{t('train.puzzles.receiptHistoryExplain',{defaultValue:'These are existing server records, not new results. Older or unconfirmed requests may not appear.'})}</p>
      {!receipts.length?<p role="status">{t('train.mine.receiptHistoryEmpty',{defaultValue:'No committed personal receipts found in this history window.'})}</p>:<ul className="space-y-2">{receipts.map(r=><li key={r.operation_id} className="border-t border-chesscom-200 pt-2 dark:border-chesscom-700">
        <p>{r.study_day} · {t('train.mine.receiptPosition',{defaultValue:'Game {{game}}, ply {{ply}}',game:r.game_id,ply:r.ply})}</p>
        <p>{r.reported_solved?t('train.puzzles.receiptReportedSolved',{defaultValue:'Reported solved'}):t('train.puzzles.receiptReportedMissed',{defaultValue:'Reported missed'})} · {r.verification==='canonical_line'?t('train.mine.receiptCanonical',{defaultValue:'Checked solution line'}):r.verification==='verified_alternative'?t('train.mine.receiptAlternative',{defaultValue:'Checked alternative position'}):t('train.mine.receiptReported',{defaultValue:'Self-reported attempt'})} · {r.counted?t('train.mine.receiptCounted',{defaultValue:'Counted'}):t('train.mine.receiptNotCounted',{defaultValue:'Not counted'})}</p>
      </li>)}</ul>}
    </div>}
  </section>;
}
function PersonalPracticeRecovery({scope,command,onResolved}:{
  scope:PersonalRecoveryScope;command:AttemptPayload;onResolved:(confirmed:boolean)=>void;
}){
  const {t}=useTranslation();
  const qc=useQueryClient();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [checkState,setCheckState]=useState<'idle'|'checking'|'missing'|'mismatch'|'unavailable'|'error'>('idle');
  const posting=useRef(false);
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const {sessionEpoch}=useAuth();
  const stillOwner=()=>practiceScopeCurrent(scope,sessionEpoch);
  const shouldBlock=useCallback<BlockerFunction>(({currentLocation,nextLocation})=>
    busy&&!['/login','/setup','/signup','/forgot-password','/reset-password','/verify-email'].includes(nextLocation.pathname)&&
    (currentLocation.pathname!==nextLocation.pathname||currentLocation.search!==nextLocation.search),[busy]);
  const blocker=useBlocker(shouldBlock);
  const blockerRef=useRef(blocker);blockerRef.current=blocker;
  useEffect(()=>{
    if(!busy)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return()=>window.removeEventListener('beforeunload',warn);
  },[busy]);
  const terminal=checkState==='mismatch'||['stale_puzzle','study_day_stale','study_day_before_last_attempt','operation_conflict','not_found'].includes(error);
  function confirm(){
    clearPersonalCommand(scope,command);
    void qc.invalidateQueries({queryKey:['train-stats',scope.owner]});
    void invalidateLearningProjections(qc,scope.owner);
    if(blockerRef.current.state==='blocked'){blockerRef.current.proceed();return;}
    onResolved(true);
  }
  async function checkReceipt(){
    if(posting.current||!stillOwner()||checkState==='mismatch')return;
    posting.current=true;setBusy(true);setCheckState('checking');
    try{
      const hash=await personalReceiptHash(command);
      if(!mounted.current||!stillOwner())return;
      const result=await api.get<{state:string;receipt:unknown}>(personalReceiptUrl(scope,{operation_id:command.operation_id,request_hash:hash}));
      if(!mounted.current||!stillOwner())return;
      if(result.state!=='confirmed'||!personalReceiptMatches(result.receipt,command))throw Error('invalid_receipt');
      confirm();
    }catch(failure){
      if(mounted.current&&stillOwner()){
        const status=(failure as {status?:number})?.status;
        setCheckState(status===404?'missing':status===409?'mismatch':failure instanceof Error&&failure.message==='secure_hash_unavailable'?'unavailable':'error');
      }
    }finally{posting.current=false;if(mounted.current&&stillOwner())setBusy(false);}
  }
  async function retry(){
    if(posting.current||!stillOwner()||terminal)return;
    posting.current=true;setBusy(true);setError('');
    try{
      const result=await api.post<AttemptResult>('/api/train/attempt',command,practiceIncarnationHeaders(scope));
      if(!mounted.current||!stillOwner())return;
      if(!validPersonalAck(result,command))throw Error('missing_acknowledgement');
      confirm(); // receipt confirmed; NOT a new solve or credit
    }catch(failure){
      if(mounted.current&&stillOwner())setError(failure instanceof Error?failure.message:'save_failed');
    }finally{
      posting.current=false;
      if(mounted.current&&stillOwner())setBusy(false);
    }
  }
  function discard(){
    if(busy||!stillOwner())return;
    clearPersonalCommand(scope,command); // browser retry only, never server history
    onResolved(false);
  }
  return <div role="region" aria-label={t('train.mine.recoveryRegion',{defaultValue:'Previous personal practice save'})}
    className="card mx-auto max-w-lg space-y-3 p-5">
    <p className="text-sm font-semibold">{t('train.mine.recoveryPending',{defaultValue:'A previous personal practice attempt has not been confirmed.'})}</p>
    <p className="text-xs text-chesscom-600">{t('train.mine.recoveryExact',{defaultValue:'Retry only the original dispatched command. Nothing is sent until you select Retry, and the same receipt cannot create a second result.'})}</p>
    <p className="text-xs">{t('train.mine.recoveryTarget',{defaultValue:'Original position: game {{game}}, ply {{ply}}, source revision {{source}}, analysis generation {{generation}}.',game:command.game_id,ply:command.ply,source:command.source_revision,generation:command.analysis_generation})}</p>
    <p className="text-xs">{t('train.mine.recoveryDay',{defaultValue:'Original study day: {{day}}',day:command.study_day??command.today})}</p>
    {error&&<p role="alert" className="text-xs text-move-mistake">{terminal
      ?t('train.mine.recoveryStale',{defaultValue:'The server rejected the original attempt ({{reason}}). Do not change its identity; continue to load the current position.',reason:error})
      :t('train.mine.recoveryError',{defaultValue:'The previous result remains unconfirmed ({{reason}}). Retry exactly or continue without confirmation.',reason:error})}</p>}
    {checkState==='missing'&&<p role="status">{t('train.puzzles.receiptNotFound',{defaultValue:'No committed receipt exists for that exact operation ID. Nothing was sent. You may deliberately retry the original request or continue without confirmation.'})}</p>}
    {checkState==='mismatch'&&<p role="alert">{t('train.puzzles.receiptMismatch',{defaultValue:'The operation ID exists, but its saved request hash differs. No request was replayed or credited. Do not retry this conflicting command.'})}</p>}
    {checkState==='unavailable'&&<p role="status">{t('train.puzzles.receiptHashUnavailable',{defaultValue:'Secure receipt comparison is unavailable in this browser. The original retry is still available; no request was sent.'})}</p>}
    {checkState==='error'&&<p role="alert">{t('train.puzzles.receiptCheckFailed',{defaultValue:'Could not verify the committed receipt. Nothing was sent; the original retry is still preserved.'})}</p>}
    <div className="flex flex-wrap gap-2">
      {checkState!=='mismatch'&&<button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={()=>void checkReceipt()}>{checkState==='checking'?t('common.loading'):t('train.puzzles.receiptCheck',{defaultValue:'Check original server receipt (read only)'})}</button>}
      {!terminal&&<button type="button" className="btn-primary min-h-11" disabled={busy} onClick={()=>void retry()}>{busy
        ?t('train.mine.savingAttempt',{defaultValue:'Saving your practice result…'})
        :t('train.mine.recoveryRetry',{defaultValue:'Retry previous save'})}</button>}
      <button type="button" className="btn-secondary min-h-11" disabled={busy} onClick={discard}>
        {t('train.mine.recoveryDiscard',{defaultValue:'Continue without confirmation'})}
      </button>
    </div>
    <p className="text-xs text-chesscom-500">{t('train.mine.recoveryHistory',{defaultValue:'This attempt may already be recorded. Discarding the browser retry never deletes server history.'})}</p>
    {blocker.state==='blocked'&&<div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4"
      role="alertdialog" aria-modal="true" aria-label={t('train.mine.recoveryNavigation',{defaultValue:'Previous practice attempt still saving'})}>
      <div className="card max-w-md space-y-3 p-5">
        <p>{t('train.mine.recoveryNavigationDesc',{defaultValue:'Wait for confirmation, or explicitly leave while the original attempt remains unconfirmed.'})}</p>
        <div className="flex gap-2">
          <button type="button" className="btn-primary" onClick={()=>blocker.reset()}>{t('train.mine.stay',{defaultValue:'Stay here'})}</button>
          <button type="button" className="btn-secondary" onClick={()=>blocker.proceed()}>{t('train.mine.leaveUnsaved',{defaultValue:'Leave without saving'})}</button>
        </div>
      </div>
    </div>}
  </div>;
}

function isObsoletePuzzleError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404 || status === 409;
}

function OwnPuzzle({ puzzle, assignmentDay, onNext, onLeaveUnsaved }: { puzzle: Puzzle; assignmentDay:string;onNext: () => void; onLeaveUnsaved: () => void }) {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  const recoveryScope=personalRecoveryScope(user);
  const qc = useQueryClient();
  // The line in the shape of a Lichess puzzle, for the shared board helpers.
  const line = useMemo<TacticsPuzzle>(() => ({ id: '', fen: puzzle.fen, moves: puzzle.line, rating: 0, themes: [] }), [puzzle]);
  const ownMoves = Math.ceil(puzzle.line.length / 2);
  // How many moves of the line are on the board; yours are the even ones.
  const [n, setN] = useState(0);
  const [status, setStatus] = useState<Status>('play');
  // The first try: lost with the first wrong move or hint (sent once).
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState<'none' | 'piece' | 'move'>('none');
  const [boardKey, setBoardKey] = useState(0);
  // A different move the engine found just as good: where it left the board.
  const [alt, setAlt] = useState<{ san: string; fen: string; lastMove: [string, string];kind:AlternativeKind } | null>(null);
  // The move the engine is looking at stays on the board meanwhile.
  const [trying, setTrying] = useState<{ fen: string; lastMove: [string, string] } | null>(null);
  const [saveState, setSaveState] = useState<AttemptSaveState>('idle');
  const [volatile,setVolatile] = useState(false);
  const [receipt,setReceipt]=useState<AttemptResult|null>(null);
  const active=useRef(false);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  const currentOwner=()=>active.current&&practiceScopeCurrent(recoveryScope,sessionEpoch);
  // The first try is authoritative. A retry must resend that same attempt,
  // not overwrite a failed first move with a later corrected move.
  const attemptRef = useRef<AttemptPayload | null>(null);
  const checkRef=useRef<{step:number;uci:string;operation_id:string;today:string}|null>(null);

  function persist(body: AttemptPayload) {
    if(!currentOwner()||body.owner_id!==user?.id)return;
    setVolatile(!retainPersonalCommand(recoveryScope,body));
    setSaveState('pending');
    void api.post<AttemptResult>('/api/train/attempt', body,practiceIncarnationHeaders(recoveryScope))
      .then(result => {
        if(!currentOwner())return;
        if(!validPersonalAck(result,body))throw Error('missing_acknowledgement');
        clearPersonalCommand(recoveryScope,body);
        setVolatile(false);
        setReceipt(result);
        setSaveState('saved');
        void qc.invalidateQueries({ queryKey: ['train-stats', user?.id] });
        void invalidateLearningProjections(qc,body.owner_id);
      })
      .catch((error: unknown) => {
        if(!currentOwner())return;
        if (isObsoletePuzzleError(error)) {
          clearPersonalCommand(recoveryScope,body);
          setVolatile(false);
          setSaveState('stale');
          void qc.invalidateQueries({ queryKey: ['train-stats', user?.id] });
        } else setSaveState('error');
      });
  }

  const retrySave = () => {
    if (saveState !== 'error' || !attemptRef.current) return;
    persist(attemptRef.current);
  };
  const leaveUnconfirmed = () => {
    if(attemptRef.current)clearPersonalCommand(recoveryScope,attemptRef.current);
    setVolatile(false);
    onLeaveUnsaved();
  };

  const unsaved = saveState === 'pending' || saveState === 'error';
  const shouldBlock = useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => {
    if (!unsaved || user?.id == null) return false;
    if (['/login', '/setup', '/signup', '/forgot-password', '/reset-password', '/verify-email'].includes(nextLocation.pathname)) return false;
    return currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search;
  }, [unsaved, user?.id]);
  const blocker = useBlocker(shouldBlock);

  useEffect(() => {
    if (saveState === 'saved' && blocker.state === 'blocked') blocker.proceed();
  }, [saveState, blocker]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const pos = useMemo(() => positionAt(line, n), [line, n]);
  const done = n >= puzzle.line.length;
  const yourTurn = !done && saveState !== 'stale' && n % 2 === 0 && (status === 'play' || status === 'wrong' || status === 'unavailable');

  function send(solved: boolean, attempted?: string, played_line?:string[],alternative?:AlternativeReceipt,first_failure?:FirstFailure) {
    if (attemptRef.current || !user || !currentOwner()) return;
    const body: AttemptPayload = {
      game_id: puzzle.game_id, ply: puzzle.ply,
      source_revision: puzzle.source_revision, analysis_generation: puzzle.analysis_generation, analysis_epoch: puzzle.analysis_epoch,evidence_digest:puzzle.evidence_digest,
      solved, attempted_uci: attempted, today: alternative?.today??assignmentDay,study_day:puzzle.study_day,study_offer:puzzle.study_offer,owner_id:user.id,operation_id:alternative?.operation_id??operationId(),played_line,alternative_receipt:alternative?.alternative_receipt,first_failure,
    };
    // Match the transmitted JSON exactly (including omission of undefined
    // optional properties), so a resumed retry has the same server hash.
    const dispatched=JSON.parse(JSON.stringify(body)) as AttemptPayload;
    attemptRef.current = dispatched;
    persist(dispatched);
  }
  function lose(kind:FirstFailure['kind'],attempted?: string) {
    if (!clean) return;
    setClean(false);
    send(false, attempted,undefined,undefined,{kind,step:n,prefix:puzzle.line.slice(0,n)});
  }
  function solve(attempted: string, played_line?:string[],alternative?:AlternativeReceipt) {
    setStatus('solved');
    if (clean) send(true, attempted,played_line,alternative);
  }

  // The opponent's replies after a short pause — and, after "show me", yours.
  useEffect(() => {
    if (done || status === 'solved' || status === 'checking') return;
    if (n % 2 === 0 && status !== 'shown') return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(line, n)));
      setN(n + 1);
    }, status === 'shown' ? 700 : 450);
    return () => window.clearTimeout(id);
  }, [n, done, status, line]);

  function isLineMove(uci: string): boolean {
    const want = puzzle.line[n];
    if (!want) return false;
    if (uci === want) return true;
    // The board sends a promotion with its piece; a missing one means a queen.
    if (want.length === 5 && want.endsWith('q') && uci === want.slice(0, 4)) return true;
    // Alternatives (including immediate mate) must retain their actual board;
    // they are not completion of the recorded canonical line.
    return false;
  }

  function wrong(uci: string) {
    setTrying(null);
    setBoardKey((k) => k + 1);
    setStatus('wrong');
    lose('move',uci);
  }

  function unavailable() {
    setTrying(null);
    setBoardKey((k) => k + 1);
    setStatus('unavailable');
  }

  function onMove(uci: string) {
    if (!yourTurn) { setBoardKey((k) => k + 1); return; }
    if (isLineMove(uci)) {
      soundForMove(inferMoveFlagsFromSan(sanAt(line, n)));
      setHint('none');
      if (n + 1 >= puzzle.line.length) {
        setN(puzzle.line.length);
        solve(n === 0 ? uci : puzzle.line[0]!,[...puzzle.line]);
      } else {
        setStatus('play');
        setN(n + 1);
      }
      return;
    }
    // Your move from the game is never the answer.
    if (n === 0 && uci === puzzle.played_uci) { wrong(uci); return; }
    // Not the line's move — maybe just as good: ask the engine.
    const chess = new Chess(pos.fen);
    let m;
    try {
      m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.slice(4, 5) || undefined });
    } catch {
      wrong(uci);
      return;
    }
    const tried = { san: m.san, fen: chess.fen(), lastMove: [m.from, m.to] as [string, string] };
    if(!checkRef.current||checkRef.current.step!==n||checkRef.current.uci!==uci)checkRef.current={step:n,uci,operation_id:operationId(),today:assignmentDay};
    const checkOperation=checkRef.current.operation_id;
    const checkDay=checkRef.current.today;
    setTrying(tried);
    setStatus('checking');
    api.post<{ ok: boolean | null; engine?: boolean;completion_scope?:string;result_fen?:string }&Partial<AlternativeReceipt>>('/api/train/check', {
      game_id: puzzle.game_id, ply: puzzle.ply,
      source_revision: puzzle.source_revision, analysis_generation: puzzle.analysis_generation, analysis_epoch: puzzle.analysis_epoch,evidence_digest:puzzle.evidence_digest,
      step: n, uci,owner_id:user?.id,operation_id:checkOperation,today:checkDay,study_day:puzzle.study_day,study_offer:puzzle.study_offer,
    })
      .then((r) => {
        if(!currentOwner())return;
        if (r?.engine === false || (r?.ok !== true && r?.ok !== false)) { unavailable(); return; }
        if (r.ok === false) { wrong(uci); return; }
        if(r.operation_id!==checkOperation||!r.alternative_receipt||!r.alternative_kind||!['terminal_mate','terminal_draw','engine_estimate'].includes(r.alternative_kind)||r.completion_scope!=='position_solved'||r.result_fen!==tried.fen){unavailable();return;}
        soundForMove(inferMoveFlagsFromSan(tried.san));
        setTrying(null);
        setAlt({...tried,kind:r.alternative_kind});
        setHint('none');
        solve(m.lan,[...puzzle.line.slice(0,n),m.lan],{operation_id:checkOperation,alternative_receipt:r.alternative_receipt,alternative_kind:r.alternative_kind,today:checkDay});
      })
      .catch((error: unknown) => {
        if(!currentOwner())return;
        if (isObsoletePuzzleError(error)) {
          setTrying(null);
          setStatus('play');
          setBoardKey((k) => k + 1);
          setSaveState('stale');
          void qc.invalidateQueries({ queryKey: ['train-stats', user?.id] });
        } else unavailable();
      });
  }

  function showHint() {
    lose('hint');
    if (status === 'unavailable') setStatus('play');
    setHint(hint === 'none' ? 'piece' : 'move');
  }

  function showSolution() {
    lose('reveal');
    setHint('none');
    setStatus('shown');
  }

  const finished = status === 'solved' || (status === 'shown' && done);
  const shown = alt ?? trying;
  // The move you played in the game stays on the board as a red arrow while
  // the puzzle position is, so you don't have to work out which move it was.
  const played = playedMoveArrow(puzzle, n === 0 && !shown);

  const arrows = useMemo(() => {
    const own = played ? [played] : [];
    if (!yourTurn || hint === 'none') return own;
    const uci = puzzle.line[n]!;
    return [...own, hint === 'piece'
      ? { orig: uci.slice(0, 2), brush: 'paleBlue' }
      : { orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'paleBlue' }];
  }, [played, yourTurn, hint, puzzle, n]);

  const { data: coach } = useQuery({
    queryKey: ['coach-status', user?.id,user?.created_at,sessionEpoch],
    queryFn: () => api.get<{ configured: boolean; deterministic_saved?: boolean }>('/api/coach/status'),
    staleTime: 5 * 60_000,
  });
  const boardFen = shown?.fen ?? pos.fen;
  const lastMove = shown?.lastMove ?? pos.lastMove;

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <div className={`mx-auto w-full min-w-0 lg:flex-1 lg:max-w-[640px] board-theme-${user?.profile.board_theme ?? 'green'}`}>
        <div className="mb-2 flex items-center justify-between rounded-md bg-white px-3 py-2 text-xs shadow-soft dark:bg-chesscom-800">
          <span className="font-medium text-chesscom-700 dark:text-chesscom-200">
            {puzzle.side_to_move === 'white' ? t('train.whiteToMove', { defaultValue: 'White to move' }) : t('train.blackToMove', { defaultValue: 'Black to move' })}
          </span>
          <span className="font-mono text-xs tabular-nums text-chesscom-500">
            {t('train.fromYourGame', { defaultValue: 'From your game · {{w}} vs {{b}}', w: puzzle.white, b: puzzle.black })}
          </span>
        </div>
        <ChessBoard
          fen={boardFen}
          orientation={puzzle.side_to_move}
          turnColor={shown?new Chess(shown.fen).turn()==='w'?'white':'black':pos.turn}
          movable={yourTurn}
          onMove={onMove}
          lastMove={lastMove as never}
          arrows={arrows as never}
          resetKey={boardKey}
        />
        <KeyboardChessMove fen={boardFen} enabled={yourTurn} onMove={onMove} />
      </div>

      <aside className="min-w-0 space-y-3 lg:w-[340px] lg:shrink-0">
        <div className="card p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.taskTitle', { defaultValue: 'Find the move you missed' })}</div>
            {puzzle.review && <span className="badge bg-gold-500/15 text-gold-700 dark:text-gold-400"><Repeat className="h-3 w-3" /> {t('train.mine.review')}</span>}
          </div>
          <div className="mt-1 text-sm text-chesscom-700 dark:text-chesscom-200">
            {t('train.taskBody', { defaultValue: 'In the actual game you played {{played}}. Find a stronger move.', played: puzzle.played_san })}
            {ownMoves > 1 && <> {t('train.mine.moves', { count: ownMoves })}</>}
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs text-chesscom-500">
            {/* The colour of the board's red arrow (chessground's `red` brush). */}
            <span aria-hidden="true" className="h-1 w-5 shrink-0 rounded bg-[#882020]" />
            {t('train.mine.playedArrow', { played: puzzle.played_san })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-chesscom-500">
            <span className={`badge ${tagTone(puzzle.classification)}`}>{puzzle.classification}</span>
            {puzzle.centipawn_loss > 0 && <span>−{(puzzle.centipawn_loss / 100).toFixed(1)} pawn equivalent</span>}
          </div>
          {puzzle.exercise && <p className="mt-2 text-xs text-chesscom-500" role="note">
            {puzzle.exercise.kind==='mate_in_one'
              ? t('train.mine.mateInOneEvidence',{defaultValue:'The saved move checkmates on this board.'})
              : puzzle.exercise.kind==='saved_continuation'
                ? t('train.mine.savedContinuationEvidence',{defaultValue:'Replay {{count}} of your moves from a legal saved engine line.',count:puzzle.exercise.player_moves})
                : t('train.mine.bestMoveEvidence',{defaultValue:'Find the saved engine move in this position.'})}{' '}
            {t('train.mine.notUniqueEvidence',{defaultValue:'Other correct moves may exist; this line does not prove uniqueness.'})}
          </p>}
        </div>

        <div className={`card p-4 ${status === 'wrong' ? 'border-move-mistake bg-move-mistake/5' : finished && status === 'solved' ? 'border-board-dark bg-board-dark/5' : ''}`}>
          {status === 'play' && (
            <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              {n === 0 ? t('train.mine.yourMove') : t('train.mine.goOn')}
            </div>
          )}
          {status === 'checking' && (
            <div className="flex items-center gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <Loader2 className="h-4 w-4 animate-spin text-chesscom-400" /> {t('train.mine.checking')}
            </div>
          )}
          {status === 'unavailable' && (
            <div role="status" className="text-sm text-chesscom-700 dark:text-chesscom-200">
              {t('train.mine.checkUnavailable', { defaultValue: 'Move check unavailable. Try the move again; your attempt has not been penalized.' })}
            </div>
          )}
          {status === 'wrong' && (
            <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <X className="mt-0.5 h-4 w-4 shrink-0 text-move-mistake" /> <span>{t('train.puzzles.wrong')}</span>
            </div>
          )}
          {status === 'solved' && (
            <div className="space-y-1">
              <div className="flex items-start gap-2 text-sm font-semibold">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-board-dark" />
                {alt ? t('train.mine.alternativePosition', { defaultValue:'Alternative position accepted — canonical continuation not completed.' }) : t('train.correct', { defaultValue: 'Correct!' })}
              </div>
              {alt&&<p className="text-xs text-chesscom-500">{alt.kind==='engine_estimate'?t('train.mine.alternativeEstimate',{defaultValue:'Accepted by a bounded engine comparison, not proof of equal optimal value.'}):alt.kind==='terminal_mate'?t('train.mine.alternativeMate',{defaultValue:'Your move delivers checkmate.'}):t('train.mine.alternativeDraw',{defaultValue:'Both positions have a board-proven draw.'})}</p>}
              {saveState==='saved'&&receipt?.counted&&receipt.due_on&&<p role="status" className="text-xs text-chesscom-500">{t('train.nextRecall',{defaultValue:'Next recall: {{day}}',day:receipt.due_on})}</p>}
              {clean && puzzle.review && saveState === 'saved' && receipt?.done && receipt.counted && !receipt.due_on && <div className="text-xs text-chesscom-500">{t('train.mine.learned')}</div>}
            </div>
          )}
          {status === 'shown' && (
            <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <Eye className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" /> {done ? t('train.puzzles.shownDone') : t('train.puzzles.showing')}
            </div>
          )}
          {!clean && saveState === 'saved' && (finished || status === 'wrong') && (
            <div className="mt-1 text-xs text-chesscom-500">{t('train.mine.comesBack')}</div>
          )}

          {saveState === 'pending' && (
            <div role="status" className="mt-3 flex items-center gap-2 text-xs text-chesscom-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {t('train.mine.savingAttempt', { defaultValue: 'Saving your practice result…' })}
            </div>
          )}
          {volatile && unsaved && <p role="status" className="mt-2 text-xs text-chesscom-500">
            {t('train.mine.recoveryVolatile',{defaultValue:'Closed-tab recovery is unavailable for this attempt. Keep this tab open to retry the exact command.'})}
          </p>}
          {saveState==='saved'&&receipt&&!receipt.counted&&<p role="status" className="mt-2 text-xs text-chesscom-500">{t('train.mine.practiceOnly',{defaultValue:'Practice recorded without additional queue or goal credit.'})}</p>}
          {saveState === 'error' && (
            <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-move-mistake/40 bg-move-mistake/5 p-3 text-xs">
              <span className="text-chesscom-700 dark:text-chesscom-200">
                {t('train.mine.saveFailed', { defaultValue: 'Your first attempt was not saved. Retry before moving on, or it may appear again.' })}
              </span>
              <button type="button" onClick={retrySave} className="btn-secondary min-h-10 text-xs">
                {t('train.mine.retrySave', { defaultValue: 'Retry saving' })}
              </button>
            </div>
          )}
          {saveState === 'stale' && (
            <div role="alert" className="mt-3 space-y-2 rounded-md border border-gold-500/40 bg-gold-500/5 p-3 text-xs">
              <p className="text-chesscom-700 dark:text-chesscom-200">
                {t('train.mine.puzzleOrStudyChanged', { defaultValue: 'This game or study assignment changed while you practiced. Your attempt was not recorded for the new position or study day.' })}
              </p>
              <button type="button" onClick={onNext} className="btn-primary min-h-10 text-xs">
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t('train.mine.loadUpdated', { defaultValue: 'Load updated puzzle' })}
              </button>
            </div>
          )}

          {finished && (
            <div className="mt-2 text-xs text-chesscom-500">
              {alt ? t('train.mine.recordedAlternative',{defaultValue:'Recorded engine line (not your played continuation)'}) : t('train.mine.solution')} <span className="font-mono">{puzzle.line_san.join(' ')}</span>
            </div>
          )}

          {!finished && saveState !== 'stale' && status !== 'shown' && status !== 'checking' && (
            <div className="mt-3 flex gap-2">
              <button onClick={showHint} disabled={hint === 'move'} className="btn-secondary flex-1 text-sm">
                <Lightbulb className="h-4 w-4" /> {hint === 'none' ? t('train.puzzles.hint') : t('train.puzzles.hintMove')}
              </button>
              <button onClick={showSolution} className="btn-secondary flex-1 text-sm">
                <Eye className="h-4 w-4" /> {t('train.puzzles.solution')}
              </button>
            </div>
          )}
          {(finished || status === 'shown') && (
            <div className="mt-3 flex gap-2">
              {status === 'shown' && done && (
                <button onClick={() => { setN(0); setStatus('play'); setBoardKey((k) => k + 1); }} className="btn-secondary flex-1 text-sm">
                  <RotateCcw className="h-4 w-4" /> {t('train.puzzles.tryIt')}
                </button>
              )}
              <button onClick={onNext} disabled={(!done && !alt) || unsaved || saveState === 'stale'} className="btn-primary flex-1 text-sm">
                {t('train.nextPuzzle', { defaultValue: 'Next puzzle' })} <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
          {finished && saveState === 'error' && (
            <button type="button" onClick={leaveUnconfirmed} className="mt-2 min-h-10 w-full text-xs text-chesscom-600 underline underline-offset-2 dark:text-chesscom-300">
              {t('train.mine.continueUnsaved', { defaultValue: 'Continue without saving (this puzzle may repeat)' })}
            </button>
          )}
        </div>

        {/* Once it's over (never before — it would give the answer away): the
            coach on why the engine's move beats the one you played. */}
        {finished && (
          <div className="card p-4">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">
              {t('train.mine.coachTitle', { best: puzzle.best_san, played: puzzle.played_san })}
            </div>
            <CoachPanel
              systemConfigured={coach?.deterministic_saved === true && !!user?.id && Number.isSafeInteger(puzzle.analysis_epoch)}
              request={user?.id && Number.isSafeInteger(puzzle.analysis_epoch) ? () => coachRequest(puzzle, user.id) : null}
              autoPlay
              triggerKey={`${user?.id}:${puzzle.game_id}:${puzzle.ply}:${puzzle.analysis_epoch}`}
              deterministicSaved
              compact
            />
          </div>
        )}

        <Link to={`/review/${puzzle.game_id}?ply=${puzzle.ply}`} className="card-hover flex items-center gap-2 p-3 text-xs">
          <BookOpen className="h-4 w-4 text-chesscom-400" />
          <span className="text-chesscom-600 dark:text-chesscom-200">{t('train.openInReview', { defaultValue: 'Open this position in the full review' })}</span>
        </Link>
      </aside>
      {blocker.state === 'blocked' && (
        <div role="presentation" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4" onClick={() => blocker.reset()}>
          <div role="alertdialog" aria-modal="true" aria-label={t('train.mine.unsavedTitle', { defaultValue: 'Your practice attempt is not saved yet' })}
            className="card w-full max-w-md space-y-3 p-5 shadow-lift"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); blocker.reset(); }
              if (event.key === 'Tab') {
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
                const first = buttons[0], last = buttons[buttons.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
              }
              event.stopPropagation();
            }}>
            <h2 className="text-base font-semibold text-chesscom-900 dark:text-chesscom-100">
              {t('train.mine.unsavedTitle', { defaultValue: 'Your practice attempt is not saved yet' })}
            </h2>
            <p className="text-sm text-chesscom-600 dark:text-chesscom-300">
              {t('train.mine.unsavedDesc', { defaultValue: 'You can stay while it saves, retry a failed save, or leave without recording this attempt.' })}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" autoFocus onClick={() => blocker.reset()} className="btn-primary min-h-11 flex-1 text-sm">
                {t('train.mine.stay', { defaultValue: 'Stay here' })}
              </button>
              {saveState === 'error' && <button type="button" onClick={retrySave} className="btn-secondary min-h-11 flex-1 text-sm">
                {t('train.mine.retrySave', { defaultValue: 'Retry saving' })}
              </button>}
              <button type="button" onClick={() => { if(attemptRef.current)clearPersonalCommand(recoveryScope,attemptRef.current); blocker.proceed(); }} className="btn-secondary min-h-11 flex-1 text-sm">
                {t('train.mine.leaveUnsaved', { defaultValue: 'Leave without saving' })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="flex flex-col items-end leading-tight">
      <span className="text-[10px] uppercase tracking-wide text-chesscom-400">{label}</span>
      <span className={`font-mono text-sm font-semibold tabular-nums ${tone ?? 'text-chesscom-700 dark:text-chesscom-200'}`}>{value}</span>
    </div>
  );
}

function tagTone(c: string): string {
  if (c === 'blunder') return 'bg-mistake/15 text-mistake';
  if (c === 'mistake') return 'bg-gold-500/15 text-gold-700 dark:text-gold-400';
  if (c === 'miss') return 'bg-mistake/10 text-mistake';
  return 'bg-chesscom-100 text-chesscom-600 dark:bg-chesscom-700/40 dark:text-chesscom-300';
}
