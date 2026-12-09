// Opening trainer — the practice mode of the Openings page (roadmap #6).
// Pick a line (a built-in main line, or one from your own repertoire tree);
// Patzer plays the other side and you find your moves. Every move you miss is
// stored on the server, per profile, and comes back in a daily review queue.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Eye, GitBranch, GraduationCap, Lightbulb, Repeat, RotateCcw, Target, Trash2, Trophy, X, Zap } from 'lucide-react';
import ChessBoard from './ChessBoard';
import { api } from '../api';
import { operationId } from '../lib/operationId';
import { clearOpeningPending, openingRecoveryScope, openingRecoveryStoragePrefix, openingPendingState,
  markOpeningPendingConflict, restoreOpeningPending, retainOpeningPending,
  type OpeningMissBody, type OpeningReviewBody, type OpeningPending, type OpeningRecoveryScope } from '../lib/openingSaveRecovery';
import { openingReceiptHash,openingReceiptMatches,validOpeningReceipt,type OpeningCommittedReceipt } from '../lib/openingReceiptReconcile';
import { invalidateLearningProjections } from '../lib/learningQueries';
import {usePracticeStudyDay} from '../lib/usePracticeStudyDay';
import { useAuth } from '../state/auth';
import { soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import {
  type Branch, type DrillLine, type Side,
  branchDrills, formatMoves, isExpectedMove, isUserPly, localDay, moveLabel, moveSquares, positionAfter, sideOfPly, userMoveCount,
} from '../lib/openingTrainer';

export interface TrainerInfo {
  lines: (DrillLine & { id: string; eco: string })[];
  learned_after: number;
  due: number;
  learning: number;
  learned: number;
}

interface RepertoireSide { games: number; exposure_games?: number; moves: string[]; name: string | null; stoppedBefore?: string; branches: Branch[] }
interface ReviewItem { study_day?:string;study_offer?:string;id: number; revision: number; line_name: string; line_id: string | null; color: Side; moves: string[]; fen: string; misses: number; streak: number }
interface ReviewAnswer { due_on?:string|null;assisted?:boolean;correct: boolean; expected_san: string; expected_uci: string; streak: number; learned: boolean }
/** A first wrong try in the review: nothing given away, one more go. */
interface ReviewRetry { correct: false; retry: true }

export const TRAINER_QUERY_KEY = ['opening-trainer'];
export const trainerQueryKey = (owner: number | undefined, today = localDay(),incarnation?:string,sessionEpoch?:number) =>
  [...TRAINER_QUERY_KEY, owner, incarnation, sessionEpoch, today];
export const fetchTrainer = (owner?: number, today = localDay(),incarnation?:string) => api.get<TrainerInfo>(
  `/api/openings/trainer?today=${today}${owner === undefined ? '' : '&owner_id=' + owner}`,incarnation?{headers:{'X-Patzer-Account-Created-At':incarnation}}:undefined);

function useSaveGuard(unsaved: boolean, owner: number | undefined) {
  const { t } = useTranslation();
  const blocker = useBlocker(({currentLocation,nextLocation}) =>
    unsaved && owner !== undefined &&
    !['/login','/setup','/signup','/forgot-password','/reset-password','/verify-email'].includes(nextLocation.pathname) &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  useEffect(() => {
    if (!unsaved && blocker.state === 'blocked') blocker.proceed();
  }, [unsaved,blocker]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  }, [unsaved]);
  const leave = (fn: () => void) => {
    if (!unsaved || window.confirm(t('openings.trainer.leaveUnconfirmed', {
      defaultValue: 'Leave without confirmation? Unconfirmed moves may not have been saved.',
    }))) fn();
  };
  const notice = blocker.state === 'blocked' ? (
    <div className="card space-y-2 p-3 text-sm" role="alert">
      <p>{t('openings.trainer.unsavedNavigation', {defaultValue:'There are unconfirmed opening saves. Stay to retry, or leave without confirmation.'})}</p>
      <button type="button" onClick={() => blocker.reset()} className="btn-primary text-sm">{t('openings.trainer.stayToSave',{defaultValue:'Stay and save'})}</button>
      <button type="button" onClick={() => blocker.proceed()} className="btn-secondary text-sm">{t('openings.trainer.leaveWithoutConfirmation',{defaultValue:'Leave without confirmation'})}</button>
    </div>
  ) : null;
  return {leave,notice};
}
function useMounted() {
  const mounted = useRef(false);
  useEffect(() => { mounted.current=true; return () => { mounted.current=false; }; },[]);
  return mounted;
}
function sameOwner(owner: number | undefined, incarnation?:string,epoch?:number) {
  const state=useAuth.getState(),active=state.user;
  return owner !== undefined && active?.id === owner && active.created_at === incarnation &&
    (epoch===undefined||epoch===state.sessionEpoch);
}


/** A built-in line's name in the user's language (repertoire lines keep the
 *  ECO name, like the tree does). */
function useLineName() {
  const { t } = useTranslation();
  return (id: string | null | undefined, name: string) =>
    id ? t(`openings.trainer.lineNames.${id}`, { defaultValue: name }) : name;
}

// A drill first asks whether you know the line; "watch" plays it with arrows
// and counts nothing, "test" is the real thing.
type Phase = 'ask' | 'watch' | 'test';

type Mode =
  | { kind: 'pick' }
  // `queue`: the branches still to come after this one, of `total`.
  | { kind: 'drill'; line: DrillLine; run: number; phase: Phase; queue?: DrillLine[]; total?: number }
  | { kind: 'review'; run: number };

export default function OpeningTrainer(props: OpeningTrainerProps) {
  const { user,sessionEpoch } = useAuth();
  // Logout/login or an auth refresh can replace the underlying session while
  // the visible owner/incarnation stays identical. Retire all old callbacks.
  return <OpeningTrainerSession key={JSON.stringify([user?.id,user?.created_at,sessionEpoch])} {...props} />;
}

interface OpeningTrainerProps {
  /** Moves up to the tree node the user chose to practice, or null. */
  repertoirePrefix: string[] | null;
  repertoireScope?:string;
  onClearRepertoire: () => void;
  /** A built-in line to open right away (a link from the Learn section). */
  startLine?: string | null;
  onStartLineUsed?: () => void;
}

function OpeningTrainerSession({ repertoirePrefix,repertoireScope='', onClearRepertoire, startLine, onStartLineUsed }: OpeningTrainerProps) {
  const { user,sessionEpoch } = useAuth();
  const { t } = useTranslation();
  const recoveryScope=openingRecoveryScope(user);
  const recoveryKey=recoveryScope?JSON.stringify([recoveryScope.owner,recoveryScope.incarnation]):'';
  const [recoveryGeneration,setRecoveryGeneration]=useState(0);
  const [recoveredAck,setRecoveredAck]=useState(false);
  const [mode, setMode] = useState<Mode>({ kind: 'pick' });
  const pickerDay=usePracticeStudyDay(mode.kind==='pick');
  // Read only on mounting a new account or after an explicit resolution; a
  // live request is not treated as recovered while the drill/review is active.
  const recovered=useMemo(()=>restoreOpeningPending(recoveryScope),[recoveryKey,recoveryGeneration,mode.kind]);
  // Storage events arrive only in *other* tabs. They refresh this browser's
  // device-local command snapshot, never fetch or send a server request.
  useEffect(()=>{
    const prefix=openingRecoveryStoragePrefix(recoveryScope);
    if(!prefix)return;
    const changed=(event:StorageEvent)=>{
      if(event.key===null||event.key.startsWith(prefix))setRecoveryGeneration(n=>n+1);
    };
    const focused=()=>setRecoveryGeneration(n=>n+1);
    window.addEventListener('storage',changed);
    window.addEventListener('focus',focused);
    return ()=>{window.removeEventListener('storage',changed);window.removeEventListener('focus',focused);};
  },[recoveryKey]);
  const { data: info, isLoading, isError, refetch } = useQuery({ queryKey: trainerQueryKey(user?.id,pickerDay,user?.created_at,sessionEpoch), queryFn: () => fetchTrainer(user?.id,pickerDay,user?.created_at) });

  useEffect(() => {
    if (!startLine || !info) return;
    const line = info.lines.find((l) => l.id === startLine);
    if (line) setMode({ kind: 'drill', line, run: Date.now(), phase: 'ask' });
    onStartLineUsed?.();
  }, [startLine, info, onStartLineUsed]);

  // "Practice this line" in the tree always lands on the picker.
  useEffect(() => { if (repertoirePrefix) setMode({ kind: 'pick' }); }, [repertoirePrefix]);
  // Every switch starts at the top — a line picked far down the list would
  // otherwise open with the board half off the screen.
  useEffect(() => { window.scrollTo({ top: 0 }); }, [mode]);

  const startReview = () => setMode({ kind: 'review', run: Date.now() });
  // One branch after the other, each starting just before the other move.
  const startBranches = (drills: DrillLine[], total = drills.length) =>
    setMode({ kind: 'drill', line: drills[0]!, queue: drills.slice(1), total, run: Date.now(), phase: 'test' });

  if(recoveryScope&&mode.kind==='pick'&&recovered.length)return <OpeningRecoveryPanel key={recoveryGeneration} scope={recoveryScope} commands={recovered}
    onResolved={(acknowledged)=>{setRecoveredAck(acknowledged);setRecoveryGeneration(n=>n+1);}}/>;

  if (mode.kind === 'drill') {
    const { line, queue, total } = mode;
    return (
      <Drill
        key={mode.run}
        line={line}
        phase={mode.phase}
        due={info?.due ?? 0}
        onRestart={(phase) => setMode({ ...mode, phase: phase ?? mode.phase, run: mode.run + 1 })}
        onExit={() => setMode({ kind: 'pick' })}
        onReview={startReview}
        onBranches={!line.branch && line.branches?.length ? () => startBranches(branchDrills(line)) : undefined}
        onNextBranch={queue?.length ? () => startBranches(queue, total) : undefined}
        branchPos={line.branch && total ? { i: total - (queue?.length ?? 0), n: total } : undefined}
      />
    );
  }
  if (mode.kind === 'review') {
    return <Review key={mode.run} learnedAfter={info?.learned_after ?? 3} onExit={() => setMode({ kind: 'pick' })} />;
  }

  if (isLoading) return <div role="status" className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;
  if (isError || !info) return <div className="card p-10 text-center text-sm text-move-mistake"><p role="alert">{t('openings.trainer.loadError')}</p><button type="button" className="btn-secondary mt-3" onClick={()=>void refetch()}>{t('common.retry',{defaultValue:'Retry'})}</button></div>;

  return (
    <>
    {recoveredAck&&<p role="status" className="mb-3 text-sm text-chesscom-500">{t('openings.trainer.recoveryConfirmed',{defaultValue:'Previous opening save acknowledged. The current review queue is available below.'})}</p>}
    {recoveryScope&&<OpeningReceiptHistory scope={recoveryScope}/>}
    <Picker
      info={info}
      repertoirePrefix={repertoirePrefix}
      repertoireScope={repertoireScope}
      onClearRepertoire={onClearRepertoire}
      onStart={(line) => setMode({ kind: 'drill', line, run: Date.now(), phase: 'ask' })}
      onReview={startReview}
    />
    </>
  );
}

/** The historical list is fetched only on request; other devices have no
 * dispatched command to replay. A history GET must never post or award credit. */
function OpeningReceiptHistory({scope}:{scope:OpeningRecoveryScope}){
  const {t}=useTranslation();
  const epoch=useAuth(s=>s.sessionEpoch);
  const [state,setState]=useState<'idle'|'loading'|'ready'|'error'>('idle');
  const [receipts,setReceipts]=useState<OpeningCommittedReceipt[]>([]);
  const [unavailable,setUnavailable]=useState(0);
  const inFlight=useRef<AbortController|null>(null);
  const mounted=useMounted();
  useEffect(()=>()=>{inFlight.current?.abort();inFlight.current=null;},[]);
  async function check(){
    if(inFlight.current||!sameOwner(scope.owner,scope.incarnation,epoch))return;
    const controller=new AbortController();inFlight.current=controller;setState('loading');setReceipts([]);setUnavailable(0);
    try{
      const result=await api.get<{receipts:unknown[];limit:number;unavailable_count:number}>('/api/openings/trainer/receipts?'+new URLSearchParams({
        owner_id:String(scope.owner),account_created_at:scope.incarnation,
      }),{signal:controller.signal});
      if(controller.signal.aborted||!mounted.current||!sameOwner(scope.owner,scope.incarnation,epoch))return;
      if(result.limit!==20||!Number.isSafeInteger(result.unavailable_count)||result.unavailable_count<0||
        result.unavailable_count>20||!Array.isArray(result.receipts)||result.receipts.length+result.unavailable_count>20||
        !result.receipts.every(validOpeningReceipt)||new Set(result.receipts.map(r=>r.operation_id)).size!==result.receipts.length)throw Error('invalid_receipts');
      setReceipts(result.receipts as OpeningCommittedReceipt[]);setUnavailable(result.unavailable_count);setState('ready');
    }catch{if(!controller.signal.aborted&&mounted.current&&sameOwner(scope.owner,scope.incarnation,epoch))setState('error');}
    finally{if(inFlight.current===controller)inFlight.current=null;}
  }
  return <section className="mb-4 space-y-2 text-xs" aria-label={t('openings.trainer.receiptHistoryRegion',{defaultValue:'Confirmed opening practice history'})}>
    <button type="button" className="btn-secondary min-h-11" disabled={state==='loading'} onClick={()=>void check()}>
      {state==='loading'?t('common.loading',{defaultValue:'Loading…'}):t('openings.trainer.receiptHistoryCheck',{defaultValue:'Check saved opening attempts (read only)'})}
    </button>
    {state==='error'&&<p role="alert">{t('openings.trainer.receiptHistoryError',{defaultValue:'Could not check opening history. No attempts were sent or changed.'})}</p>}
    {state==='ready'&&<div role="region" aria-label={t('openings.trainer.receiptHistoryResults',{defaultValue:'Committed opening receipts'})} className="card max-w-xl space-y-2 p-3">
      <p className="font-semibold">{t('openings.trainer.receiptHistoryTitle',{defaultValue:'Most recent committed opening attempts (up to 20)'})}</p>
      <p className="text-chesscom-500">{t('openings.trainer.receiptHistoryExplain',{defaultValue:'Existing server receipts only. The original study day is shown where an event was recorded; no new practice is counted.'})}</p>
      {unavailable>0&&<p role="status">{t('openings.trainer.receiptHistoryUnavailable',{defaultValue:'{{count}} stored receipts could not be displayed safely. No attempts were sent or changed.',count:unavailable})}</p>}
      {receipts.length===0?(unavailable===0?<p role="status">{t('openings.trainer.receiptHistoryEmpty',{defaultValue:'No committed opening receipts in this history window.'})}</p>:null):
      <ul className="space-y-2">{receipts.map(r=><li key={r.operation_id} className="border-t border-chesscom-200 pt-2 dark:border-chesscom-700">
        <p>{r.kind==='drill_miss'?t('openings.trainer.receiptDrill',{defaultValue:'Drill miss saved'}):
          r.kind==='review_first_try'?t('openings.trainer.receiptFirstWrong',{defaultValue:'Review first wrong try'}):
          r.result==='correct'?t('openings.trainer.receiptCorrect',{defaultValue:'Review answered correctly'}):
          t('openings.trainer.receiptIncorrect',{defaultValue:'Review answered incorrectly or revealed'})}</p>
        <p>{r.study_day?t('openings.trainer.receiptStudyDay',{defaultValue:'Original study day: {{day}}',day:r.study_day}):
          t('openings.trainer.receiptDayUnknown',{defaultValue:'Original study day unavailable (no recorded event)'})}
          {' · '}{r.counted?t('openings.trainer.receiptCounted',{defaultValue:'Counted review'}):t('openings.trainer.receiptNotCounted',{defaultValue:'No counted review'})}
          {r.card_id!==null?' · '+t('openings.trainer.receiptCard',{defaultValue:'Card {{id}}',id:r.card_id}):''}</p>
      </li>)}</ul>}
    </div>}
  </section>;
}

/** Closed-tab recovery for dispatched writes only. Every retry replays the
 * original owner, day, revision and operation ID; no fresh practice credit is
 * inferred from an old acknowledgement, and nothing posts on mount. */
function OpeningRecoveryPanel({scope,commands,onResolved}:{scope:OpeningRecoveryScope;commands:OpeningPending[];onResolved:(acknowledged:boolean)=>void}){
  const {t}=useTranslation();
  const epoch=useAuth(s=>s.sessionEpoch);
  const qc=useQueryClient();
  const mounted=useMounted();
  const inFlight=useRef(false);
  const readController=useRef<AbortController|null>(null);
  useEffect(()=>()=>{readController.current?.abort();readController.current=null;},[]);
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [receiptChecks,setReceiptChecks]=useState<Record<string,'checking'|'missing'|'mismatch'|'unavailable'|'error'>>(()=>
    Object.fromEntries(commands.filter(p=>openingPendingState(scope,p)==='conflict').map(p=>[p.body.operation_id,'mismatch' as const])));
  const guard=useSaveGuard(busy!==null,scope.owner);
  const current=()=>sameOwner(scope.owner,scope.incarnation,epoch);
  const refreshIfStale=(pending:OpeningPending)=>{
    const state=openingPendingState(scope,pending);
    if(state==='present')return true;
    if(state==='absent')onResolved(false);
    else setReceiptChecks(previous=>({...previous,[pending.body.operation_id]:state==='conflict'?'mismatch':'unavailable'}));
    return false;
  };
  async function retry(pending:OpeningPending){
    if(inFlight.current||!current()||receiptChecks[pending.body.operation_id]==='mismatch'||!refreshIfStale(pending))return;
    inFlight.current=true;setBusy(pending.body.operation_id);setError(null);
    setReceiptChecks(previous=>{const next={...previous};delete next[pending.body.operation_id];return next;});
    try{
      if(pending.kind==='miss'){
        const result=await api.post<{ok:boolean}>('/api/openings/trainer/miss',pending.body,{headers:{'X-Patzer-Account-Created-At':scope.incarnation}});
        if(!result||result.ok!==true)throw Error('missing_acknowledgement');
      }else{
        const result=await api.post<ReviewAnswer|ReviewRetry>(`/api/openings/trainer/review/${pending.id}`,pending.body,{headers:{'X-Patzer-Account-Created-At':scope.incarnation}});
        if(!result||!(('retry' in result&&result.retry===true&&result.correct===false)||
          (!('retry' in result)&&typeof result.correct==='boolean'&&typeof result.expected_san==='string'&&
            /^[a-h][1-8][a-h][1-8][nbrq]?$/.test(result.expected_uci)&&Number.isInteger(result.streak)&&typeof result.learned==='boolean')))
          throw Error('missing_acknowledgement');
      }
      if(!mounted.current||!current())return;
      if(!refreshIfStale(pending))return;
      if(!clearOpeningPending(scope,pending)){onResolved(false);return;}
      void qc.invalidateQueries({queryKey:[...TRAINER_QUERY_KEY,scope.owner]});
      void qc.invalidateQueries({queryKey:['opening-trainer-review',scope.owner]});
      void invalidateLearningProjections(qc,scope.owner);
      onResolved(true);
    }catch(e){
      if(mounted.current&&current()){
        if(e instanceof Error&&e.message==='operation_conflict'){
          markOpeningPendingConflict(scope,pending);
          setReceiptChecks(previous=>({...previous,[pending.body.operation_id]:'mismatch'}));
        }
        setError(e instanceof Error?e.message:'save_failed');
      }
    }finally{
      inFlight.current=false;
      if(mounted.current&&current())setBusy(null);
    }
  }
  async function checkCommitted(pending:OpeningPending){
    if(inFlight.current||!current()||receiptChecks[pending.body.operation_id]==='mismatch'||!refreshIfStale(pending))return;
    inFlight.current=true;setBusy(pending.body.operation_id);setError(null);
    setReceiptChecks(previous=>({...previous,[pending.body.operation_id]:'checking'}));
    const controller=new AbortController();readController.current=controller;
    try{
      const requestHash=await openingReceiptHash(pending);
      if(controller.signal.aborted||!mounted.current||!current()||!refreshIfStale(pending))return;
      const result=await api.get<{state:string;receipt:unknown}>('/api/openings/trainer/receipts?'+new URLSearchParams({
        owner_id:String(scope.owner),account_created_at:scope.incarnation,
        operation_id:pending.body.operation_id,request_hash:requestHash,
      }),{signal:controller.signal});
      if(controller.signal.aborted||!mounted.current||!current()||!refreshIfStale(pending))return;
      if(result.state!=='confirmed'||!openingReceiptMatches(pending,result.receipt))throw Error('invalid_receipt');
      // An exact committed receipt resolves only the local pending retry.
      // This GET never sends a command or credits another opening attempt.
      if(!clearOpeningPending(scope,pending)){onResolved(false);return;}
      void qc.invalidateQueries({queryKey:[...TRAINER_QUERY_KEY,scope.owner]});
      void qc.invalidateQueries({queryKey:['opening-trainer-review',scope.owner]});
      void invalidateLearningProjections(qc,scope.owner);
      setReceiptChecks(previous=>{const next={...previous};delete next[pending.body.operation_id];return next;});
      onResolved(true);
    }catch(failure){
      if(!controller.signal.aborted&&mounted.current&&current()&&refreshIfStale(pending)){
        const status=(failure as {status?:unknown})?.status;
        const payload=(failure as {data?:{state?:string}})?.data;
        const mismatch=status===409&&(payload?.state==='payload_mismatch'||
          (failure instanceof Error&&failure.message==='payload_mismatch'));
        const state=mismatch?'mismatch':status===404?'missing':
          failure instanceof Error&&failure.message==='secure_hash_unavailable'?'unavailable':'error';
        if(mismatch)markOpeningPendingConflict(scope,pending);
        setReceiptChecks(previous=>({...previous,[pending.body.operation_id]:state}));
      }
    }finally{
      if(readController.current===controller)readController.current=null;
      inFlight.current=false;
      if(mounted.current&&current())setBusy(null);
    }
  }
  function dismiss(pending:OpeningPending){
    if(inFlight.current||!current())return;
    clearOpeningPending(scope,pending);
    onResolved(false);
  }
  return <section className="card mx-auto max-w-2xl space-y-3 p-5" role="region"
    aria-label={t('openings.trainer.recoveryRegion',{defaultValue:'Previous opening saves'})}>
    <h2 className="text-base font-semibold">{t('openings.trainer.recoveryTitle',{defaultValue:'Previous opening practice has unconfirmed saves'})}</h2>
    <p className="text-sm text-chesscom-600 dark:text-chesscom-300">{t('openings.trainer.recoveryDetail',{defaultValue:'These exact commands were already sent from this account, possibly before a tab was closed. Retry to confirm their server receipts. Nothing is sent automatically, and a returned receipt is not new practice.'})}</p>
    {commands.map(pending=><div key={pending.body.operation_id} className="space-y-2 border-t border-chesscom-200 pt-3 dark:border-chesscom-700">
      <p className="text-xs">{pending.kind==='miss'
        ?t('openings.trainer.recoveryMiss',{defaultValue:'Missed move in {{name}} · original study day {{day}}',name:pending.body.line_name||'—',day:pending.body.today})
        :t('openings.trainer.recoveryReview',{defaultValue:'Review item {{id}} · original study day {{day}} · revision {{revision}}',id:pending.id,day:pending.body.study_day??pending.body.today,revision:pending.body.revision})}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy!==null||receiptChecks[pending.body.operation_id]==='mismatch'} onClick={()=>void checkCommitted(pending)} className="btn-secondary min-h-11 text-sm">
          {busy===pending.body.operation_id&&receiptChecks[pending.body.operation_id]==='checking'?
            t('openings.trainer.receiptChecking',{defaultValue:'Checking original receipt…'}):
            t('openings.trainer.receiptCheck',{defaultValue:'Check original server receipt (read only)'})}
        </button>
        {receiptChecks[pending.body.operation_id]!=='mismatch'&&
        <button type="button" disabled={busy!==null} onClick={()=>void retry(pending)} className="btn-primary min-h-11 text-sm">
          {busy===pending.body.operation_id?t('openings.trainer.recoverySaving',{defaultValue:'Checking original save…'}):t('openings.trainer.recoveryRetry',{defaultValue:'Retry original save'})}
        </button>}
        <button type="button" disabled={busy!==null} onClick={()=>dismiss(pending)} className="btn-secondary min-h-11 text-sm">
          {t('openings.trainer.recoveryDismiss',{defaultValue:'Continue without confirmation'})}
        </button>
      </div>
      {receiptChecks[pending.body.operation_id]==='missing'&&<p role="status">{t('openings.trainer.receiptMissing',{defaultValue:'No committed receipt for this operation. Nothing was sent; the original retry is still available.'})}</p>}
      {receiptChecks[pending.body.operation_id]==='mismatch'&&<p role="alert">{t('openings.trainer.receiptMismatch',{defaultValue:'This operation ID has a different saved command. Nothing was sent or counted; do not retry this conflicting command.'})}</p>}
      {receiptChecks[pending.body.operation_id]==='unavailable'&&<p role="status">{t('openings.trainer.receiptUnavailable',{defaultValue:'Secure receipt comparison is unavailable. The exact original retry remains available.'})}</p>}
      {receiptChecks[pending.body.operation_id]==='error'&&<p role="alert">{t('openings.trainer.receiptError',{defaultValue:'Could not verify the committed receipt. Nothing was sent; the original retry remains available.'})}</p>}
    </div>)}
    {error&&<p role="alert" className="text-sm text-move-mistake">{t('openings.trainer.recoveryError',{defaultValue:'The original save is still unconfirmed ({{reason}}). Retry or continue without confirmation.',reason:error})}</p>}
    <p className="text-xs text-chesscom-500">{t('openings.trainer.recoveryHistory',{defaultValue:'Continuing removes only this browser retry. It never deletes server history or reopens a completed attempt.'})}</p>
    {guard.notice}
  </section>;
}

// ---- Choosing a line -----------------------------------------------------

function Picker({ info, repertoirePrefix,repertoireScope, onClearRepertoire, onStart, onReview }: {
  info: TrainerInfo;
  repertoirePrefix: string[] | null;
  repertoireScope:string;
  onClearRepertoire: () => void;
  onStart: (line: DrillLine) => void;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const white = info.lines.filter((l) => l.color === 'white');
  const black = info.lines.filter((l) => l.color === 'black');

  return (
    <div className="space-y-5">
      <p className="text-sm text-chesscom-600 dark:text-chesscom-300">{t('openings.trainer.intro')}</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <ReviewCard info={info} onReview={onReview} />
        {repertoirePrefix
          ? <RepertoireCard key={repertoireScope} prefix={repertoirePrefix} scope={repertoireScope} onClose={onClearRepertoire} onStart={onStart} />
          : (
            <div className="card flex items-start gap-3 p-4 text-sm text-chesscom-600 dark:text-chesscom-300">
              <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" />
              <span>{t('openings.trainer.repertoireHint')}</span>
            </div>
          )}
      </div>

      <LineGroup title={t('openings.trainer.linesWhite')} lines={white} onStart={onStart} />
      <LineGroup title={t('openings.trainer.linesBlack')} lines={black} onStart={onStart} />
    </div>
  );
}

function ReviewCard({ info, onReview }: { info: TrainerInfo; onReview: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="card p-4">
      <div className="flex items-center gap-2">
        <Repeat className="h-4 w-4 text-board-dark" />
        <h2 className="text-sm font-semibold">{t('openings.trainer.reviewTitle')}</h2>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div>
          <div className="font-mono text-3xl font-bold tabular-nums text-chesscom-900 dark:text-chesscom-100">{info.due}</div>
          <div className="text-xs text-chesscom-500">{t('openings.trainer.dueToday')}</div>
        </div>
        <button onClick={onReview} disabled={info.due === 0} className="btn-primary whitespace-nowrap text-sm">
          {t('openings.trainer.reviewStart')} <ArrowRight className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3 text-xs text-chesscom-500">
        {info.learning + info.learned > 0
          ? t('openings.trainer.reviewCounts', { learning: info.learning, learned: info.learned })
          : t('openings.trainer.reviewEmpty', { n: info.learned_after })}
        {info.due === 0 && info.learning > 0 && <> {t('openings.trainer.nothingDue')}</>}
      </div>
    </section>
  );
}

function RepertoireCard({ prefix,scope, onClose, onStart }: {
  prefix: string[];
  scope:string;
  onClose: () => void;
  onStart: (line: DrillLine) => void;
}) {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  const key = prefix.join(' ');
  const { data, isLoading, isError } = useQuery({
    queryKey: ['opening-trainer-repertoire', user?.id, user?.created_at, sessionEpoch, key,scope],
    queryFn: () => api.get<Record<Side, RepertoireSide>>(`/api/openings/trainer/repertoire?moves=${encodeURIComponent(key)}&owner_id=${user?.id ?? ''}${scope?'&'+scope:''}`,user?.created_at?{headers:{'X-Patzer-Account-Created-At':user.created_at}}:undefined),
  });
  const [chosen, setChosen] = useState<Side | null>(null);
  useEffect(() => setChosen(null), [key]);

  // Preselect the color you actually reach this position with.
  const color: Side = chosen ?? (data && (data.black.exposure_games??data.black.games) > (data.white.exposure_games??data.white.games) ? 'black' : 'white');
  const side = data?.[color];
  const own = side ? userMoveCount(side.moves, color) : 0;

  return (
    <section className="card border-gold-500/60 p-4">
      <div className="flex items-center gap-2">
        <GraduationCap className="h-4 w-4 text-gold-600" />
        <h2 className="text-sm font-semibold">{t('openings.trainer.fromRepertoire')}</h2>
        <button onClick={onClose} className="ml-auto rounded p-1 text-chesscom-400 hover:text-chesscom-700 dark:hover:text-chesscom-200" aria-label={t('openings.trainer.close')}>
          <X className="h-4 w-4" />
        </button>
      </div>

      {isLoading && <div role="status" className="mt-3 text-sm text-chesscom-500">{t('common.loading')}</div>}
      {isError && <div role="alert" className="mt-3 text-sm text-move-mistake">{t('openings.trainer.loadError')}</div>}
      {data && side && (
        <>
          <div className="mt-2 text-sm font-medium text-chesscom-900 dark:text-chesscom-100">
            {side.name ?? t('openings.trainer.myLine')}
          </div>
          <div className="mt-1 font-mono text-xs leading-relaxed text-chesscom-600 dark:text-chesscom-300">
            {formatMoves(side.moves) || t('openings.startPosition')}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-chesscom-500">{t('openings.trainer.iPlay')}</span>
            {(['white', 'black'] as const).map((c) => (
              <button
                key={c}
                onClick={() => setChosen(c)}
                className={`rounded-md border px-2.5 py-1 transition-colors ${
                  c === color
                    ? 'border-gold-500 bg-gold-500/15 text-chesscom-900 dark:text-chesscom-100'
                    : 'border-chesscom-200 text-chesscom-600 hover:bg-chesscom-100 dark:border-chesscom-700 dark:text-chesscom-300 dark:hover:bg-chesscom-700/40'
                }`}
              >
                {c === 'white' ? t('openings.trainer.white') : t('openings.trainer.black')}
                {' · '}
                {t('openings.trainer.games', { count: data[c].games })}
              </button>
            ))}
          </div>

          {side.games === 0 && own > 0 && (
            <div className="mt-2 text-xs text-chesscom-500">{side.exposure_games ? t('openings.trainer.notAnalyzed',{defaultValue:'You have reached this line, but no current admitted analysis supports a personal continuation.'}) : t('openings.trainer.notReached')}</div>
          )}
          {side.exposure_games !== undefined && <p className="mt-2 text-xs text-chesscom-500">{t('openings.trainer.repertoireCoverage',{defaultValue:'{{analyzed}} analyzed / {{exposure}} replayable games for this side and position.',analyzed:side.games,exposure:side.exposure_games})}</p>}
          {side.stoppedBefore && (
            <div className="mt-2 text-xs text-gold-700 dark:text-gold-300">{t('openings.trainer.stoppedBefore', { san: side.stoppedBefore })}</div>
          )}
          {side.games > 0 && own > 0 && (
            <div className="mt-2 text-xs text-chesscom-500">{t('openings.trainer.yourHabits')}</div>
          )}
          {own === 0 && <div className="mt-2 text-xs text-move-mistake">{t('openings.trainer.tooShort')}</div>}
          {own > 0 && side.branches.length > 0 && (
            <div className="mt-2 flex items-start gap-1.5 text-xs text-chesscom-500">
              <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('openings.trainer.repertoireBranches', { count: side.branches.length })}</span>
            </div>
          )}

          <button
            disabled={own === 0}
            onClick={() => onStart({ name: side.name ?? t('openings.trainer.myLine'), color, moves: side.moves, branches: side.branches })}
            className="btn-primary mt-3 w-full text-sm"
          >
            {t('openings.trainer.start')} <ArrowRight className="h-4 w-4" />
          </button>
        </>
      )}
    </section>
  );
}

function LineGroup({ title, lines, onStart }: {
  title: string;
  lines: TrainerInfo['lines'];
  onStart: (line: DrillLine) => void;
}) {
  const { t } = useTranslation();
  const lineName = useLineName();
  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-chesscom-500">{title}</h2>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {lines.map((line) => (
          <button key={line.id} onClick={() => onStart(line)} className="card-hover p-3 text-left">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 rounded bg-chesscom-100 px-1.5 py-0.5 font-mono text-[11px] text-chesscom-600 dark:bg-chesscom-900/60 dark:text-chesscom-300">
                {line.eco}
              </span>
              <span className="line-clamp-2 text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{lineName(line.id, line.name)}</span>
            </div>
            <div className="mt-1.5 truncate font-mono text-xs text-chesscom-500">
              {formatMoves(line.moves.slice(0, 6))} …
            </div>
            <div className="mt-1 text-[11px] text-chesscom-400">
              {t('openings.trainer.movesToFind', { count: userMoveCount(line.moves, line.color) })}
              {!!line.branches?.length && <> · {t('openings.trainer.branchCount', { count: line.branches.length })}</>}
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---- Practising a line ---------------------------------------------------

function Drill({ line, phase: startPhase, due, onRestart, onExit, onReview, onBranches, onNextBranch, branchPos }: {
  line: DrillLine;
  phase: Phase;
  due: number;
  /** Start the line again — in `phase` when given, else in the same one. */
  onRestart: (phase?: Phase) => void;
  onExit: () => void;
  onReview: () => void;
  /** Practise the line's branches (offered on a main line that has some). */
  onBranches?: () => void;
  /** On to the next branch, when this is a branch and more follow. */
  onNextBranch?: () => void;
  branchPos?: { i: number; n: number };
}) {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  // Once a line is started, crossing midnight must not silently change the
  // original study day of its first missed-move command.
  const [runStudyDay]=useState(localDay);
  const qc = useQueryClient();
  const lineName = useLineName();
  const [phase, setPhase] = useState<Phase>(startPhase);
  const watching = phase === 'watch';
  // A branch starts just before the opponent's other move.
  const start = line.branch?.at ?? 0;
  const [ply, setPly] = useState(start);
  // Keep each logical miss's original payload until acknowledged.
  type MissSave = { body: OpeningMissBody; status:'pending'|'error'|'saved'|'blocked' };
  const savesRef = useRef(new Map<number,MissSave>());
  const [saves, setSaves] = useState<MissSave[]>([]);
  const mounted = useMounted();
  const owner = user?.id;
  const incarnation=user?.created_at;
  const current=()=>sameOwner(owner,incarnation,sessionEpoch);
  const recoveryScope=openingRecoveryScope(user);
  const [volatile,setVolatile]=useState(false);
  const missedCount = saves.filter(s => s.status === 'saved').length;
  const pendingCount = saves.filter(s => s.status === 'pending').length;
  const failedCount = saves.filter(s => s.status === 'error').length;
  const blockedCount = saves.filter(s => s.status === 'blocked').length;
  const guard = useSaveGuard(pendingCount + failedCount + blockedCount > 0,owner);

  const [slipped, setSlipped] = useState<Set<number>>(() => new Set());
  const [wrongAt, setWrongAt] = useState<number | null>(null);
  const [hint, setHint] = useState(false);
  const [boardKey, setBoardKey] = useState(0);

  const total = line.moves.length;
  const done = ply >= total;
  const userTurn = phase !== 'ask' && !done && isUserPly(ply, line.color);
  const { fen, lastMove } = useMemo(() => positionAfter(line.moves, ply), [line.moves, ply]);
  const ownTotal = userMoveCount(line.moves, line.color, start);
  const ownDone = userMoveCount(line.moves.slice(0, ply), line.color, start);
  const wrong = wrongAt === ply;

  // Patzer plays the other side after a short pause, so you see each move arrive.
  useEffect(() => {
    if (phase === 'ask' || done || userTurn) return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(line.moves[ply]!));
      setPly(ply + 1);
    }, ply === start ? (line.branch ? 900 : 700) : 450);
    return () => window.clearTimeout(id);
  }, [phase, ply, done, userTurn, line.moves, line.branch, start]);

  const arrows = useMemo(() => {
    if (!(hint || watching) || !userTurn) return [];
    const sq = moveSquares(fen, line.moves[ply]!);
    return sq ? [{ orig: sq[0], dest: sq[1], brush: watching ? 'green' : 'paleBlue' }] : [];
  }, [hint, watching, userTurn, fen, line.moves, ply]);

  function publishSaves() {
    if (mounted.current && current()) setSaves(Array.from(savesRef.current.values()));
  }

  async function persistMiss(at: number, save: MissSave) {
    if (!mounted.current || !current()) return;
    const pending:OpeningPending={kind:'miss',body:save.body};
    const retained=retainOpeningPending(recoveryScope,pending);
    if(openingPendingState(recoveryScope,pending)==='conflict'){
      savesRef.current.set(at,{...save,status:'blocked'});publishSaves();return;
    }
    if(!retained)setVolatile(true);
    savesRef.current.set(at,{...save,status:'pending'});
    publishSaves();
    try {
      const result = await api.post<{ok:boolean}>('/api/openings/trainer/miss',save.body,incarnation?{headers:{'X-Patzer-Account-Created-At':incarnation}}:undefined);
      if (result?.ok !== true) throw new Error('missing_acknowledgement');
      if(!mounted.current||!current())return;
      clearOpeningPending(recoveryScope,pending);
      savesRef.current.set(at,{...save,status:'saved'});
      if (owner!==undefined) {
        void qc.invalidateQueries({queryKey:[...TRAINER_QUERY_KEY,owner]});
        void invalidateLearningProjections(qc,owner);
      }
    } catch (err) {
      if(mounted.current&&current()){
        const conflict=err instanceof Error&&err.message==='operation_conflict';
        if(conflict)markOpeningPendingConflict(recoveryScope,pending);
        savesRef.current.set(at,{...save,status:conflict?'blocked':'error'});
      }
    }
    publishSaves();
  }

  function miss(at: number) {
    if (savesRef.current.has(at) || owner === undefined || !current()) return;
    void persistMiss(at,{body:{moves:line.moves.slice(0,at+1),color:line.color,line_name:line.name,
      today:runStudyDay,operation_id:operationId(),owner_id:owner},status:'pending'});
  }

  function retryMisses() {
    for (const [at,save] of savesRef.current) if (save.status === 'error') void persistMiss(at,save);
  }

  function onMove(uci: string) {
    if (!userTurn) { setBoardKey((k) => k + 1); return; }
    const expected = line.moves[ply]!;
    if (isExpectedMove(fen, uci, expected)) {
      soundForMove(inferMoveFlagsFromSan(expected));
      setWrongAt(null);
      setHint(false);
      setPly(ply + 1);
      return;
    }
    setBoardKey((k) => k + 1);
    if (watching) return;
    setSlipped(new Set(slipped).add(ply));
    // One wrong try may be a slip of the finger or a good move of another
    // line; the second one means you don't know it — into the review, and
    // the arrow shows the way on.
    if (wrong) { miss(ply); setHint(true); }
    setWrongAt(ply);
  }

  function showMove() {
    setHint(true);
    setSlipped(new Set(slipped).add(ply));
    miss(ply);
  }

  const firstTry = ownTotal - slipped.size;
  const name = lineName(line.id, line.name);

  let status: React.ReactNode;
  if (phase === 'ask') {
    status = (
      <div className="card space-y-3 p-4">
        <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{t('openings.trainer.askTitle')}</div>
        <button onClick={() => setPhase('watch')} className="btn-secondary w-full justify-start text-left text-sm">
          <Eye className="h-4 w-4 shrink-0" />
          <span><span className="font-semibold">{t('openings.trainer.watchFirst')}</span><br /><span className="text-xs font-normal text-chesscom-500">{t('openings.trainer.watchFirstDesc')}</span></span>
        </button>
        <button onClick={() => setPhase('test')} className="btn-secondary w-full justify-start text-left text-sm">
          <Target className="h-4 w-4 shrink-0" />
          <span><span className="font-semibold">{t('openings.trainer.practiseNow')}</span><br /><span className="text-xs font-normal text-chesscom-500">{t('openings.trainer.practiseNowDesc')}</span></span>
        </button>
        {onBranches && (
          <button onClick={() => guard.leave(onBranches)} className="btn-secondary w-full justify-start text-left text-sm">
            <GitBranch className="h-4 w-4 shrink-0" />
            <span><span className="font-semibold">{t('openings.trainer.practiseBranches', { count: line.branches!.length })}</span><br /><span className="text-xs font-normal text-chesscom-500">{t('openings.trainer.practiseBranchesDesc')}</span></span>
          </button>
        )}
      </div>
    );
  } else if (done && watching) {
    status = (
      <div className="card border-board-dark bg-board-dark/5 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Eye className="h-4 w-4 text-board-dark" /> {t('openings.trainer.watchedTitle')}
        </div>
        <div className="mt-1 text-sm text-chesscom-700 dark:text-chesscom-200">{t('openings.trainer.watchedText')}</div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={() => onRestart('test')} className="btn-primary flex-1 whitespace-nowrap text-sm">
            <Target className="h-4 w-4" /> {t('openings.trainer.practiseNow')}
          </button>
          <button onClick={() => onRestart('watch')} className="btn-secondary flex-1 whitespace-nowrap text-sm">
            <RotateCcw className="h-4 w-4" /> {t('openings.trainer.watchAgain')}
          </button>
        </div>
      </div>
    );
  } else if (done) {
    status = (
      <div className="card border-board-dark bg-board-dark/5 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Trophy className="h-4 w-4 text-gold-500" /> {t(line.branch ? 'openings.trainer.branchDoneTitle' : 'openings.trainer.doneTitle')}
        </div>
        <div className="mt-1 text-sm text-chesscom-700 dark:text-chesscom-200">
          {t('openings.trainer.doneScore', { first: firstTry, total: ownTotal })}
        </div>
        {missedCount > 0 && <div className="mt-1 text-xs text-chesscom-500">{t('openings.trainer.doneMissed')}</div>}
        {line.branch && !onNextBranch && <div className="mt-1 text-xs text-chesscom-500">{t('openings.trainer.branchesAllDone')}</div>}
        {onNextBranch && (
          <button onClick={() => guard.leave(onNextBranch)} className="btn-primary mt-3 w-full text-sm">
            <GitBranch className="h-4 w-4" /> {t('openings.trainer.nextBranch')} <ArrowRight className="h-4 w-4" />
          </button>
        )}
        {onBranches && (
          <button onClick={() => guard.leave(onBranches)} className="btn-primary mt-3 w-full text-sm">
            <GitBranch className="h-4 w-4" /> {t('openings.trainer.practiseBranches', { count: line.branches!.length })}
          </button>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={() => guard.leave(() => onRestart())} className="btn-secondary flex-1 text-sm">
            <RotateCcw className="h-4 w-4" /> {t('openings.trainer.again')}
          </button>
          {due > 0 && (
            <button onClick={() => guard.leave(onReview)} className="btn-primary flex-1 whitespace-nowrap text-sm">
              <Repeat className="h-4 w-4" /> {t('openings.trainer.reviewStartN', { n: due })}
            </button>
          )}
        </div>
      </div>
    );
  } else if (userTurn) {
    const text = watching
      ? t('openings.trainer.watchArrow')
      : wrong && hint ? t('openings.trainer.wrongAgain')
        : wrong ? t('openings.trainer.wrong')
          : hint ? t('openings.trainer.playArrow')
            : t('openings.trainer.yourMove');
    status = (
      <div className={`card p-4 ${wrong ? 'border-move-mistake bg-move-mistake/5' : ''}`}>
        <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
          {wrong
            ? <X className="mt-0.5 h-4 w-4 shrink-0 text-move-mistake" />
            : (hint || watching) && <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" />}
          <span>{text}</span>
        </div>
        {!hint && !watching && (
          <button onClick={showMove} className="btn-secondary mt-3 w-full text-sm">
            <Lightbulb className="h-4 w-4" /> {t('openings.trainer.showMove')}
          </button>
        )}
      </div>
    );
  } else {
    status = <div className="card p-4 text-sm text-chesscom-500">{t('openings.trainer.opponentMove')}</div>;
  }

  return (
    <div className="grid w-full min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)] lg:items-start">
      <div className={`mx-auto w-full min-w-0 max-w-[720px] board-theme-${user?.profile.board_theme ?? 'green'}`}>
        <ChessBoard
          fen={fen}
          orientation={line.color}
          turnColor={sideOfPly(ply)}
          movable={userTurn}
          onMove={onMove}
          lastMove={lastMove as never}
          arrows={arrows as never}
          resetKey={boardKey}
        />
      </div>

      <aside className="min-w-0 space-y-3">
        <LineHeader name={name} eco={line.eco ?? null} color={line.color}>
          {branchPos && (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-gold-500/15 px-2 py-0.5 text-[11px] font-medium text-gold-700 dark:text-gold-300">
              <GitBranch className="h-3 w-3" /> {t('openings.trainer.branchOf', { i: branchPos.i, n: branchPos.n })}
            </div>
          )}
          {phase !== 'ask' && (
            <>
              <div className="mt-3 flex items-center justify-between text-xs text-chesscom-500">
                <span>{watching ? t('openings.trainer.watching') : t('openings.trainer.progress', { done: ownDone, total: ownTotal })}</span>
                {missedCount > 0 && <span className="text-move-mistake">{t('openings.trainer.missedCount', { count: missedCount })}</span>}
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-chesscom-100 dark:bg-chesscom-700">
                <div className="h-full rounded-full bg-board-dark transition-all" style={{ width: `${ownTotal ? (ownDone / ownTotal) * 100 : 0}%` }} />
              </div>
            </>
          )}
        </LineHeader>

        {line.branch && ply > line.branch.at && <BranchNote line={line} />}

        {status}
        {pendingCount > 0 && <div role="status" className="card p-3 text-sm">{t('openings.trainer.savingMisses',{defaultValue:'Saving missed moves…'})}</div>}
        {volatile&&(pendingCount>0||failedCount>0)&&<p role="status" className="text-xs text-chesscom-500">{t('openings.trainer.recoveryUnavailable',{defaultValue:'Browser recovery storage is unavailable. A closed tab may lose these exact retries; the server may already have saved them.'})}</p>}
        {failedCount > 0 && (
          <div role="alert" className="card space-y-2 border-move-mistake p-3 text-sm">
            <p>{t('openings.trainer.missSaveFailed',{defaultValue:'Some missed moves were not confirmed. Retry to add them to your review queue.'})}</p>
            <button type="button" onClick={retryMisses} className="btn-secondary text-sm">{t('openings.trainer.retrySave',{defaultValue:'Retry saving'})}</button>
          </div>
        )}
        {blockedCount>0&&<p role="alert" className="card border-move-mistake p-3 text-sm">{t('openings.trainer.receiptMismatch',{defaultValue:'This operation ID has a different saved command. Nothing was sent or counted; do not retry this conflicting command.'})}</p>}
        {guard.notice}

        {phase !== 'ask' && <MovesSoFar moves={line.moves.slice(0, ply)} />}

        <div className="flex gap-2">
          {phase !== 'ask' && !done && (
            <button onClick={() => guard.leave(() => onRestart())} className="btn-ghost flex-1 text-sm">
              <RotateCcw className="h-4 w-4" /> {t('openings.trainer.restart')}
            </button>
          )}
          <button onClick={() => guard.leave(onExit)} className="btn-ghost flex-1 text-sm">{t('openings.trainer.otherLine')}</button>
        </div>
      </aside>
    </div>
  );
}

/** What the opponent did differently in a branch, once it's on the board. */
function BranchNote({ line }: { line: DrillLine }) {
  const { t } = useTranslation();
  const b = line.branch!;
  const move = moveLabel(line.moves, b.at);
  const main = b.mainMove ? moveLabel([...line.moves.slice(0, b.at), b.mainMove], b.at) : null;
  const Icon = b.trap ? Zap : GitBranch;
  return (
    <div className={`card p-4 text-sm ${b.trap ? 'border-gold-500/60 bg-gold-500/5' : ''}`}>
      <div className="flex items-start gap-2 text-chesscom-700 dark:text-chesscom-200">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" />
        <span>
          {main
            ? t(b.trap ? 'openings.trainer.branchTrap' : 'openings.trainer.branchText', { move, main })
            : t('openings.trainer.branchTextNoMain', { move })}
        </span>
      </div>
      {b.games != null && (
        <div className="mt-1 text-xs text-chesscom-500">
          {b.played
            ? t('openings.trainer.branchPlayed', { count: b.games, played: b.played })
            : t('openings.trainer.branchGames', { count: b.games })}
        </div>
      )}
    </div>
  );
}

// ---- The daily review ----------------------------------------------------

function Review({ learnedAfter, onExit }: { learnedAfter: number; onExit: () => void }) {
  const { t } = useTranslation();
  const { user,sessionEpoch } = useAuth();
  const qc = useQueryClient();
  const lineName = useLineName();
  const owner = user?.id;
  const incarnation=user?.created_at;
  const current=()=>sameOwner(owner,incarnation,sessionEpoch);
  const recoveryScope=openingRecoveryScope(user);
  const [today] = useState(localDay);
  const mounted = useMounted();
  // One snapshot of today's queue per session — answering reschedules items,
  // and a refetch mid-way would reshuffle the list under your feet.
  const { data, isLoading, isError } = useQuery({
    queryKey: ['opening-trainer-review', owner, incarnation, sessionEpoch, today],
    queryFn: () => api.get<{ items: ReviewItem[] }>(`/api/openings/trainer/review?today=${today}&owner_id=${owner ?? ''}`,incarnation?{headers:{'X-Patzer-Account-Created-At':incarnation}}:undefined),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const items = data?.items ?? [];
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<ReviewAnswer | null>(null);
  // Whether "show me the move" gave the answer away (rather than a wrong guess).
  const [revealed, setRevealed] = useState(false);
  // After a miss you play the move of the line once yourself, so it sticks.
  const [replayed, setReplayed] = useState(false);
  // A first wrong try, like in the drill: said so, but one more go before
  // the move is given away.
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  type ReviewCommand = { id:number; body: OpeningReviewBody };
  const command = useRef<ReviewCommand|null>(null);
  const inFlight = useRef(false);
  const [volatile,setVolatile]=useState(false);
  const [saveError, setSaveError] = useState<string|null>(null);
  const guard = useSaveGuard(busy || (saveError !== null && saveError !== 'stale_review'),owner);
  const [counted, setCounted] = useState(0);
  const [right, setRight] = useState(0);
  const [boardKey, setBoardKey] = useState(0);

  const item = items[index] ?? null;
  const missed = !!answer && !answer.correct;
  // Once the move of the line has been played (right away, or after a miss)
  // the board shows it; until then, the position with an arrow after a miss.
  const shown = useMemo(() => {
    if (!item) return null;
    if (answer && (answer.correct || replayed)) {
      return positionAfter([...item.moves, answer.expected_san], item.moves.length + 1);
    }
    return positionAfter(item.moves, item.moves.length);
  }, [item, answer, replayed]);
  const arrows = useMemo(() => {
    if (!missed || replayed) return [];
    const uci = answer!.expected_uci;
    return [{ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'green' }];
  }, [missed, replayed, answer]);

  async function persistReview(cmd: ReviewCommand) {
    if (inFlight.current || !mounted.current || !current()) return;
    inFlight.current=true;
    const pending:OpeningPending={kind:'review',id:cmd.id,body:cmd.body};
    const retained=retainOpeningPending(recoveryScope,pending);
    if(openingPendingState(recoveryScope,pending)==='conflict'){
      inFlight.current=false;setSaveError('operation_conflict');return;
    }
    if(!retained)setVolatile(true);
    setBusy(true); setSaveError(null);
    try {
      const r=await api.post<ReviewAnswer | ReviewRetry>(`/api/openings/trainer/review/${cmd.id}`,cmd.body,incarnation?{headers:{'X-Patzer-Account-Created-At':incarnation}}:undefined);
      if (!mounted.current || !current()) return;
      if (r && 'retry' in r && r.retry === true && r.correct === false) {
        clearOpeningPending(recoveryScope,pending);
        command.current=null;
        setVolatile(false);
        setTried(true);
        setBoardKey(k=>k+1);
        void invalidateLearningProjections(qc,cmd.body.owner_id);
        return;
      }
      if (!r || 'retry' in r || typeof r.correct !== 'boolean' || typeof r.expected_san !== 'string'
        || !/^[a-h][1-8][a-h][1-8][nbrq]?$/.test(r.expected_uci) || !Number.isInteger(r.streak)
        || typeof r.learned !== 'boolean') throw new Error('missing_acknowledgement');
      clearOpeningPending(recoveryScope,pending);
      command.current=null;
      setVolatile(false);
      setAnswer(r);
      setCounted(n=>n+1);
      setRevealed('reveal' in cmd.body);
      if (r.correct) {
        if(!r.assisted)setRight(n=>n+1);
        soundForMove(inferMoveFlagsFromSan(r.expected_san));
      } else setBoardKey(k=>k+1);
      void qc.invalidateQueries({queryKey:[...TRAINER_QUERY_KEY,owner]});
      void invalidateLearningProjections(qc,cmd.body.owner_id);
    } catch (err) {
      if (mounted.current && current()) {
        if(err instanceof Error&&err.message==='stale_review'){
          clearOpeningPending(recoveryScope,pending);
          setVolatile(false);
        }
        if(err instanceof Error&&err.message==='operation_conflict')
          markOpeningPendingConflict(recoveryScope,pending);
        setSaveError(err instanceof Error ? err.message : 'save_failed');
        setBoardKey(k=>k+1);
      }
    } finally {
      inFlight.current=false;
      if (mounted.current && current()) setBusy(false);
    }
  }
  function submit(body: {uci:string;first?:boolean}|{reveal:true}) {
    if (!item || command.current || owner === undefined || !current()) return;
    command.current={id:item.id,body:{...body,today,operation_id:operationId(),owner_id:owner,revision:item.revision,study_day:item.study_day,study_offer:item.study_offer}};
    void persistReview(command.current);
  }

  function onMove(uci: string) {
    if (!item || busy || saveError || command.current) { setBoardKey((k) => k + 1); return; }
    if (!answer) { void submit({ uci, first: !tried }); return; }
    if (missed && !replayed && isExpectedMove(item.fen, uci, answer.expected_san)) {
      setReplayed(true);
      soundForMove(inferMoveFlagsFromSan(answer.expected_san));
      return;
    }
    // Anything else snaps back — and brings the arrow back with it.
    setBoardKey((k) => k + 1);
  }

  function next() {
    command.current=null;
    setSaveError(null);
    setAnswer(null);
    setRevealed(false);
    setReplayed(false);
    setTried(false);
    setIndex((i) => i + 1);
  }

  // Once the move of the line is on the board, the next one follows by itself
  // after a moment to take it in ("Next" skips the wait).
  const settled = !!answer && (answer.correct || replayed);
  useEffect(() => {
    if (!settled) return;
    const id = window.setTimeout(next, answer?.learned ? 2200 : 1400);
    return () => window.clearTimeout(id);
  }, [settled, answer]);

  // "I don't play this any more": out of the queue for good. Not offered once
  // the answer is settled — the auto-advance would move on a second time.
  async function remove() {
    if (!item || inFlight.current || command.current || !current()) return;
    inFlight.current=true;
    setBusy(true);
    try {
      await api.del(`/api/openings/trainer/review/${item.id}?owner_id=${owner}&revision=${item.revision}`,incarnation?{headers:{'X-Patzer-Account-Created-At':incarnation}}:undefined);
      if (mounted.current && current()) {
        void qc.invalidateQueries({queryKey:[...TRAINER_QUERY_KEY,owner]});
        if(owner!==undefined)void invalidateLearningProjections(qc,owner);
        next();
      }
    } catch { if (mounted.current && current()) setSaveError('remove_failed'); } finally {
      inFlight.current=false;
      if (mounted.current && current()) setBusy(false);
    }
  }

  if (isLoading) return <div role="status" className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>;
  if (isError) return <div role="alert" className="card p-10 text-center text-sm text-move-mistake">{t('openings.trainer.loadError')}</div>;

  if (!item || !shown) {
    return (
      <div className="card mx-auto flex max-w-lg flex-col items-center gap-2 p-10 text-center">
        <Trophy className="h-8 w-8 text-gold-500" />
        <div className="text-base font-semibold">{t('openings.trainer.reviewDone')}</div>
        {items.length > 0 && (
          <div className="text-sm text-chesscom-500">{t('openings.trainer.reviewScore', { right, total: counted })}</div>
        )}
        <button onClick={() => guard.leave(onExit)} className="btn-primary mt-2 text-sm">{t('openings.trainer.back')}</button>
      </div>
    );
  }

  return (
    <div className="grid w-full min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(280px,340px)] lg:items-start">
      <div className={`mx-auto w-full min-w-0 max-w-[720px] board-theme-${user?.profile.board_theme ?? 'green'}`}>
        <ChessBoard
          fen={shown.fen}
          orientation={item.color}
          turnColor={item.color}
          movable={!busy && !saveError && (!answer || (missed && !replayed))}
          onMove={onMove}
          lastMove={shown.lastMove as never}
          arrows={arrows as never}
          resetKey={boardKey}
        />
      </div>

      <aside className="min-w-0 space-y-3">
        <LineHeader name={item.line_name ? lineName(item.line_id, item.line_name) : t('openings.trainer.myLine')} eco={null} color={item.color}>
          <div className="mt-3 text-xs text-chesscom-500">
            {t('openings.trainer.reviewProgress', { i: index + 1, n: items.length })}
          </div>
        </LineHeader>

        {!answer ? (
          <div className={`card p-4 ${tried ? 'border-move-mistake bg-move-mistake/5' : ''}`}>
            {tried ? (
              <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
                <X className="mt-0.5 h-4 w-4 shrink-0 text-move-mistake" /> <span>{t('openings.trainer.wrong')}</span>
              </div>
            ) : (
              <>
                <div className="text-sm text-chesscom-700 dark:text-chesscom-200">{t('openings.trainer.reviewTask')}</div>
                <div className="mt-1 text-xs text-chesscom-500">{t('openings.trainer.reviewTaskHint')}</div>
              </>
            )}
            <button onClick={() => void submit({ reveal: true })} disabled={busy || !!saveError} className="btn-secondary mt-3 w-full text-sm">
              <Lightbulb className="h-4 w-4" /> {t('openings.trainer.showMove')}
            </button>
          </div>
        ) : answer.correct ? (
          <div className="card border-board-dark bg-board-dark/5 p-4">
            <div className="flex items-start gap-2 text-sm font-semibold">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-board-dark" /> {t('openings.trainer.correct')}
            </div>
            <div className="mt-1 text-xs text-chesscom-500">
              {answer.due_on? t('openings.trainer.scheduledRecall',{defaultValue:'Next recall: {{day}}',day:answer.due_on}):answer.learned
                ? t('openings.trainer.learned')
                : t('openings.trainer.backTomorrow', { streak: answer.streak, n: learnedAfter })}
            </div>
            {answer.assisted&&<p role="status" className="text-xs">{t('openings.trainer.assistedRecall',{defaultValue:'Correct after a retry; not an independent first answer.'})}</p>}
            <button onClick={next} className="btn-primary mt-3 w-full text-sm">
              {t('openings.trainer.next')} <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        ) : replayed ? (
          <div className="card border-board-dark bg-board-dark/5 p-4">
            <div className="flex items-start gap-2 text-sm font-semibold">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-board-dark" /> {t('openings.trainer.reviewReplayed', { san: answer.expected_san })}
            </div>
            <div className="mt-1 text-xs text-chesscom-500">{t('openings.trainer.startsOver')}</div>
            <button onClick={next} className="btn-primary mt-3 w-full text-sm">
              {t('openings.trainer.next')} <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className={`card p-4 ${revealed ? 'border-gold-500/60 bg-gold-500/5' : 'border-move-mistake bg-move-mistake/5'}`}>
            <div className="flex items-start gap-2 text-sm font-semibold">
              {revealed
                ? <><Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" /> {t('openings.trainer.reviewRevealed', { san: answer.expected_san })}</>
                : <><X className="mt-0.5 h-4 w-4 shrink-0 text-move-mistake" /> {t('openings.trainer.reviewWrong', { san: answer.expected_san })}</>}
            </div>
            <div className="mt-1 text-sm text-chesscom-700 dark:text-chesscom-200">{t('openings.trainer.reviewPlayIt')}</div>
            <button onClick={next} className="btn-secondary mt-3 w-full text-sm">
              {t('openings.trainer.next')} <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        )}

        {busy && <div role="status" className="card p-3 text-sm">{t('openings.trainer.savingAnswer',{defaultValue:'Saving review answer…'})}</div>}
        {volatile&&(busy||!!saveError)&&<p role="status" className="text-xs text-chesscom-500">{t('openings.trainer.recoveryUnavailable',{defaultValue:'Browser recovery storage is unavailable. A closed tab may lose these exact retries; the server may already have saved them.'})}</p>}
        {saveError && (
          <div role="alert" className="card space-y-2 border-move-mistake p-3 text-sm">
            <p>{saveError === 'stale_review'
              ? t('openings.trainer.staleReview',{defaultValue:'This review item changed. Reload the queue before answering it again.'})
              : saveError === 'operation_conflict'
                ? t('openings.trainer.receiptMismatch',{defaultValue:'This operation ID has a different saved command. Nothing was sent or counted; do not retry this conflicting command.'})
              : t('openings.trainer.reviewSaveFailed',{defaultValue:'This change was not confirmed. Your review progress has not been counted here.'})}</p>
            {command.current && saveError !== 'stale_review' && saveError !== 'account_changed' && saveError !== 'not_found' && saveError !== 'operation_conflict' && (
              <button onClick={() => command.current && void persistReview(command.current)} className="btn-secondary text-sm">{t('openings.trainer.retrySave',{defaultValue:'Retry saving'})}</button>
            )}
            <button onClick={() => guard.leave(onExit)} className="btn-secondary text-sm">{t('openings.trainer.reloadQueue',{defaultValue:'Return to review queue'})}</button>
          </div>
        )}
        {guard.notice}
        <MovesSoFar moves={item.moves} />

        <div className="flex gap-2">
          <button onClick={() => guard.leave(onExit)} className="btn-ghost flex-1 text-sm">{t('openings.trainer.back')}</button>
          <button onClick={() => void remove()} disabled={busy || settled || !!saveError || !!answer} className="btn-ghost flex-1 text-sm" title={t('openings.trainer.removeHint')}>
            <Trash2 className="h-4 w-4" /> {t('openings.trainer.remove')}
          </button>
        </div>
      </aside>
    </div>
  );
}

// ---- Shared bits ---------------------------------------------------------

function LineHeader({ name, eco, color, children }: { name: string; eco: string | null; color: Side; children?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="card p-4">
      <div className="flex items-center gap-2">
        {eco && (
          <span className="rounded bg-chesscom-100 px-1.5 py-0.5 font-mono text-[11px] text-chesscom-600 dark:bg-chesscom-900/60 dark:text-chesscom-300">
            {eco}
          </span>
        )}
        <div className="truncate text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{name}</div>
      </div>
      <div className="mt-1 text-xs text-chesscom-500">
        {color === 'white' ? t('openings.trainer.youPlayWhite') : t('openings.trainer.youPlayBlack')}
      </div>
      {children}
    </div>
  );
}

function MovesSoFar({ moves }: { moves: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="card p-4">
      <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('openings.trainer.movesSoFar')}</div>
      <div className="mt-1 font-mono text-sm leading-relaxed text-chesscom-700 dark:text-chesscom-200">
        {formatMoves(moves) || '—'}
      </div>
    </div>
  );
}
