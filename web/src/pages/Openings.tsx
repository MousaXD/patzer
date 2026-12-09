// Openings — explore bounded pages of immediate repertoire continuations.
// Selecting a node renders its FEN on the mini-board
// and shows the W/D/L breakdown for that line.
//
// The second tab is the opening trainer (components/OpeningTrainer.tsx): drill
// a built-in line or any line of this tree, with a daily review of your misses.

import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { BookMarked, ChevronRight, ChevronDown, Compass, GraduationCap, Target } from 'lucide-react';
import ChessBoard from '../components/ChessBoard';
import BetaBadge from '../components/BetaBadge';
import OpeningTrainer, { trainerQueryKey, fetchTrainer } from '../components/OpeningTrainer';
import { api } from '../api';
import { useAuth } from '../state/auth';
import {usePracticeStudyDay} from '../lib/usePracticeStudyDay';
import { Tabs } from '../components/ui';

interface TreeNode {
  san: string;
  ply: number;
  fen: string;
  eco: string | null;
  opening_name: string | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  results_known?: number;
  other_results?: number;
  analyzed_games?: number;
  accuracy_games?: number;
  unknown_side?: number;
  hidden_branches?: number;
  branch_count?:number;
  avg_accuracy: number | null;
  children: TreeNode[];
}

interface BranchPage {moves:string[];page:number;page_size:number;total_branches:number;snapshot:string}
interface TreeResponse { total_games: number; root: TreeNode; branch?:BranchPage }

const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export default function Openings() {
  const {user,sessionEpoch}=useAuth();
  return <OpeningsSession key={JSON.stringify([user?.id,user?.created_at,sessionEpoch])} />;
}
function OpeningsSession() {
  const {user,sessionEpoch}=useAuth();
  const today=usePracticeStudyDay();
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'trainer' ? 'trainer' : 'tree';
  // ?line=<id> — straight into one of the built-in lines (the Learn section links here).
  const startLine = searchParams.get('line');
  const eco=searchParams.get('eco');
  const color=searchParams.get('color')??searchParams.get('player_color');
  const scope=new URLSearchParams();
  for(const key of ['eco','color','player_color','source','time_class','opponent','opponent_user_id','from_utc','until_utc'])
    for(const value of searchParams.getAll(key))scope.append(key,value);
  const scopeKey=scope.toString();
  // URL state restores the current branch/page through Back/Forward and
  // trainer tabs. No previously loaded branches are merged into a new page.
  const treeMoves=searchParams.get('tree_moves')??'';
  const treePage=searchParams.get('tree_page')??'0';
  const treeSnapshot=searchParams.get('tree_snapshot');
  const focusOnLoad=useRef(false);
  const errorFocus=useRef<HTMLParagraphElement>(null);
  const treeParams=new URLSearchParams(scopeKey);
  treeParams.set('view','branch');treeParams.set('owner_id',String(user?.id??''));
  if(treeMoves)treeParams.set('moves',treeMoves);
  if(treePage!=='0')treeParams.set('page',treePage);
  if(treeSnapshot!==null)treeParams.set('snapshot',treeSnapshot);
  const treeKey=treeParams.toString();
  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['openings-tree',user?.id,user?.created_at,sessionEpoch,treeKey],
    enabled:user?.id!=null&&tab==='tree',
    staleTime:0,gcTime:0,retry:false,
    queryFn: ({signal}) => api.get<TreeResponse>('/api/openings/tree?'+treeKey,{signal}),
  });
  useEffect(()=>{if(isError&&focusOnLoad.current&&errorFocus.current){errorFocus.current.focus();focusOnLoad.current=false;}},[isError,treeKey]);
  function navigateTree(moves:string[],page=0,snapshot?:string,replace=false){
    const params=new URLSearchParams(scopeKey);
    if(moves.length)params.set('tree_moves',moves.join(' '));
    if(page)params.set('tree_page',String(page));
    if(snapshot)params.set('tree_snapshot',snapshot);
    focusOnLoad.current=true;
    setSearchParams(params,{replace});
  }
  const { data: trainer } = useQuery({ queryKey: trainerQueryKey(user?.id,today,user?.created_at,sessionEpoch), queryFn: () => fetchTrainer(user?.id,today,user?.created_at) });
  // Moves up to the tree node picked with "Practice this line".
  const [selection,setSelection]=useState<{scope:string;moves:string[]}|null>(null);
  const practice=selection?.scope===scopeKey?selection.moves:null;
  const setPractice=(moves:string[]|null)=>setSelection(moves===null?null:{scope:scopeKey,moves});

  function setTab(next: 'tree' | 'trainer') {
    if(next!==tab){
      const params=new URLSearchParams(searchParams);
      params.delete('line');params.delete('tab');
      if(next==='trainer')params.set('tab','trainer');
      setSearchParams(params);
    }
  }

  const staleBranch=error?.message==='opening_branch_changed';
  const missingBranch=error?.message==='opening_branch_missing';
  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl space-y-5">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="page-h1 flex items-center gap-2">
            <BookMarked className="h-6 w-6 text-gold-600" />
            {t('openings.title', { defaultValue: 'Openings' })}
          </h1>
          <p className="page-sub">{t('openings.subtitle', { defaultValue: 'Your repertoire as a tree.' })}</p>
        </div>
        {tab === 'tree' && !isFetching && !isError && !!data?.total_games && (
          <div className="text-xs text-chesscom-500">
            {t('openings.totalGames', { defaultValue: '{{n}} games in repertoire', n: data.total_games })}
          </div>
        )}
      </header>

      {scopeKey&&<div className="card p-3 flex flex-wrap items-center justify-between gap-2"><p role="status">{[...scope.keys()].every(k=>['eco','color','player_color'].includes(k))?t('openings.objectiveScope',{defaultValue:'Historical repertoire filtered by saved opening code {{eco}} and player side {{color}}. This is not the weekly goal count.',eco:eco??'—',color:color??'—'}):t('openings.cohortScope',{defaultValue:'Historical repertoire and its suggested lines use the selected game cohort. Built-in drills and due reviews remain personal.'})}</p><button type="button" className="btn-secondary text-sm" onClick={()=>{setSearchParams(tab==='trainer'?{tab:'trainer'}:{});setPractice(null);}}>{t('openings.clearScope',{defaultValue:'Show all repertoire'})}</button></div>}
      <Tabs pill unmountInactive label={t('openings.title')} value={tab}
        onValueChange={next=>setTab(next==='trainer'?'trainer':'tree')} items={[
          {value:'tree',label:<><Compass aria-hidden="true" className="h-4 w-4" /> {t('openings.tabs.tree')}</>,
            content:isLoading||isFetching?<div role="status" aria-label={t('common.loading')}><Skeleton /></div>:
            isError||!data?<div className="card flex flex-col items-center gap-3 p-8">
              <p ref={errorFocus} tabIndex={-1} role="alert">{staleBranch?t('openings.branchChanged'):missingBranch?t('openings.branchMissing'):t('openings.loadError',{defaultValue:'Your opening repertoire could not be loaded.'})}</p>
              {staleBranch?<button type="button" className="btn-primary text-sm" onClick={()=>navigateTree(treeMoves?treeMoves.split(' '):[],0,undefined,true)}>{t('openings.branchRefresh')}</button>:
                !missingBranch&&<button type="button" className="btn-primary text-sm" onClick={()=>void refetch()}>{t('common.retry',{defaultValue:'Retry'})}</button>}
              {(treeMoves||treePage!=='0'||treeSnapshot)&&<button type="button" className="btn-secondary text-sm" onClick={()=>navigateTree([],0,undefined,true)}>{t('openings.branchStart')}</button>}
            </div>:<RepertoireTree key={treeKey} data={data} focusOnLoad={focusOnLoad} onNavigate={navigateTree} onPractice={(moves) => { setPractice(moves); setTab('trainer'); }} onTrainer={() => setTab('trainer')} />},
          {value:'trainer',label:<><GraduationCap aria-hidden="true" className="h-4 w-4" /> {t('openings.tabs.trainer')}
          <BetaBadge />
          {!!trainer?.due && (
            <span className="badge bg-gold-500/15 font-mono tabular-nums text-gold-700 dark:text-gold-300">{trainer.due}</span>
          )}
        </>,content:(
        <OpeningTrainer
          repertoirePrefix={practice}
          repertoireScope={scopeKey}
          onClearRepertoire={() => setPractice(null)}
          startLine={startLine}
          onStartLineUsed={() => {const params=new URLSearchParams(searchParams);params.delete('line');params.set('tab','trainer');setSearchParams(params,{replace:true});}}
        />
      )}]} />
    </div>
  );
}

function RepertoireTree({ data, onPractice, onTrainer,onNavigate,focusOnLoad }: {
  data: TreeResponse | undefined;
  onPractice: (moves: string[]) => void;
  onTrainer: () => void;
  onNavigate:(moves:string[],page?:number,snapshot?:string)=>void;
  focusOnLoad:MutableRefObject<boolean>;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();

  // Build a path key for each node so we can address it without referencing the object directly.
  // Path "" means root. Otherwise it's the joined SANs from root.
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));

  const root = data?.root ?? null;
  const branch=data?.branch;
  const heading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(focusOnLoad.current&&heading.current){heading.current.focus();focusOnLoad.current=false;}},[data,focusOnLoad]);
  const selectedNode = useMemo(() => {
    if (!root) return null;
    return findNodeByPath(root, selectedPath);
  }, [root, selectedPath]);

  function toggle(path: string) {
    if(branch&&path){onNavigate([...branch.moves,...path.split('|')]);return;}
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function onClickNode(_node: TreeNode, path: string) {
    setSelectedPath(path);
  }

  if (!data || data.total_games === 0 || !root) {
    return (
      <div className="card flex flex-col items-center gap-2 p-10 text-center">
        <Compass className="h-8 w-8 text-chesscom-400" />
        <div role="status" className="text-base font-semibold">
          {t('openings.empty', { defaultValue: 'No opening data yet' })}
        </div>
        <div className="max-w-md text-sm text-chesscom-500">
          {t('openings.emptyDesc', { defaultValue: 'Import or analyze a few games and your repertoire will branch out here.' })}
        </div>
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <Link to="/review" className="btn-primary text-sm">
            {t('review.title')}
          </Link>
          <button onClick={onTrainer} className="btn-secondary text-sm">
            <GraduationCap className="h-4 w-4" /> {t('openings.emptyTrainer')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
      {/* Tree pane */}
      <section className="card overflow-hidden">
        <div className="flex items-center gap-2 border-b border-chesscom-200 px-4 py-3 dark:border-chesscom-700">
          <Compass className="h-4 w-4 text-board-dark" />
          <h2 ref={heading} tabIndex={-1} className="text-xs font-semibold uppercase tracking-wider text-chesscom-500">
            {t('openings.tree', { defaultValue: 'Repertoire tree' })}
          </h2>
        </div>
        {branch&&<div className="space-y-2 border-b border-chesscom-200 px-3 py-2 text-xs dark:border-chesscom-700">
          {branch.moves.length>0&&<><p className="break-words font-mono" aria-label={t('openings.branchPath')}>{branch.moves.join(' ')}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary min-h-11" onClick={()=>onNavigate(branch.moves.slice(0,-1))}>{t('openings.branchParent')}</button>
              <button type="button" className="btn-secondary min-h-11" onClick={()=>onNavigate([])}>{t('openings.branchStart')}</button>
            </div></>}
          <p role="status">{t('openings.branchRange',{from:branch.total_branches?branch.page*branch.page_size+1:0,to:Math.min((branch.page+1)*branch.page_size,branch.total_branches),total:branch.total_branches})}</p>
          {branch.total_branches>branch.page_size&&<div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary min-h-11" disabled={branch.page===0} onClick={()=>onNavigate(branch.moves,branch.page-1,branch.snapshot)}>{t('openings.branchPrevious')}</button>
            <button type="button" className="btn-secondary min-h-11" disabled={(branch.page+1)*branch.page_size>=branch.total_branches} onClick={()=>onNavigate(branch.moves,branch.page+1,branch.snapshot)}>{t('openings.branchNext')}</button>
          </div>}
        </div>}
        <div className="max-h-[70vh] overflow-y-auto p-2">
          <TreeRow
            node={root}
            path=""
            depth={0}
            expanded={expanded}
            selectedPath={selectedPath}
            onToggle={toggle}
            onSelect={onClickNode}
            isRoot={root.ply===0}
            branchView={!!branch}
          />
        </div>
      </section>

      {/* Detail pane */}
      <aside className="space-y-3" aria-label={t('openings.selectedLine',{defaultValue:'Selected opening line'})}>
        <p role="status" aria-atomic="true" className="sr-only">{selectedNode?
          t('openings.selectionAnnouncement',{defaultValue:'Selected {{move}}. {{count}} games.',move:selectedNode.ply?moveNumberPrefix(selectedNode.ply)+selectedNode.san:t('openings.startPosition'),count:selectedNode.played}):
          t('openings.selectPrompt',{defaultValue:'Select an opening line.'})}</p>
        <div className={`board-theme-${user?.profile.board_theme ?? 'green'}`}>
          <ChessBoard
            fen={selectedNode?.fen || STARTING_FEN}
            movable={false}
            size={undefined}
          />
        </div>

        <DetailCard
          node={selectedNode}
          onPractice={() => {if(selectedNode)onPractice([...(branch?.moves??[]),...(selectedPath?selectedPath.split('|'):[])]);}}
        />
      </aside>
    </div>
  );
}

function TreeRow({
  node, path, depth, expanded, selectedPath, onToggle, onSelect, isRoot = false,
  parentOpeningName = null,branchView=false,
}: {
  node: TreeNode;
  path: string;
  depth: number;
  expanded: Set<string>;
  selectedPath: string;
  onToggle: (path: string) => void;
  onSelect: (n: TreeNode, path: string) => void;
  isRoot?: boolean;
  parentOpeningName?: string | null;
  branchView?:boolean;
}) {
  const { t } = useTranslation();
  const branchId=useId();
  const isExpanded = expanded.has(path);
  const navigateBranch=branchView&&depth>0&&(node.branch_count??0)>0;
  const hasChildren = node.children.length > 0;
  const isSelected = selectedPath === path;
  // Show opening_name if it changed from parent (avoid repetition down a line).
  const showName = !isRoot && node.opening_name && node.opening_name !== parentOpeningName;

  const total = node.wins + node.draws + node.losses;
  const score = total ? (node.wins + 0.5 * node.draws) / total : null;
  const scoreTone =
    score !== null && score >= 0.55
      ? 'bg-board-dark/15 text-board-dark'
      : score !== null && score <= 0.4
      ? 'bg-mistake/15 text-mistake'
      : 'bg-chesscom-100 text-chesscom-600 dark:bg-chesscom-700/40 dark:text-chesscom-300';

  const hiddenBranches = node.hidden_branches ?? 0;
  const nodeName=isRoot?t('openings.startPosition',{defaultValue:'Start position'}):moveNumberPrefix(node.ply)+node.san;

  return (
    <div>
      <div
        className={`group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
          isSelected
            ? 'bg-gold-500/15 text-chesscom-900 dark:text-chesscom-100'
            : 'text-chesscom-700 hover:bg-chesscom-100/60 dark:text-chesscom-200 dark:hover:bg-chesscom-700/40'
        }`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        {navigateBranch?<button type="button" className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded text-chesscom-400 hover:text-chesscom-700 dark:hover:text-chesscom-200" aria-label={t('openings.branchExplore',{name:nodeName})} onClick={()=>onToggle(path)}><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>:hasChildren ? <button
          type="button"
          onClick={() => onToggle(path)}
          className="flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded text-chesscom-400 hover:text-chesscom-700 dark:hover:text-chesscom-200"
          aria-label={isExpanded?t('openings.collapseBranch',{defaultValue:'Collapse {{name}}',name:nodeName}):t('openings.expandBranch',{defaultValue:'Expand {{name}}',name:nodeName})}
          aria-expanded={isExpanded}
          aria-controls={branchId}
        >
          {isExpanded ? <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />}
        </button> : <span aria-hidden="true" className="w-8 shrink-0" />}
        <button type="button" onClick={()=>onSelect(node,path)} aria-pressed={isSelected}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left">

        {isRoot ? (
          <span className="font-semibold text-chesscom-700 dark:text-chesscom-200">
            {t('openings.startPosition', { defaultValue: 'Start position' })}
          </span>
        ) : (
          <>
            <span className="font-mono text-[13px] tabular-nums text-chesscom-700 dark:text-chesscom-100">
              {moveNumberPrefix(node.ply)}{node.san}
            </span>
            {node.eco && (
              <span className="rounded bg-chesscom-100 px-1 py-px font-mono text-[11px] text-chesscom-600 dark:bg-chesscom-900/60 dark:text-chesscom-300">
                {node.eco}
              </span>
            )}
            {showName && (
              <span className="truncate text-xs text-chesscom-500">{node.opening_name}</span>
            )}
          </>
        )}

        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className="font-mono text-xs tabular-nums text-chesscom-500">{node.played}g</span>
          <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${scoreTone}`}>
            {score === null ? '—' : `${Math.round(score * 100)}%`}
          </span>
        </span>
        </button>
      </div>

      {hasChildren && (
        <div id={branchId} hidden={!isExpanded}>
          {isExpanded && node.children.map((child) => {
            const childPath = path ? `${path}|${child.san}` : child.san;
            return (
              <TreeRow
                key={childPath}
                node={child}
                path={childPath}
                depth={depth + 1}
                expanded={expanded}
                selectedPath={selectedPath}
                onToggle={onToggle}
                onSelect={onSelect}
                parentOpeningName={node.opening_name}
                branchView={branchView}
              />
            );
          })}
          {!branchView && isExpanded && hiddenBranches > 0 && (
            <div
              className="text-xs italic text-chesscom-400"
              style={{ paddingLeft: `${8 + (depth + 1) * 14 + 18}px` }}
            >
              {t('openings.hiddenBranches', { defaultValue: '+ {{count}} more branches (rare lines hidden)', count:hiddenBranches })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function DetailCard({ node, onPractice }: { node: TreeNode | null; onPractice: () => void }) {
  const { t } = useTranslation();
  if (!node) {
    return (
      <div className="card p-4 text-center text-sm text-chesscom-400">
        {t('openings.selectPrompt', { defaultValue: 'Click a node in the tree to inspect it.' })}
      </div>
    );
  }
  const total = node.wins + node.draws + node.losses;
  const score = total ? (node.wins + 0.5 * node.draws) / total : null;
  const scoreTone =
    score !== null && score >= 0.55
      ? 'text-board-dark'
      : score !== null && score <= 0.4
      ? 'text-mistake'
      : 'text-chesscom-700 dark:text-chesscom-100';

  const reviewHref = node.opening_name
    ? `/review?q=${encodeURIComponent(node.opening_name)}`
    : node.eco
    ? `/review?q=${encodeURIComponent(node.eco)}`
    : '/review';

  return (
    <div className="card space-y-3 p-4">
      <div>
        <div className="flex items-center gap-2">
          {node.eco && (
            <span className="rounded bg-chesscom-100 px-1.5 py-0.5 font-mono text-[11px] text-chesscom-600 dark:bg-chesscom-900/60 dark:text-chesscom-300">
              {node.eco}
            </span>
          )}
          <div className="truncate text-sm font-semibold text-chesscom-900 dark:text-chesscom-100">
            {node.opening_name || t('openings.unknownLine', { defaultValue: 'Untheorized line' })}
          </div>
        </div>
        {node.ply > 0 && (
          <div className="mt-1 font-mono text-xs tabular-nums text-chesscom-500">
            {t('openings.afterMove', { defaultValue: 'after {{san}}', san: `${moveNumberPrefix(node.ply)}${node.san}` })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 text-center text-xs">
        <div className="rounded-md bg-board-dark/10 px-2 py-2">
          <div className="text-[11px] uppercase tracking-wide text-chesscom-500">{t('openings.wins', { defaultValue: 'Wins' })}</div>
          <div className="font-mono text-lg font-bold tabular-nums text-board-dark">{node.wins}</div>
        </div>
        <div className="rounded-md bg-chesscom-100/60 px-2 py-2 dark:bg-chesscom-700/40">
          <div className="text-[11px] uppercase tracking-wide text-chesscom-500">{t('openings.draws', { defaultValue: 'Draws' })}</div>
          <div className="font-mono text-lg font-bold tabular-nums text-chesscom-700 dark:text-chesscom-200">{node.draws}</div>
        </div>
        <div className="rounded-md bg-mistake/10 px-2 py-2">
          <div className="text-[11px] uppercase tracking-wide text-chesscom-500">{t('openings.losses', { defaultValue: 'Losses' })}</div>
          <div className="font-mono text-lg font-bold tabular-nums text-mistake">{node.losses}</div>
        </div>
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-chesscom-500">{t('openings.score', { defaultValue: 'Score' })}</span>
        <span className={`font-mono tabular-nums ${scoreTone}`}>{score === null ? '—' : `${Math.round(score * 100)}%`}</span>
      </div>
      <p className="text-xs text-chesscom-500">{t('openings.resultCoverage',{defaultValue:'{{known}} known results · {{unknown}} unknown',known:total,unknown:node.played-total})}</p>
      <div className="flex items-center justify-between text-xs">
        <span className="text-chesscom-500">{t('openings.avgAccuracy', { defaultValue: 'Avg accuracy' })}</span>
        <span className="font-mono tabular-nums text-chesscom-700 dark:text-chesscom-100">
          {node.avg_accuracy != null ? `${node.avg_accuracy.toFixed(1)}%` : '—'}
        </span>
      </div>
      {node.analyzed_games !== undefined && <p className="text-xs text-chesscom-500">{t('openings.analysisCoverage',{defaultValue:'{{measured}} measured / {{analyzed}} analyzed / {{played}} replayable games',measured:node.accuracy_games??0,analyzed:node.analyzed_games,played:node.played})}</p>}
      {!!node.unknown_side && <p className="text-xs text-chesscom-500">{t('openings.unknownSideCoverage',{defaultValue:'{{count}} games with unknown player side',count:node.unknown_side})}</p>}
      <div className="flex items-center justify-between text-xs">
        <span className="text-chesscom-500">{t('openings.played', { defaultValue: 'Played' })}</span>
        <span className="font-mono tabular-nums text-chesscom-700 dark:text-chesscom-100">{node.played}</span>
      </div>

      <button onClick={onPractice} className="btn-primary w-full text-sm">
        <GraduationCap className="h-4 w-4" />
        {t('openings.practiceLine')}
      </button>
      <Link to={reviewHref} className="btn-secondary w-full text-sm">
        <Target className="h-4 w-4" />
        {t('openings.trainCta', { defaultValue: 'Train these →' })}
      </Link>
    </div>
  );
}

function findNodeByPath(root: TreeNode, path: string): TreeNode | null {
  if (path === '') return root;
  const sans = path.split('|');
  let cur: TreeNode | undefined = root;
  for (const san of sans) {
    if (!cur) return null;
    cur = cur.children.find((c) => c.san === san);
  }
  return cur ?? null;
}

function moveNumberPrefix(ply: number): string {
  if (ply <= 0) return '';
  // ply 1 -> "1." (white), ply 2 -> "1...", ply 3 -> "2.", etc.
  const move = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${move}.` : `${move}…`;
}

function Skeleton() {
  return (
    <div className="grid animate-pulse gap-4 lg:grid-cols-[1.4fr_1fr]">
      <div className="h-[60vh] rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
      <div className="space-y-3">
        <div className="aspect-square rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
        <div className="h-40 rounded-xl bg-chesscom-200 dark:bg-chesscom-700" />
      </div>
    </div>
  );
}
