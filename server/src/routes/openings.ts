import { studyCalendar,previousStudyDay,validStudyOffer } from '../chess/studyCalendar.js';
import { openingReceipt,reconcileOpeningReceipt,recentOpeningReceipts } from '../chess/openingReceipts.js';
// Opening tree — a trie built from replayable standard-start games in the user's history,
// keyed by (ply, san-sequence). Each node tells the user "this is how often
// you reach this position, and how you score from it". Used by the frontend
// Repertoire view to surface "lines you play well" vs. "lines you bleed in".
//
// Depth is capped at ply 20 (10 full moves) — past that the tree splays into
// the hundreds of leaves per node and stops being a repertoire view.
// Legacy recursive view retains its eight-child cap. Branch pages provide
// a bounded navigable projection without constructing the full trie.

import { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { OpeningReplayMemo,OPENING_SOURCE_SQL,STANDARD_OPENING_FEN,type OpeningSource } from '../chess/openingExposure.js';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { admitUserAnalysis, scoredChoice, USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { personalAnalysisSummary } from '../chess/personalAnalysisSummary.js';
import { lookupOpeningByEpd, fenToEpd } from '../chess/openings.js';
import { parseCohort,cohortSelection,type CohortFilter } from '../chess/insightsCohort.js';
import { masterStats } from '../chess/explorer.js';
import {
  TRAINER_LINES, LEARNED_AFTER, MAX_LINE_PLIES, MAX_REPERTOIRE_PLIES,
  replayLine, lineName, repertoireLine, repertoireBranches, recordMiss, removeMiss, queueSummary, dueReviews, answerReview, checkReview, dayOf,reviewRow,openingDigest,recordFirstOpeningMiss,sanOf,openingPracticeSummary,
} from '../chess/openingTrainer.js';
import type { Color } from '../types.js';

const router = new Hono();
router.use('*', requireAuth);

const MAX_CHILDREN = 8;

interface MutableNode {
  san: string;
  ply: number;
  fen: string;
  eco: string | null;
  opening_name: string | null;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  analyzed: number;
  unknownSide: number;
  accSum: number;
  accN: number;
  children: Map<string, MutableNode>;
}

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
  results_known: number;
  other_results: number;
  analyzed_games: number;
  accuracy_games: number;
  unknown_side: number;
  hidden_branches: number;
  avg_accuracy: number | null;
  children: TreeNode[];
}

const standardFen = STANDARD_OPENING_FEN;

function makeNode(san: string, ply: number, fen: string): MutableNode {
  // EPD lookup is cheap (Map.get); attach eco/name on first creation so
  // repeated visits to the same node don't re-query.
  const opening = lookupOpeningByEpd(fenToEpd(fen));
  return {
    san,
    ply,
    fen,
    eco: opening?.eco ?? null,
    opening_name: opening?.name ?? null,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    analyzed: 0,
    unknownSide: 0,
    accSum: 0,
    accN: 0,
    children: new Map(),
  };
}

function sortedChildren(node:MutableNode){
  return [...node.children.values()].sort((a,b)=>b.played-a.played||(a.san<b.san?-1:a.san>b.san?1:0));
}
function projectNode(node:MutableNode,children:TreeNode[]):TreeNode {
  return {
    san: node.san,
    ply: node.ply,
    fen: node.fen,
    eco: node.eco,
    opening_name: node.opening_name,
    played: node.played,
    wins: node.wins,
    draws: node.draws,
    losses: node.losses,
    results_known: node.wins + node.draws + node.losses,
    other_results: node.played - node.wins - node.draws - node.losses,
    analyzed_games: node.analyzed,
    accuracy_games: node.accN,
    unknown_side: node.unknownSide,
    hidden_branches: node.children.size - children.length,
    avg_accuracy: node.accN > 0 ? Math.round((node.accSum / node.accN) * 10) / 10 : null,
    children,
  };
}

function finalize(node:MutableNode):TreeNode{
  return projectNode(node,sortedChildren(node).slice(0,MAX_CHILDREN).map(finalize));
}

function countGame(node:MutableNode,r:{result:string|null;user_color:Color|null},analyzed:boolean,acc:number|null){
  node.played++;
  if(r.result==='win')node.wins++;
  else if(r.result==='draw')node.draws++;
  else if(r.result==='loss')node.losses++;
  if(analyzed)node.analyzed++;
  if(r.user_color!=='white'&&r.user_color!=='black')node.unknownSide++;
  if(acc!==null){node.accSum+=acc;node.accN++;}
}

/** Source-only replay or exact signed source prefix, independent of analysis.
 * Consumers keep these reads and any analysis lookup in one DB snapshot. */
function* openingGames(userId: number,filter:CohortFilter={}) {
  const {where,values}=cohortSelection(userId,filter);
  const rows = db.prepare(`SELECT g.id,g.user_id AS owner_id,g.source_revision,g.analysis_epoch,g.start_fen,g.pgn,CAST(g.pgn AS BLOB) AS pgn_bytes,g.user_color,g.result
    FROM games g WHERE ${where} AND ${OPENING_SOURCE_SQL}
    ORDER BY g.end_time DESC,g.id DESC`)
    .iterate(...values) as IterableIterator<OpeningSource&{analysis_epoch:number;user_color:Color|null;result:string|null}>;
  const replay=new OpeningReplayMemo(db);
  for (const row of rows) {
    const moves=replay.read(row);if(moves)yield {row,moves};
  }
}

function openingEvidenceReader(userId:number){
  const evidence=db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS} FROM analyses a JOIN games g ON g.id=a.game_id
    WHERE g.id=? AND g.user_id=? AND (${CURRENT_USER_EVIDENCE_SQL})`);
  return (id:number)=>evidence.get(id,userId) as UserAnalysisRow|undefined;
}

function openingFilter(url:string,trainer=false,branch=false):CohortFilter|null{
  const params=new URL(url).searchParams;
  for(const key of new Set(params.keys()))if(params.getAll(key).length!==1)return null;
  params.delete('owner_id');
  if(trainer)params.delete('moves');
  if(branch)for(const key of ['view','moves','page','snapshot'])params.delete(key);
  // Existing goal links use color; new cohort links use player_color.
  // Reject both together rather than choosing one and widening a request.
  if(params.has('color')){
    if(params.has('player_color'))return null;
    params.set('player_color',params.get('color')!);params.delete('color');
  }
  return parseCohort(params);
}

// A branch response contains one position and at most eight immediate
// continuations. Each request scans the exact selected cohort in a single
// read transaction. No recursively materialized tree or cross-request
// snapshot cache. The pagination stamp binds the entire ordered projection
// and matching source revisions, so pages cannot silently shift on mutation.
function branchPage(owner:number,filter:CohortFilter,sans:string[],page:number,expected:string|null){
  return db.transaction(()=>{
    let total=0,root:MutableNode|null=sans.length?null:makeNode('',0,standardFen);
    const evidence=openingEvidenceReader(owner);
    const stamp=createHash('sha256').update(JSON.stringify(['opening-branch-v1',owner,Object.entries(filter).sort(([a],[b])=>a<b?-1:a>b?1:0),sans]));
    // One set per immediate child, no descendant trie or per-game retention.
    const nextMoves=new Map<string,Set<string>>();
    for(const {row,moves} of openingGames(owner,filter)){
      total++;
      if(!sans.every((san,i)=>moves[i]?.san===san))continue;
      if(!root)root=makeNode(sans.at(-1)!,sans.length,moves[sans.length-1]!.fen);
      const candidate=evidence(row.id);
      const summary=candidate?personalAnalysisSummary(candidate,db):null;
      const analyzed=summary?.nonempty===true,acc=analyzed?summary.accuracy:null;
      // The game epoch also fences insert/delete ABA of non-admitted analysis.
      stamp.update(JSON.stringify([row.id,row.source_revision,row.analysis_epoch]));
      countGame(root,row,analyzed,acc);
      const move=moves[sans.length];
      if(!move)continue;
      let child=root.children.get(move.san);
      if(!child){child=makeNode(move.san,sans.length+1,move.fen);root.children.set(move.san,child);}
      countGame(child,row,analyzed,acc);
      const next=moves[sans.length+1]?.san;
      if(next){let set=nextMoves.get(move.san);if(!set){set=new Set();nextMoves.set(move.san,set);}set.add(next);}
    }
    if(!root)return {status:404 as const,body:{error:'opening_branch_missing'}};
    const children=sortedChildren(root).map(n=>{
      const count=nextMoves.get(n.san)?.size??0;
      return {...projectNode(n,[]),hidden_branches:count,branch_count:count};
    });
    const rootProjection={...projectNode(root,[]),branch_count:children.length};
    const snapshot=stamp.update(JSON.stringify([total,rootProjection,children])).digest('hex');
    if(expected!==null&&expected!==snapshot)return {status:409 as const,body:{error:'opening_branch_changed'}};
    const start=page*MAX_CHILDREN;
    if(page>0&&start>=children.length)return {status:400 as const,body:{error:'invalid_page'}};
    const visible=children.slice(start,start+MAX_CHILDREN);
    return {status:200 as const,body:{total_games:total,filters:filter,
      branch:{moves:sans,page,page_size:MAX_CHILDREN,total_branches:children.length,snapshot},
      root:{...rootProjection,hidden_branches:children.length-visible.length,children:visible}}};
  })();
}

router.get('/tree', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);

  const params=new URL(c.req.url).searchParams;
  const branch=params.get('view')==='branch';
  const filter=openingFilter(c.req.url,false,branch);
  if(!filter)return c.json({error:'invalid_input'},400);
  if(branch){
    const raw=params.get('moves')??'',rawPage=params.get('page')??'0',snapshot=params.get('snapshot');
    if(raw.length>512||! /^(0|[1-9][0-9]{0,5})$/.test(rawPage)||
      (snapshot!==null&&!/^[a-f0-9]{64}$/.test(snapshot))||(rawPage!=='0'&&snapshot===null))
      return c.json({error:'invalid_page'},400);
    const prefix=raw.trim()?raw.trim().split(/\s+/):[];
    const replayed=prefix.length<=MAX_REPERTOIRE_PLIES?replayLine(prefix):null;
    if(!replayed)return c.json({error:'invalid_line'},400);
    const result=branchPage(me.id,filter,replayed.map(m=>m.san),Number(rawPage),snapshot);
    c.header('Cache-Control','private, no-store');
    return c.json(result.body,result.status);
  }
  const payload=db.transaction(()=>{
  const root = makeNode('', 0, standardFen);
  const evidence=openingEvidenceReader(me.id);

  for (const { row: r, moves } of openingGames(me.id,filter)) {
    // Only aggregate evidence is needed here. The exact joined row and
    // summary signature fence analysis changes independently of source proof.
    const candidate=evidence(r.id);
    const summary=candidate?personalAnalysisSummary(candidate,db):null;
    const analyzed=summary?.nonempty===true;

    const acc=analyzed?summary.accuracy:null;
    const count=(node:MutableNode)=>countGame(node,r,analyzed,acc);
    count(root);

    let cursor: MutableNode = root;
    const upper = moves.length;
    for (let i = 0; i < upper; i++) {
      const move = moves[i]!;
      const fen = move.fen;
      const ply = i + 1;
      const key = move.san;
      let child = cursor.children.get(key);
      if (!child) {
        child = makeNode(move.san, ply, fen);
        cursor.children.set(key, child);
      }
      count(child);
      cursor = child;
    }
  }

  return {
    total_games: root.played,
    filters:filter,
    root: finalize(root),
  };})();
  return c.json(payload);
});

// Master-game statistics for a position, proxied from the Lichess Opening
// Explorer (server-side: no CORS, one cache, one rate limit). See
// chess/explorer.ts. Returns { available: false } — never an error — when the
// upstream is unreachable so the UI can hide the panel instead of breaking.
router.get('/explorer', async (c) => {
  const fen = c.req.query('fen') ?? '';
  if (fen.length < 10 || fen.length > 120) return c.json({ error: 'invalid_fen' }, 400);
  const result = await masterStats(fen,fetch,c.req.raw.signal);
  if (!result.ok) {
    if (result.reason === 'invalid_fen') return c.json({ error: 'invalid_fen' }, 400);
    return c.json({ available: false, cached: result.cached });
  }
  c.header('Cache-Control', 'private, max-age=3600');
  return c.json({ available: true, cached: result.cached, ...result.stats });
});

// ---- Opening trainer (roadmap #6) — see chess/openingTrainer.ts ----------

// The browser's calendar day (?today= or { today }), see dayOf.
const todayOf = (userId:number,v: unknown) => studyCalendar(userId)?.day??dayOf(typeof v === 'string' ? v : null);

// Classifications that make a move a habit worth losing, not drilling.
const FLAWS = new Set(['mistake', 'blunder', 'miss']);

router.get('/trainer', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  return c.json({ lines: TRAINER_LINES, learned_after: LEARNED_AFTER, ...queueSummary(me.id, todayOf(me.id,c.req.query('today'))),practice:openingPracticeSummary(me.id) });
});

// Read only the existing immutable command ledger. A browser can inspect
// recent sanitized receipts across devices, or verify a locally retained
// dispatched command by its UUID and exact canonical request hash.
const receiptQuery=z.object({
  owner_id:z.coerce.number().int().positive().safe(),
  account_created_at:z.string().min(1).max(128),
  operation_id:z.string().uuid().optional(),
  request_hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
router.get('/trainer/receipts',c=>{
  c.header('Cache-Control','private, no-store');
  const params=new URL(c.req.url).searchParams;
  if([...new Set(params.keys())].some(k=>params.getAll(k).length!==1))return c.json({error:'invalid_input'},400);
  const parsed=receiptQuery.safeParse(Object.fromEntries(params));
  if(!parsed.success)return c.json({error:'invalid_input'},400);
  const me=c.get('user'),{owner_id,account_created_at,operation_id,request_hash}=parsed.data;
  if(owner_id!==me.id||account_created_at!==me.created_at)return c.json({error:'account_changed'},409);
  if((operation_id===undefined)!==(request_hash===undefined))return c.json({error:'invalid_input'},400);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
    if(operation_id&&request_hash){
      const result=reconcileOpeningReceipt(me.id,operation_id,request_hash);
      return c.json(result,result.state==='confirmed'?200:result.state==='not_found'?404:result.state==='payload_mismatch'?409:422);
    }
    return c.json({...recentOpeningReceipts(me.id),limit:20});
  })();
});

// A line from your own repertoire: the moves up to a tree node, continued the
// way your games most often went on — once for each color, so the page can
// preselect the side you actually reach this position with.
router.get('/trainer/repertoire', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  const filter=openingFilter(c.req.url,true);
  if(!filter)return c.json({error:'invalid_input'},400);
  const raw = (c.req.query('moves') ?? '').trim();
  if(raw.length>512)return c.json({error:'invalid_line'},400);
  const prefix = raw ? raw.split(/\s+/) : [];
  if (prefix.length > MAX_REPERTOIRE_PLIES) return c.json({ error: 'invalid_line' }, 400);
  const replayed = replayLine(prefix);
  if (!replayed) return c.json({ error: 'invalid_line' }, 400);
  const sans = replayed.map((m) => m.san);

  // Exposure is all replayable games; recommendations deliberately retain
  // the admitted-only population so missing analysis cannot dilute a flaw.
  const byColor: Record<Color, { exposure: number; games: string[][]; flawed: boolean[][]; best: (string | null)[][] }> = {
    white: { exposure: 0, games: [], flawed: [], best: [] },
    black: { exposure: 0, games: [], flawed: [], best: [] },
  };
  db.transaction(()=>{
  const evidence=openingEvidenceReader(me.id);
  for (const { row: r, moves: exposure } of openingGames(me.id,filter)) {
    if (r.user_color !== 'white' && r.user_color !== 'black') continue;
    const color = r.user_color;
    // No branch considered by the trainer diverges before this prefix.
    // Exclude nonmatching source trajectories before fetching analysis JSON.
    if(!sans.every((san,i)=>exposure[i]?.san===san))continue;
    byColor[color].exposure++;
    const candidate=evidence(r.id);
    const admitted=candidate?admitUserAnalysis(candidate):null;
    if(admitted?.status!=='valid'||admitted.analysis.moves[0]?.fen_before!==standardFen)continue;
    // The gate has compared every move's SAN, UCI and before/after FEN to
    // the exact PGN. A coincidentally equal SAN cannot lend a stale verdict.
    const moves = admitted.analysis.moves.slice(0, MAX_REPERTOIRE_PLIES);
    byColor[color].games.push(moves.map(m => m.san));
    byColor[color].flawed.push(moves.map(m => scoredChoice(m, color) && FLAWS.has(m.classification)));
    byColor[color].best.push(moves.map(m => scoredChoice(m, color) ? m.best_move_san : null));
  }
  })();
  const result = (color: Color) => {
    const { games, flawed, best } = byColor[color];
    const line = repertoireLine(games, sans, undefined, undefined, { color, flawed });
    const branches = repertoireBranches(games, line.moves, sans.length, color, flawed, best);
    return { ...line, exposure_games: byColor[color].exposure, name: lineName(line.moves), branches };
  };
  return c.json({ white: result('white'), black: result('black') });
});

const operation = {
  operation_id: z.string().uuid().optional(),
  owner_id: z.number().int().positive().optional(),
};
const missSchema = z.object({
  ...operation,
  moves: z.array(z.string().min(1).max(12)).min(1).max(MAX_LINE_PLIES),
  color: z.enum(['white', 'black']),
  line_name: z.string().max(200).nullish(),
  today: z.string().max(10).optional(),
});

// The user missed the last move of `moves` — put it in the review queue.
router.post('/trainer/miss', async (c) => {
  const me = c.get('user');
  const parsed = missSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const d = parsed.data;
  if (d.operation_id && d.owner_id === undefined) return c.json({error:'invalid_input'},400);
  if (d.owner_id !== undefined && d.owner_id !== me.id) return c.json({error:'account_changed'},409);
  const result = openingReceipt(me.id,c.get('authenticatedCookie'),d.operation_id,['miss',d],() => {
    const calendar=studyCalendar(me.id);
    // Drills submit queue additions, not signed review answers. Stamp the
    // authoritative calendar at commit; receipt replay never changes it.
    const res = recordMiss(me.id, { moves:d.moves, color:d.color, lineName:d.line_name }, calendar?.day??dayOf(d.today),d.operation_id,calendar?.revision);
    if (res === 'invalid') return {status:400,body:{error:'invalid_line'}};
    if (res === 'full') return {status:409,body:{error:'queue_full'}};
    return {status:200,body:{ok:true}};
  },me.created_at);
  return c.json(result.body,result.status);
});

router.get('/trainer/review', (c) => {
  const me = c.get('user');
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  return db.transaction(()=>{
    const calendar=studyCalendar(me.id);
    return c.json({items:dueReviews(me.id,calendar?.day??dayOf(c.req.query('today')),50,calendar)});
  })();
});

// "Remove from review": the move leaves the queue for good.
router.delete('/trainer/review/:id', (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_input' }, 400);
  const expectedOwner = c.req.query('owner_id');
  if (expectedOwner !== undefined && expectedOwner !== String(me.id)) return c.json({error:'account_changed'},409);
  const revision = c.req.query('revision');
  if (revision !== undefined) {
    if (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision))) return c.json({error:'invalid_input'},400);
    const deleted = db.prepare('DELETE FROM opening_misses WHERE id=? AND user_id=? AND revision=?')
      .run(id,me.id,Number(revision));
    if (!deleted.changes) return c.json({error:'stale_review'},409);
  } else if (!removeMiss(me.id,id)) return c.json({error:'not_found'},404);
  return c.json({ok:true});
});

// Either the move played, or { reveal: true } for "show me the move". With
// `first`, a wrong move only says so ({ retry: true }) and one more try follows.
const answerFields = {
  ...operation,
  revision: z.number().int().nonnegative().optional(),
  study_day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  study_offer:z.string().regex(/^[a-f0-9]{64}$/).optional(),
};
const answerSchema = z.union([
  z.object({ ...answerFields, uci: z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/i), first: z.boolean().optional(), today: z.string().max(10).optional() }),
  z.object({ ...answerFields, reveal: z.literal(true), today: z.string().max(10).optional() }),
]);

router.post('/trainer/review/:id', async (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid_input' }, 400);
  const parsed = answerSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const d = parsed.data;
  if (d.operation_id && (d.owner_id === undefined || d.revision === undefined)) {
    return c.json({error:'invalid_input'},400);
  }
  if (d.owner_id !== undefined && d.owner_id !== me.id) return c.json({error:'account_changed'},409);
  const result = openingReceipt(me.id,c.get('authenticatedCookie'),d.operation_id,['review',id,d],() => {
    const calendar=studyCalendar(me.id);
    const today=d.study_day??todayOf(me.id,d.today);
    const row=reviewRow(me.id,id,today);
    if(!row)return {status:404,body:{error:'not_found'}};
    if(calendar?(!d.study_day||(today!==calendar.day&&today!==previousStudyDay(me.id,calendar.day))||!validStudyOffer(me.id,today,openingDigest(row),d.study_offer,calendar.revision)):
      d.study_day!==undefined||d.study_offer!==undefined)return {status:409,body:{error:'stale_review'}};
    if(d.revision!==undefined&&(row.revision!==d.revision||!row.is_due||(row.last_study_day!==null&&row.last_study_day>=today)))return {status:409,body:{error:'stale_review'}};
    if('uci' in d&&sanOf(row.fen,d.uci.toLowerCase())===null)return {status:400,body:{error:'invalid_move'}};
    if ('uci' in d && d.first) {
      const right = checkReview(me.id,id,d.uci.toLowerCase());
      if (right === null) return {status:404,body:{error:'not_found'}};
      if (!right) {
        if(row.is_due)recordFirstOpeningMiss(me.id,row,d.uci.toLowerCase(),today,d.operation_id,calendar?.revision);
        return {status:200,body:{correct:false,retry:true}};
      }
    }
    const answer = answerReview(me.id,id,'uci' in d ? d.uci.toLowerCase() : null,today,d.operation_id,calendar?.revision,'uci' in d&&d.first===false);
    return answer ? {status:200,body:answer} : {status:404,body:{error:'not_found'}};
  },me.created_at);
  return c.json(result.body,result.status);
});

export default router;
