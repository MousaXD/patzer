// Train → Puzzles: tactic puzzles from the Lichess puzzle database (CC0) that
// ship with Patzer, picked close to your puzzle rating. Like on chess.com: the
// first try counts — a wrong move or a hint and the puzzle is lost for the
// rating, but you can still find the rest of the solution.
//
// With ?daily=1 (the Home card) it shows the puzzle of the day instead: the
// same puzzle all day, and a streak of the days in a row you did it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker, type BlockerFunction } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, Eye, Flame, Lightbulb, RotateCcw, Trophy, TrendingDown, TrendingUp, X, Zap } from 'lucide-react';
import ChessBoard from './ChessBoard';
import { api } from '../api';
import { useAuth } from '../state/auth';
import { soundForMove, inferMoveFlagsFromSan } from '../lib/sounds';
import { isRightMove, playerOf, positionAt, sanAt, type TacticsPuzzle } from '../lib/tactics';
import { localDay } from '../lib/openingTrainer';
import { browserStudyTimezone } from '../lib/tactics';
import { operationId } from '../lib/operationId';
import { invalidateLearningProjections } from '../lib/learningQueries';
import { Chess } from 'chess.js';

interface Stats {
  rating: number;
  provisional: boolean;
  best: number;
  played: number;
  solved: number;
  recent: { solved: boolean; rating: number }[];
  total: number;
}
type RecallOffer={day:string;digest:string;offer:string;cutoff_utc:string};
interface Attempt { recall_day?:string;recall_counted?:boolean;due_on?:string; rated: boolean; rating_before: number; rating_after: number; streak?: number; operation_id:string; verification:'canonical_line'|'terminal_mate'|'self_reported'; day?:string;daily_counted?:boolean }
interface Daily { day: string; timezone?:string; puzzle: TacticsPuzzle | null; done: { solved: boolean } | null; streak: number }

const THEMES = ['mate', 'fork', 'pin', 'discovered', 'sacrifice', 'hanging', 'defence', 'endgame'] as const;
const STATS_KEY = ['tactics-stats'];
/** The Home card's query — refreshed once the puzzle of the day is done. */
const DAILY_KEY = ['tactics-daily'];

// 'play': your move; 'wrong': a wrong try, the board went back; 'solved': the
// line is done; 'shown': "show me" played the rest for you.
type Status = 'play' | 'wrong' | 'solved' | 'shown';
type AttemptSaveState = 'idle' | 'pending' | 'saved' | 'error' | 'stale';
interface AttemptBody { id: string; solved: boolean; daily?: string;owner_id:number;operation_id:string;played_line?:string[];recall?:RecallOffer }

export default function TacticsPuzzles({ daily = false, onLeaveDaily }: { daily?: boolean; onLeaveDaily?: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [recallMode,setRecallMode]=useState(false);
  const [theme, setTheme] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [attemptBusy, setAttemptBusy] = useState(false);
  // Only exclude a puzzle if the user explicitly leaves a failed save. These
  // IDs live in memory, are scoped to the current account, and never alter
  // ratings, daily streaks, or the authoritative first attempt.
  const [skipState, setSkipState] = useState<{ userId: number | null; ids: string[] }>({ userId: null, ids: [] });
  const skipped = skipState.userId === user?.id ? skipState.ids : [];
  const skipParam = skipped.join(',');
  function skipUnsaved(id: string) {
    setSkipState((prev) => {
      const ids = prev.userId === user?.id ? prev.ids : [];
      return { userId: user?.id ?? null, ids: [...new Set([...ids, id])].slice(-100) };
    });
  }
  // A new visit (even on the same local day) must not reuse the previous
  // visit's pinned offer or cache key. Account incarnation is part of it.
  const visitScope=JSON.stringify([user?.id,user?.created_at,daily]);
  const [visit,setVisit]=useState({scope:visitScope,number:0});
  const visitNumber=visit.scope===visitScope?visit.number:visit.number+1;
  if(visit.scope!==visitScope)setVisit({scope:visitScope,number:visitNumber});
  useEffect(() => { setAttemptBusy(false); }, [visitNumber, theme, run]);
  // Do not roll over a displayed assignment mid-attempt, but recompute the
  // browser's day hint when the account changes or daily mode is re-entered.
  // The server's returned day remains authoritative for any attempt receipt.
  const todayKey = useMemo(() => localDay(), [visitNumber, run]);
  const { data: stats } = useQuery({
    queryKey: [...STATS_KEY, user?.id],
    enabled: user?.id != null,
    queryFn: () => api.get<Stats>('/api/tactics/stats'),
  });
  const { data: today, isLoading: dailyLoading, isError: dailyError, refetch: retryDaily } = useQuery({
    queryKey: ['tactics-daily-play', user?.id, todayKey, run,visitNumber,user?.created_at],
    queryFn: () => api.get<Daily>(`/api/tactics/daily?today=${todayKey}&timezone=${encodeURIComponent(browserStudyTimezone())}`),
    enabled: daily && user?.id != null,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const { data: next, isLoading, isError, refetch: retryNext } = useQuery({
    queryKey: ['tactics-next', user?.id, theme, run, skipParam,recallMode,visitNumber,user?.created_at],
    queryFn: () => {
      const search = new URLSearchParams();
      if(recallMode)search.set('recall','1');
      if (theme) search.set('theme', theme);
      if (skipParam) search.set('skip', skipParam);
      return api.get<{ puzzle: TacticsPuzzle | null;recall?:RecallOffer|null;recall_enabled?:boolean }>(`/api/tactics/next${search.size ? `?${search}` : ''}`);
    },
    enabled: !daily && user?.id != null,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  // A refetch/invalidation can deliver a different day or recall offer for
  // the *same puzzle id*. Keep the first server assignment for this visible
  // run, including while a save is in flight; only an explicit reload, mode/
  // filter switch, account switch or new daily entry replaces the assignment.
  // This preserves the first operation's offer rather than silently charging
  // a newer study day after midnight. The server still validates every offer.
  const dailySlot = useRef<{ key: string; value: Daily | undefined } | null>(null);
  const dailyIdentity = JSON.stringify([visitScope,visitNumber,todayKey,run]);
  if (dailySlot.current?.key !== dailyIdentity) dailySlot.current = { key: dailyIdentity, value: today };
  else if (!dailySlot.current.value?.puzzle && today !== undefined) dailySlot.current.value = today;
  const assignedToday = dailySlot.current.value;

  const nextSlot = useRef<{ key: string; value: typeof next } | null>(null);
  const nextIdentity = JSON.stringify([visitScope,visitNumber,theme,run,skipParam,recallMode]);
  if (nextSlot.current?.key !== nextIdentity) nextSlot.current = { key: nextIdentity, value: next };
  else if (!nextSlot.current.value?.puzzle && next !== undefined) nextSlot.current.value = next;
  const assignedNext = nextSlot.current.value;

  const data = daily ? assignedToday : assignedNext;
  const loading = user?.id == null || (daily ? dailyLoading : isLoading);

  if (daily && dailyError && !assignedToday) return (
    <div role="alert" className="card flex flex-col items-center gap-3 p-8 text-center">
      <p className="text-sm text-chesscom-600 dark:text-chesscom-200">{t('train.puzzles.loadError')}</p>
      <button type="button" onClick={() => void retryDaily()} className="btn-primary text-sm">{t('common.retry', { defaultValue: 'Retry' })}</button>
    </div>
  );

  if (daily && assignedToday) {
    const dailyStatus=today?.day===assignedToday.day&&today?.puzzle?.id===assignedToday.puzzle?.id?today:assignedToday;
    return (
      <div className="space-y-3">
        <div className="card flex flex-wrap items-center justify-between gap-2 p-3">
          <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">{t('train.puzzles.daily.title')}</div>
          <div className="flex items-center gap-3 text-xs text-chesscom-500">
            {dailyStatus.streak > 0 && <span className="flex items-center gap-1"><Flame className="h-3.5 w-3.5 text-gold-600" />{t('home.dailyStreak', { count: dailyStatus.streak })}</span>}
            <button onClick={onLeaveDaily} className="underline-offset-2 hover:underline">{t('train.puzzles.daily.more')}</button>
          </div>
        </div>
        {assignedToday.timezone&&<p className="px-1 text-xs text-chesscom-500">{t('train.puzzles.studyCalendar',{defaultValue:'Study day {{day}} · {{zone}} (fixed account timezone)',day:assignedToday.day,zone:assignedToday.timezone})}</p>}
        {dailyStatus.done && <div className="px-1 text-xs text-chesscom-500">{t('train.puzzles.daily.already')}</div>}
        {!assignedToday.puzzle && (
          <div className="card flex flex-col items-center gap-2 p-10 text-center">
            <Trophy className="h-8 w-8 text-gold-500" />
            <div className="text-base font-semibold">{t('train.puzzles.allDone')}</div>
          </div>
        )}
        {assignedToday.puzzle && (
          <Puzzle key={`${visitNumber}:${assignedToday.day}:${assignedToday.puzzle.id}-${run}`} puzzle={assignedToday.puzzle} stats={stats ?? null} daily={assignedToday.day}
            onNext={() => onLeaveDaily?.()} onLeaveUnsaved={() => { skipUnsaved(assignedToday.puzzle!.id); onLeaveDaily?.(); }}
            onReload={() => setRun(r=>r+1)}
            onBusyChange={setAttemptBusy} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><button type="button" aria-pressed={!recallMode} disabled={attemptBusy} className="btn-secondary" onClick={()=>{setRecallMode(false);setRun(r=>r+1);}}>{t('train.puzzles.newRated',{defaultValue:'New rated puzzles'})}</button><button type="button" aria-pressed={recallMode} disabled={attemptBusy} className="btn-secondary" onClick={()=>{setRecallMode(true);setRun(r=>r+1);}}>{t('train.puzzles.recall',{defaultValue:'Unrated recall'})}</button></div>
      <div className="flex flex-wrap items-center gap-1.5">
        <ThemeChip active={theme === null} disabled={attemptBusy} onClick={() => { setTheme(null); setRun((r) => r + 1); }} label={t('train.puzzles.themes.all')} />
        {THEMES.map((th) => (
          <ThemeChip key={th} active={theme === th} disabled={attemptBusy} onClick={() => { setTheme(th); setRun((r) => r + 1); }} label={t(`train.puzzles.themes.${th}`)} />
        ))}
      </div>

      {loading && <div role="status" className="card p-10 text-center text-sm text-chesscom-500">{t('common.loading')}</div>}
      {!daily && isError && !assignedNext && (
        <div role="alert" className="card flex flex-col items-center gap-3 p-8 text-center">
          <p className="text-sm text-chesscom-600 dark:text-chesscom-200">{t('train.puzzles.loadError')}</p>
          <button type="button" onClick={() => void retryNext()} className="btn-primary text-sm">{t('common.retry', { defaultValue: 'Retry' })}</button>
        </div>
      )}
      {data && !data.puzzle && (
        <div className="card flex flex-col items-center gap-2 p-10 text-center">
          {skipped.length > 0
            ? <RotateCcw className="h-8 w-8 text-chesscom-500" aria-hidden="true" />
            : <Trophy className="h-8 w-8 text-gold-500" aria-hidden="true" />}
          <div className="text-base font-semibold">{skipped.length > 0
            ? t('train.mine.sessionSkippedTitle', { defaultValue: 'No more unskipped puzzles in this session' })
            : recallMode?assignedNext?.recall_enabled?t('train.puzzles.recallEmpty',{defaultValue:'No recall puzzles due in this selection.'}):t('train.puzzles.recallDisabled',{defaultValue:'Enable spaced recall in Settings to review earlier misses.'}):t('train.puzzles.allDone')}</div>
          {skipped.length > 0 && (
            <>
              <p className="max-w-md text-center text-sm text-chesscom-600 dark:text-chesscom-300">
                {t('train.mine.sessionSkippedDesc', { count: skipped.length,
                  defaultValue: 'You chose to continue without recording {{count}} attempts. They are still available when you retry or return later.' })}
              </p>
              <button type="button" className="btn-primary mt-1 min-h-10 text-sm"
                onClick={() => { setSkipState({ userId: user?.id ?? null, ids: [] }); setRun((r) => r + 1); }}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t('train.mine.retrySkipped', { defaultValue: 'Retry skipped puzzles' })}
              </button>
            </>
          )}
          {theme && <button onClick={() => setTheme(null)} className="btn-secondary mt-2 text-sm">{t('train.puzzles.themes.all')}</button>}
        </div>
      )}
      {data?.puzzle && (
        <Puzzle key={`${visitNumber}:${data.puzzle.id}-${run}`} puzzle={data.puzzle} stats={stats ?? null} recall={recallMode?assignedNext?.recall??undefined:undefined}
          onNext={() => setRun((r) => r + 1)}
          onReload={() => setRun(r=>r+1)}
          onLeaveUnsaved={() => { skipUnsaved(data.puzzle!.id); setRun((r) => r + 1); }}
          onBusyChange={setAttemptBusy} />
      )}
    </div>
  );
}

function ThemeChip({ active, onClick, label, disabled = false }: { active: boolean; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full border px-3 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        active
          ? 'border-board-dark bg-board-dark/10 font-semibold text-chesscom-900 dark:text-chesscom-100'
          : 'border-chesscom-200 text-chesscom-600 hover:bg-chesscom-100 dark:border-chesscom-700 dark:text-chesscom-300 dark:hover:bg-chesscom-700/40'
      }`}
    >
      {label}
    </button>
  );
}

function Puzzle({ puzzle, stats, daily, recall,onNext,onReload, onLeaveUnsaved, onBusyChange }: {
  puzzle: TacticsPuzzle; stats: Stats | null; daily?: string;recall?:RecallOffer;
  onNext: () => void; onReload:()=>void; onLeaveUnsaved: () => void; onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const player = playerOf(puzzle);
  // How many moves of the line are on the board. 0: the opponent's first
  // move is still to come.
  const [n, setN] = useState(0);
  const [status, setStatus] = useState<Status>('play');
  // The first try: lost with the first wrong move or hint (sent once).
  const [clean, setClean] = useState(true);
  const [hint, setHint] = useState<'none' | 'piece' | 'move'>('none');
  const [result, setResult] = useState<Attempt | null>(null);
  const [alternate,setAlternate]=useState<{fen:string;lastMove:[string,string];turn:'white'|'black'}|null>(null);
  const [boardKey, setBoardKey] = useState(0);
  const [saveState, setSaveState] = useState<AttemptSaveState>('idle');
  const attemptRef = useRef<AttemptBody | null>(null);
  const leavingExplicitlyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; onBusyChange(false); };
  }, [onBusyChange]);

  const unsaved = saveState === 'pending' || saveState === 'error';
  const shouldBlock = useCallback<BlockerFunction>(({ currentLocation, nextLocation }) => {
    if (!unsaved || leavingExplicitlyRef.current || user?.id == null) return false;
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

  const canonicalPos = useMemo(() => positionAt(puzzle, n), [puzzle, n]);
  const pos=alternate??canonicalPos;
  const done = n >= puzzle.moves.length||alternate!==null;
  const yourTurn = saveState !== 'stale' && !done && n % 2 === 1 && (status === 'play' || status === 'wrong');

  function persist(body: AttemptBody) {
    if(!mountedRef.current||useAuth.getState().user?.id!==body.owner_id)return;
    setSaveState('pending');
    onBusyChange(true);
    void api.post<Attempt>('/api/tactics/attempt', body)
      .then((r) => {
        if (!mountedRef.current||useAuth.getState().user?.id!==body.owner_id) return;
        if(r?.operation_id!==body.operation_id||typeof r.rated!=='boolean'||!Number.isFinite(r.rating_before)||!Number.isFinite(r.rating_after)||!['canonical_line','terminal_mate','self_reported'].includes(r.verification)||(body.daily!==undefined&&(r.day!==body.daily||typeof r.daily_counted!=='boolean'))||(body.recall!==undefined&&(r.recall_day!==body.recall.day||typeof r.recall_counted!=='boolean'||r.rated)))throw Error('missing_acknowledgement');
        setResult(r);
        setSaveState('saved');
        onBusyChange(false);
        void qc.invalidateQueries({ queryKey: [...STATS_KEY,body.owner_id] });
        if (daily) void qc.invalidateQueries({ queryKey: [...DAILY_KEY,body.owner_id] });
        void invalidateLearningProjections(qc,body.owner_id);
      })
      .catch((error:unknown) => {
        if (!mountedRef.current||useAuth.getState().user?.id!==body.owner_id)return;
        if(error instanceof Error&&['recall_stale','daily_assignment_stale','daily_assignment_changed'].includes(error.message)){
          setSaveState('stale');onBusyChange(false);
        }else setSaveState('error');
      });
  }
  function send(solved: boolean,played_line?:string[]) {
    // The first try is the only rated one. Retry must resend that *same*
    // result, even if the player found the full line after a failed request.
    if (attemptRef.current||!user||useAuth.getState().user?.id!==user.id) return;
    const body: AttemptBody = { id: puzzle.id, solved, owner_id:user.id,operation_id:operationId(),...(played_line?{played_line}:{}), ...(daily ? { daily } : {}),...(recall?{recall}:{}) };
    attemptRef.current = body;
    persist(body);
  }
  function retrySave() {
    if (saveState === 'error' && attemptRef.current) persist(attemptRef.current);
  }
  function continueUnsaved() {
    leavingExplicitlyRef.current = true;
    onBusyChange(false);
    onLeaveUnsaved();
  }
  function lose() {
    if (!clean) return;
    setClean(false);
    send(false);
  }

  // The opponent's moves (the first one, and each reply) after a short pause.
  useEffect(() => {
    if (done || n % 2 === 1 || status === 'solved') return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setN(n + 1);
    }, n === 0 ? 700 : 450);
    return () => window.clearTimeout(id);
  }, [n, done, status, puzzle]);

  // "Show me": play the rest of the line, one move at a time.
  useEffect(() => {
    if (status !== 'shown' || done || n % 2 === 0) return;
    const id = window.setTimeout(() => {
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setN(n + 1);
    }, 700);
    return () => window.clearTimeout(id);
  }, [status, n, done, puzzle]);

  function onMove(uci: string) {
    if (!yourTurn) { setBoardKey((k) => k + 1); return; }
    if (isRightMove(puzzle, n, uci)) {
      const board=new Chess(pos.fen);
      const want=puzzle.moves[n]!;
      const played=board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci.slice(4)|| (want.length===5&&uci===want.slice(0,4)&&want.endsWith('q')?'q':undefined)});
      if(played.lan!==want){
        setAlternate({fen:board.fen(),lastMove:[played.from,played.to],turn:board.turn()==='w'?'white':'black'});
        soundForMove(inferMoveFlagsFromSan(played.san));setHint('none');setStatus('solved');
        if(clean)send(true,[...puzzle.moves.slice(0,n),played.lan]);
        return;
      }
      soundForMove(inferMoveFlagsFromSan(sanAt(puzzle, n)));
      setHint('none');
      setStatus('play');
      if (n + 1 >= puzzle.moves.length) {
        setN(puzzle.moves.length);
        setStatus('solved');
        if (clean) send(true,[...puzzle.moves]);
      } else {
        setN(n + 1);
      }
      return;
    }
    setBoardKey((k) => k + 1);
    setStatus('wrong');
    lose();
  }

  function showHint() {
    lose();
    setHint(hint === 'none' ? 'piece' : 'move');
  }

  function showSolution() {
    lose();
    setHint('none');
    setStatus('shown');
  }

  const arrows = useMemo(() => {
    if (!yourTurn || hint === 'none') return [];
    const uci = puzzle.moves[n]!;
    return hint === 'piece'
      ? [{ orig: uci.slice(0, 2), brush: 'paleBlue' }]
      : [{ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: 'paleBlue' }];
  }, [yourTurn, hint, puzzle, n]);

  const finished = status === 'solved' || (status === 'shown' && done);
  const delta = result?.rated ? result.rating_after - result.rating_before : null;

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <div className={`mx-auto w-full lg:max-w-[640px] lg:flex-1 board-theme-${user?.profile.board_theme ?? 'green'}`}>
        <ChessBoard
          fen={pos.fen}
          orientation={player}
          turnColor={pos.turn}
          movable={yourTurn}
          onMove={onMove}
          lastMove={pos.lastMove as never}
          arrows={arrows as never}
          resetKey={boardKey}
        />
      </div>

      <aside className="space-y-3 lg:w-[340px]">
        <div className="card p-4">
          <div className="flex items-center justify-between">
            <div className="text-[11px] uppercase tracking-wider text-chesscom-500">{t('train.puzzles.yourRating')}</div>
            {stats && <div className="text-[11px] text-chesscom-400">{t('train.puzzles.solvedOf', { solved: stats.solved, played: stats.played })}</div>}
          </div>
          <div className="mt-1 flex items-end gap-2">
            <span className="font-mono text-3xl font-bold tabular-nums text-chesscom-900 dark:text-chesscom-100">
              {result?.rated ? result.rating_after : stats?.rating ?? '—'}{stats?.provisional && '?'}
            </span>
            {delta !== null && (
              <span className={`mb-1 flex items-center gap-0.5 font-mono text-sm font-semibold ${delta >= 0 ? 'text-board-dark' : 'text-move-mistake'}`}>
                {delta >= 0 ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                {delta >= 0 ? `+${delta}` : delta}
              </span>
            )}
          </div>
          {stats?.provisional && <div className="mt-1 text-[11px] text-chesscom-400">{t('train.puzzles.provisional')}</div>}
        </div>

        <div className={`card p-4 ${status === 'wrong' ? 'border-move-mistake bg-move-mistake/5' : finished && status === 'solved' ? 'border-board-dark bg-board-dark/5' : ''}`}>
          {!finished && status !== 'wrong' && (
            <div className="text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
              {n === 0 ? t('train.puzzles.watch') : player === 'white' ? t('train.puzzles.findWhite') : t('train.puzzles.findBlack')}
            </div>
          )}
          {status === 'wrong' && (
            <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <X className="mt-0.5 h-4 w-4 shrink-0 text-move-mistake" /> <span>{t('train.puzzles.wrong')}</span>
            </div>
          )}
          {finished && status === 'solved' && (
            <div className="flex items-start gap-2 text-sm font-semibold">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-board-dark" /> {clean || saveState !== 'saved' ? t('train.puzzles.solved') : t('train.puzzles.solvedLate')}
            </div>
          )}
          {alternate&&<p role="status" className="mt-1 text-xs text-chesscom-500">{t('train.puzzles.alternateMate',{defaultValue:'You found another checkmate. Your actual ending position is shown.'})}</p>}
          {recall&&result&&<p role="status" className="mt-1 text-xs text-chesscom-500">{result.recall_counted?t('train.puzzles.recallDue',{defaultValue:'Unrated recall saved. Next review: {{day}}.',day:result.due_on}):t('train.puzzles.recallAlready',{defaultValue:'This recall was already recorded.'})}</p>}
          {daily&&result&&result.daily_counted===false&&<p role="status" className="mt-1 text-xs text-chesscom-500">{t('train.puzzles.dailyAlreadyCounted',{defaultValue:'This study day already has a recorded result.'})}</p>}
          {status === 'shown' && (
            <div className="flex items-start gap-2 text-sm text-chesscom-700 dark:text-chesscom-200">
              <Eye className="mt-0.5 h-4 w-4 shrink-0 text-gold-600" /> {done ? t('train.puzzles.shownDone') : t('train.puzzles.showing')}
            </div>
          )}
          {!clean && saveState === 'saved' && !finished && status !== 'shown' && <div className="mt-1 text-xs text-chesscom-500">{t('train.puzzles.notRated')}</div>}
          {daily && finished && result?.streak !== undefined && result.streak > 0 && (
            <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-gold-700 dark:text-gold-400">
              <Flame className="h-3.5 w-3.5" /> {t('home.dailyStreak', { count: result.streak })}
            </div>
          )}

          {saveState === 'pending' && (
            <div role="status" className="mt-3 flex items-center gap-2 text-xs text-chesscom-500">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-chesscom-300 border-t-board-dark motion-reduce:animate-none" aria-hidden="true" />
              {t('train.puzzles.savingAttempt', { defaultValue: 'Saving your puzzle result…' })}
            </div>
          )}
          {saveState === 'error' && (
            <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-move-mistake/40 bg-move-mistake/5 p-3 text-xs">
              <span className="text-chesscom-700 dark:text-chesscom-200">
                {t('train.puzzles.saveFailed', { defaultValue: 'Your first puzzle attempt was not confirmed. Retry to record your rating and daily progress.' })}
              </span>
              <button type="button" onClick={retrySave} className="btn-secondary min-h-10 text-xs">
                {t('train.puzzles.retrySave', { defaultValue: 'Retry saving' })}
              </button>
            </div>
          )}
          {saveState === 'stale' && (
            <div role="alert" className="mt-3 space-y-2 rounded-md border border-gold-500/40 p-3 text-xs">
              <p>{t('train.puzzles.assignmentChanged',{defaultValue:'The study assignment changed. This attempt was not recorded. Load the current assignment before trying again.'})}</p>
              <button type="button" onClick={onReload} className="btn-primary min-h-11 text-sm">{t('train.puzzles.loadCurrentAssignment',{defaultValue:'Load current assignment'})}</button>
            </div>
          )}

          {!finished && status !== 'shown' && n > 0 && saveState !== 'stale' && (
            <div className="mt-3 flex gap-2">
              <button onClick={showHint} disabled={hint === 'move'} className="btn-secondary flex-1 text-sm">
                <Lightbulb className="h-4 w-4" /> {hint === 'none' ? t('train.puzzles.hint') : t('train.puzzles.hintMove')}
              </button>
              <button onClick={showSolution} className="btn-secondary flex-1 text-sm">
                <Eye className="h-4 w-4" /> {t('train.puzzles.solution')}
              </button>
            </div>
          )}
          {(finished || status === 'shown') && saveState !== 'stale' && (
            <div className="mt-3 flex gap-2">
              {status === 'shown' && done && (
                <button onClick={() => { setN(1); setStatus('play'); setBoardKey((k) => k + 1); }} className="btn-secondary flex-1 text-sm">
                  <RotateCcw className="h-4 w-4" /> {t('train.puzzles.tryIt')}
                </button>
              )}
              <button onClick={onNext} disabled={!done || unsaved} className="btn-primary flex-1 text-sm">
                {daily ? t('train.puzzles.daily.more') : t('train.puzzles.next')} <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
          {finished && saveState === 'error' && (
            <button type="button" onClick={continueUnsaved} className="mt-2 min-h-10 w-full text-xs text-chesscom-600 underline underline-offset-2 dark:text-chesscom-300">
              {t('train.puzzles.continueUnsaved', { defaultValue: 'Continue without saving (result may not count)' })}
            </button>
          )}
        </div>

        <div className="card flex items-center justify-between p-3 text-xs text-chesscom-500">
          <span className="flex items-center gap-1.5"><Zap className="h-3.5 w-3.5 text-gold-600" /> {t('train.puzzles.puzzleRating', { rating: puzzle.rating })}</span>
          {finished && (
            <a href={`https://lichess.org/training/${puzzle.id}`} target="_blank" rel="noreferrer noopener" className="underline-offset-2 hover:underline">
              {t('train.puzzles.onLichess')}
            </a>
          )}
        </div>
        {!finished && status !== 'shown' && <div className="px-1 text-[11px] leading-relaxed text-chesscom-400">{t('train.puzzles.rules')}</div>}
      </aside>
      {blocker.state === 'blocked' && (
        <div role="presentation" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4" onClick={() => blocker.reset()}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="tactics-unsaved-title" aria-describedby="tactics-unsaved-description"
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
            <h2 id="tactics-unsaved-title" className="text-base font-semibold text-chesscom-900 dark:text-chesscom-100">
              {t('train.puzzles.unsavedTitle', { defaultValue: 'Your puzzle attempt is not saved yet' })}
            </h2>
            <p id="tactics-unsaved-description" className="text-sm text-chesscom-600 dark:text-chesscom-300">
              {t('train.puzzles.unsavedDesc', { defaultValue: 'You can wait, retry saving, or leave before the result is confirmed.' })}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" autoFocus onClick={() => blocker.reset()} className="btn-primary min-h-11 flex-1 text-sm">
                {t('train.puzzles.stay', { defaultValue: 'Stay here' })}
              </button>
              {saveState === 'error' && <button type="button" onClick={retrySave} className="btn-secondary min-h-11 flex-1 text-sm">
                {t('train.puzzles.retrySave', { defaultValue: 'Retry saving' })}
              </button>}
              <button type="button" onClick={() => blocker.proceed()} className="btn-secondary min-h-11 flex-1 text-sm">
                {t('train.puzzles.leaveUnsaved', { defaultValue: 'Leave without confirmation' })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
