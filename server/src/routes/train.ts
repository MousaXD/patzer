// Tactic Trainer — extracts personalized puzzles from the user's own analyzed
// games. A puzzle is the FEN before a user blunder/miss where the engine had a
// strong best move; the user retries it and we record solved/failed. When the
// engine's line goes on with forcing moves, so does the puzzle, and one you
// don't solve at the first try comes back the next day (chess/gamePuzzles.ts).
//
// This is the killer differentiator over chess.com (whose Tactic Trainer is a
// generic puzzle dump): your puzzles are *your mistakes*. Every solve is
// retraining a real pattern you got wrong.

import { Hono } from 'hono';
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Chess } from 'chess.js';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { browserWorkGuard } from '../auth/browserWorkGuard.js';
import { cpToWinPct, normalizeEval } from '../chess/classifier.js';
import { runOwnerAnalysis } from '../chess/engineProcessBudget.js';
import { stopEngineOnAbort } from '../chess/analysisAgentWork.js';
import { validRawScore } from '../chess/engineScore.js';
import { createAnalysisEngine, type AnalysisEngine } from '../chess/engine.js';
import { studyCalendar,previousStudyDay,studyOffer,validStudyOffer,type StudyCalendar } from '../chess/studyCalendar.js';
import { dayOf } from '../chess/openingTrainer.js';
import { afterRecallTry, recallDue, isPuzzleMove, positionAfter, puzzleLine, puzzleEvidence, type RecallState } from '../chess/gamePuzzles.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, admitUserAnalysis, scoredChoice, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { evidenceDigest, personalAnalysisSummary } from '../chess/personalAnalysisSummary.js';
import { signAlternative,readAlternative,type AlternativeEvidence,type AlternativeKind } from '../chess/practiceAlternative.js';
import type { AnalyzedMove } from '../types.js';
import {validReceiptDay,validReceiptTimestamp,receiptOperationPattern} from '../chess/receiptValidation.js';
import { personalPracticeEventCounts } from '../chess/learningRetention.js';

const router = new Hono();
router.use('*', requireAuth);

interface PuzzleCandidate extends UserAnalysisRow {
  user_color: 'white' | 'black';
  source_revision: number;
  analysis_generation: number;
  current_analysis_epoch: number;
  end_time: string | null;
  white: string;
  black: string;
}

type AttemptRow = RecallState & { recall_line_json?:string|null; game_id: number; ply: number; fen: string; solution_uci: string };

// A game can be re-imported and reanalyzed at the same ply with a different
// board or best move. Such a position is a *new* puzzle, not an old review.
// The unique (user,game,ply) key in puzzle_attempts remains unchanged, so
// compare the stored position and answer before reusing its learning state.
function samePuzzle(attempt: AttemptRow, move: AnalyzedMove): boolean {
  return attempt.fen === move.fen_before
    && attempt.solution_uci.toLowerCase() === move.best_move_uci?.toLowerCase()
    && (attempt.recall_line_json==null||attempt.recall_line_json===JSON.stringify(safePuzzleLine(move)?.uci));
}

// The browser's calendar day (?today= or { today }), like the opening trainer.
const todayOf = (userId:number,v: unknown) => studyCalendar(userId)?.day??dayOf(typeof v === 'string' ? v : null);

type StudySelection={today?:string;study_day?:string;study_offer?:string;evidence_digest?:string};
function practiceStudyBinding(owner:number,ply:number,data:StudySelection,calendar:StudyCalendar|null){
  if(!calendar)return data.study_day!==undefined||data.study_offer!==undefined?null:{day:dayOf(data.today),revision:null};
  const day=data.study_day;
  if(!day||!data.evidence_digest||(day!==calendar.day&&day!==previousStudyDay(owner,calendar.day))||
    !validStudyOffer(owner,day,data.evidence_digest+':'+ply,data.study_offer,calendar.revision))return null;
  return {day,revision:calendar.revision};
}

const GAME_SQL = `
  SELECT ${USER_ANALYSIS_COLUMNS}, g.end_time, g.white, g.black
  FROM analyses a JOIN games g ON g.id = a.game_id
  WHERE g.user_id = ? AND g.user_color IN ('white', 'black') AND (${CURRENT_USER_EVIDENCE_SQL})`;

function admittedMoves(row: PuzzleCandidate): AnalyzedMove[] | null {
  if (!Number.isSafeInteger(row.current_analysis_epoch) || row.current_analysis_epoch < row.analysis_generation) return null;
  const admitted = admitUserAnalysis(row);
  return admitted.status === 'valid' ? admitted.analysis.moves : null;
}

function eligibleMove(move: AnalyzedMove, game: PuzzleCandidate): boolean {
  return scoredChoice(move, game.user_color) && isPuzzleMove(move, game.user_color);
}

function safePuzzleLine(m: AnalyzedMove): ReturnType<typeof puzzleLine> | null {
  if (typeof m.fen_before !== 'string' || typeof m.best_move_uci !== 'string') return null;
  try {
    const line = puzzleLine(m.fen_before, m.best_move_uci,
      Array.isArray(m.best_pv) ? m.best_pv : []);
    return line.uci.length > 0 ? line : null;
  } catch {
    // A malformed cached FEN must not prevent the user's other valid
    // personal exercises from loading or make a saved attempt editable.
    return null;
  }
}

function toPuzzle(r: PuzzleCandidate, m: AnalyzedMove, review: boolean,calendar:StudyCalendar|null) {
  if (!eligibleMove(m, r)) return null;
  const line = safePuzzleLine(m);
  if (!line) return null;
  const exercise=puzzleEvidence(m.fen_before,line.uci);
  if(!exercise)return null;
  const digest=evidenceDigest(r,true);
  return {
    game_id: r.game_id,
    ply: m.ply,
    source_revision: r.source_revision,
    analysis_generation: r.analysis_generation,
    analysis_epoch: r.current_analysis_epoch,
    evidence_digest:digest??undefined,
    study_day:calendar?.day,
    study_offer:calendar&&digest?studyOffer(r.evidence_owner_id,calendar.day,digest+':'+m.ply,calendar.revision):undefined,
    fen: m.fen_before,
    side_to_move: r.user_color,
    played_san: m.san,
    played_uci: m.uci,
    best_san: m.best_move_san,
    best_uci: m.best_move_uci,
    best_pv: m.best_pv,
    // The whole solution: yours, theirs, yours … (UCI and SAN).
    line: line.uci,
    line_san: line.san,
    exercise,
    classification: m.classification,
    centipawn_loss: m.centipawn_loss,
    eval_before_cp: m.eval_before_cp,
    // For the coach's "why the engine's move beats yours" (as in Game Review).
    eval_after_cp: m.eval_after_cp,
    end_time: r.end_time,
    white: r.white,
    black: r.black,
    // A puzzle you got wrong before, back for review.
    review,
  };
}

/** The user's puzzle move at `ply` of `gameId`, if it still is one. */
function loadPuzzleMove(userId: number, gameId: number, ply: number): { game: PuzzleCandidate; move: AnalyzedMove } | null {
  const game = db.prepare(`${GAME_SQL} AND g.id = ?`).get(userId, gameId) as PuzzleCandidate | undefined;
  if (!game) return null;
  const move = admittedMoves(game)?.[ply - 1];
  if (!move || !eligibleMove(move, game) || !safePuzzleLine(move)) return null;
  return { game, move };
}

// Read-only blind projection of an explicitly selected, current exercise.
// Caller must establish completed-game eligibility and authorization.
function blindPracticeEvidence(owner:number,gameId:number,ply:number){
  const found=loadPuzzleMove(owner,gameId,ply);
  if(!found)return null;
  const {game,move}=found,digest=evidenceDigest(game,true);
  if(!digest)return null;
  const calendar=studyCalendar(owner),day=calendar?.day??dayOf();
  const prompt={schema_version:1,scope:'blind_saved_position',game_id:gameId,ply,
    fen:move.fen_before,side_to_move:game.user_color,source_revision:game.source_revision,
    analysis_generation:game.analysis_generation,analysis_epoch:game.current_analysis_epoch,
    study_day:day,exercise_ref:studyOffer(owner,day,'blind-prompt:'+digest+':'+ply,calendar?.revision??null),
    task:'Choose a legal move for the player to move. Explain your reasoning before revealing saved analysis.'};
  return {prompt,move,digest,calendar};
}
export function blindPracticePrompt(owner:number,gameId:number,ply:number){
  return blindPracticeEvidence(owner,gameId,ply)?.prompt??null;
}
/** Deliberately separate reveal. The reported move is not proof of an
 * unaided attempt; only compare it with the saved root or legal board mate.
 * Never create practice receipts, update a queue, or invoke an engine. */
export function revealBlindPractice(owner:number,gameId:number,ply:number,exerciseRef:string,answer?:string){
  const evidence=blindPracticeEvidence(owner,gameId,ply);
  if(!evidence)return null;
  const {prompt,move,digest,calendar}=evidence;
  if(!validStudyOffer(owner,prompt.study_day,'blind-prompt:'+digest+':'+ply,exerciseRef,calendar?.revision??null))return null;
  const line=safePuzzleLine(move);
  if(!line)return null;
  let comparison:'not_submitted'|'illegal_move'|'matches_saved_root'|'legal_terminal_mate'|'legal_different_move_unverified'='not_submitted';
  let reportedSan:string|null=null;
  if(answer!==undefined){
    const board=new Chess(prompt.fen);
    try{
      const played=board.move({from:answer.slice(0,2),to:answer.slice(2,4),promotion:answer.slice(4,5)||undefined});
      reportedSan=played.san;
      comparison=played.lan===line.uci[0]?'matches_saved_root':board.isCheckmate()?'legal_terminal_mate':'legal_different_move_unverified';
    }catch{comparison='illegal_move';}
  }
  return {schema_version:1,scope:'saved_practice_reveal',game_id:gameId,ply,source_revision:prompt.source_revision,
    analysis_generation:prompt.analysis_generation,analysis_epoch:prompt.analysis_epoch,study_day:prompt.study_day,
    saved_line:{uci:line.uci,san:line.san},reported_move:answer??null,reported_san:reportedSan,comparison,
    verification_scope:'saved_root_comparison_not_unaided_recall',practice_credit:'none'};
}

// A historical attempt remains in the database even if its source game
// changes. It counts as *current* practice only while its original board and
// answer still match an eligible move in the latest authoritative analysis.
// Both the due counter and practice progress use this exact eligibility gate.
/** Count only historical attempts that could still be served as playable
 * puzzles. Stream one admitted analysis per game, not one full blob per
 * attempt. On /next, only scan games with potentially due attempts. */
function currentAttemptCoverage(userId: number, today: string, dueOnly = false,
  onDue?: (row: AttemptRow, game: PuzzleCandidate, move: AnalyzedMove) => void,
  recall=studyCalendar(userId)?.recall_enabled??false) {
  const dueClause = dueOnly ? `AND (p.solved = 0 ${recall?'OR p.recall_stage IS NOT NULL':''})
    AND (p.due_on IS NULL OR p.due_on <= ?)
    AND (p.last_day IS NULL OR p.last_day < ?)` : '';
  const dateArgs = dueOnly ? [today, today] : [];
  const games = db.prepare(`${GAME_SQL} AND EXISTS (
    SELECT 1 FROM puzzle_attempts p WHERE p.game_id = g.id AND p.user_id = g.user_id ${dueClause}
  )`);
  const attempts = db.prepare(`SELECT p.game_id, p.ply, p.fen, p.solution_uci, p.solved, p.due_on, p.last_day,p.recall_stage,p.recall_line_json
    FROM puzzle_attempts p WHERE p.user_id = ? AND p.game_id = ? ${dueClause}`);
  let total = 0;
  let solved = 0;
  let due = 0;
  let scheduled=0;
  for (const game of games.iterate(userId, ...dateArgs) as Iterable<PuzzleCandidate>) {
    // A source-bound negative summary is sufficient to rule out current
    // eligible attempts in this game. Positive or unavailable summaries
    // still require replay and exact attempt identity checks below.
    if (personalAnalysisSummary(game,db)?.hasPuzzle === false) continue;
    const moves = admittedMoves(game);
    if (!moves) continue;
    for (const row of attempts.iterate(userId, game.game_id, ...dateArgs) as Iterable<AttemptRow>) {
      const move = moves[row.ply - 1];
      if (!move || !eligibleMove(move, game) || !samePuzzle(row, move) || !safePuzzleLine(move)) continue;
      total++;
      if (row.solved === 1) solved++;
      if(recall&&row.recall_stage!=null)scheduled++;
      if (recallDue(row,today,recall)) {
        due++;
        onDue?.(row,game,move);
      }
    }
  }
  return { total, solved, due,scheduled };
}

const FINISHED_GAME_SQL = `g.result IS NOT NULL AND g.result <> '*'`;
// The fresh queue scans at most this many admitted candidate games per HTTP
// turn. The due-review pass stays exact and takes priority before this scan.
const TRAIN_CANDIDATE_PAGE = 128;
type TrainScanAnchor={maxId:number;id:number;endTime:string|null;stamp:string};
/** Exact ordered metadata fingerprint, streamed without analysis blobs.
 * In particular, swapping two end dates cannot preserve a cursor stamp.
 * Attempts can change eligibility without bumping the game's epoch. */
function trainScanPopulation(owner:number){
  const hash=createHash('sha256');
  let maxId=0;
  for(const row of db.prepare('SELECT id,source_revision,analysis_epoch,end_time FROM games WHERE user_id=? ORDER BY id').iterate(owner) as Iterable<{id:number;source_revision:number;analysis_epoch:number;end_time:string|null}>){
    maxId=row.id;
    hash.update(JSON.stringify([row.id,row.source_revision,row.analysis_epoch,row.end_time])).update('\n');
  }
  hash.update('attempts\n');
  for(const row of db.prepare('SELECT game_id,ply,fen,solution_uci,solved,due_on,last_day,recall_stage,recall_line_json FROM puzzle_attempts WHERE user_id=? ORDER BY game_id,ply').iterate(owner)){
    hash.update(JSON.stringify(row)).update('\n');
  }
  return {maxId,stamp:hash.digest('hex').slice(0,24)};
}
function trainScanScope(owner:number,incarnation:string|undefined,day:string,excludeSolved:boolean,
  recall:boolean,skipped:Set<string>){
  return JSON.stringify([owner,incarnation??null,day,excludeSolved,recall,[...skipped].sort()]);
}
function trainScanSignature(scope:string,payload:string){
  return createHmac('sha256',config.sessionSecret).update('train-candidate-keyset-v1\0')
    .update(scope).update('\0').update(payload).digest('hex');
}
function makeTrainScanCursor(scope:string,anchor:TrainScanAnchor){
  const payload=Buffer.from(JSON.stringify([1,anchor.maxId,anchor.id,anchor.endTime,anchor.stamp])).toString('base64url');
  return payload+'.'+trainScanSignature(scope,payload);
}
function readTrainScanCursor(scope:string,value:string):TrainScanAnchor|null{
  if(value.length>512||!/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(value))return null;
  try{
    const [payload,mac]=value.split('.');
    if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(trainScanSignature(scope,payload),'hex')))return null;
    const bytes=Buffer.from(payload,'base64url');
    if(bytes.toString('base64url')!==payload)return null;
    const fields:unknown=JSON.parse(bytes.toString('utf8'));
    if(!Array.isArray(fields)||fields.length!==5||fields[0]!==1||
      !Number.isSafeInteger(fields[1])||fields[1]<1||
      !Number.isSafeInteger(fields[2])||fields[2]<1||fields[2]>fields[1]||
      (fields[3]!==null&&(typeof fields[3]!=='string'||fields[3].length>128))||
      typeof fields[4]!=='string'||!/^[a-f0-9]{24}$/.test(fields[4]))return null;
    return {maxId:fields[1],id:fields[2],endTime:fields[3],stamp:fields[4]};
  }catch{return null;}
}
function awaitingAnalysisCount(userId: number, admittedFromFullScan?: number): number {
  const row = db.prepare(`
    SELECT COUNT(*) AS n FROM games g
    WHERE g.user_id = ? AND g.user_color IN ('white', 'black')
      AND ${FINISHED_GAME_SQL}
  `).get(userId) as { n: number };
  // A completed unfiltered candidate traversal has already examined every
  // current evidence row in this same transaction. Do not read, decode and
  // hash the full analysis blobs a second time just to report coverage.
  if (admittedFromFullScan !== undefined) return Math.max(0, row.n - admittedFromFullScan);
  let admitted = 0;
  for (const game of db.prepare(`${GAME_SQL} AND ${FINISHED_GAME_SQL}`).iterate(userId) as Iterable<PuzzleCandidate>) {
    if (Number.isSafeInteger(game.current_analysis_epoch) && game.current_analysis_epoch >= game.analysis_generation &&
        personalAnalysisSummary(game,db)?.completeScores) admitted++;
  }
  return Math.max(0, row.n - admitted);
}

// GET /api/train/next — the next puzzle: one due for review first, else the
// newest one from your games you haven't tried yet.
//   ?exclude_solved=1     skip puzzles already done or not due yet (default 1)
//   ?game_id=N            only puzzles from this game
//   ?today=YYYY-MM-DD     the browser's calendar day
//   ?skip=game:ply,...     client-only unsaved skips for this single request
router.get('/next', (c) => {
  return db.transaction(()=>{
  const me = c.get('user');
  const calendar=studyCalendar(me.id);
  const today=calendar?.day??dayOf(c.req.query('today'));
  const recall=calendar?.recall_enabled??false;
  const excludeSolved = c.req.query('exclude_solved') !== '0';
  const owner=c.req.query('owner_id');
  if(owner!==undefined&&owner!==String(me.id))return c.json({error:'account_changed'},409);
  const gameIdQ = c.req.query('game_id');
  const filterGameId = gameIdQ===undefined ? null : Number(gameIdQ);
  const validId=(raw:string|undefined,zero=false)=>raw!==undefined&&/^(0|[1-9]\d*)$/.test(raw)&&Number.isSafeInteger(Number(raw))&&(zero||Number(raw)>0);
  if(gameIdQ!==undefined&&!validId(gameIdQ))return c.json({error:'invalid_input'},400);
  const plyQ=c.req.query('ply');
  const stamps=['source_revision','analysis_generation','analysis_epoch'].map(k=>c.req.query(k));
  const stamped=stamps.some(v=>v!==undefined);
  if((plyQ!==undefined&&(!validId(plyQ)||filterGameId===null))||
    (stamped&&(plyQ===undefined||!stamps.every((v,i)=>validId(v,i!==1)))))return c.json({error:'invalid_input'},400);
  if(plyQ!==undefined&&filterGameId!==null){
    // An explicit Review target must never silently fall back to another ply.
    // Admit and select inside one snapshot, before touching the normal queue.
    return db.transaction(()=>{
      const found=loadPuzzleMove(me.id,filterGameId,Number(plyQ));
      if(!found)return c.json({puzzle:null,due:0,target_status:'unavailable'});
      if(stamped&&!matchesSnapshot(found.game,{source_revision:Number(stamps[0]),analysis_generation:Number(stamps[1]),analysis_epoch:Number(stamps[2])}))
        return c.json({puzzle:null,due:0,target_status:'stale'});
      const before=db.prepare('SELECT game_id,ply,fen,solution_uci,solved,due_on,last_day,recall_stage,recall_line_json FROM puzzle_attempts WHERE user_id=? AND game_id=? AND ply=?').get(me.id,filterGameId,Number(plyQ)) as AttemptRow|undefined;
      const puzzle=toPuzzle(found.game,found.move,!!before&&samePuzzle(before,found.move)&&recallDue(before,today,recall),calendar);
      return c.json({puzzle,due:0,target_status:puzzle?'ready':'unavailable'});
    })();
  }
  const skipText = c.req.query('skip') ?? '';
  if (skipText.length > 4096) return c.json({ error: 'invalid_input' }, 400);
  const skipped = new Set<string>();
  if (skipText) {
    for (const key of skipText.split(',')) {
      const match = /^([1-9]\d*):([1-9]\d*)$/.exec(key);
      if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2]))
        || skipped.size >= 200) return c.json({ error: 'invalid_input' }, 400);
      skipped.add(key);
    }
  }
  const rawScanCursor=c.req.query('scan_cursor');
  if(rawScanCursor!==undefined&&(filterGameId!==null||
    new URL(c.req.url).searchParams.getAll('scan_cursor').length!==1))return c.json({error:'invalid_input'},400);
  const scanScope=trainScanScope(me.id,me.created_at,today,excludeSolved,recall,skipped);
  const previousScan=rawScanCursor===undefined?null:readTrainScanCursor(scanScope,rawScanCursor);
  if(rawScanCursor!==undefined&&!previousScan)return c.json({error:'invalid_cursor'},400);
  // Count and select due reviews in the same admitted, game-grouped pass.
  // Retain only the oldest eligible unskipped candidate, not the owner's
  // entire attempt history or a second list sorted in JavaScript. Resolve
  // equal due dates deterministically by game ID then ply.
  const selected: { value?: { row: AttemptRow; game: PuzzleCandidate; move: AnalyzedMove } } = {};
  const {due} = currentAttemptCoverage(me.id,today,true,(row,game,move)=>{
    if (!excludeSolved || filterGameId !== null || skipped.has(`${row.game_id}:${row.ply}`)) return;
    const prior=selected.value?.row;
    const order=prior ? (row.due_on??'').localeCompare(prior.due_on??'') : -1;
    if (!prior || order<0 || (order===0 && (row.game_id<prior.game_id || (row.game_id===prior.game_id && row.ply<prior.ply))))
      selected.value={row,game,move};
  },recall);
  if (selected.value) {
    const {game,move}=selected.value;
    const puzzle=toPuzzle(game,move,true,calendar);
    if(puzzle)return c.json({puzzle,due});
  }

  // Exact targeted games remain single-row reads. A source edit, rescore,
  // delete, import or timeline reorder between keyset pages must restart,
  // not silently conclude the old cursor exhausts the *current* library.
  const population=filterGameId===null?trainScanPopulation(me.id):null;
  if(previousScan&&population&&previousScan.stamp!==population.stamp)
    return c.json({error:'scan_changed'},409);
  // For a normal personal queue,
  // the high-water ID excludes later imports and the ordered keyset resumes
  // after the last *examined* game (including negative/invalid candidates).
  // Only a fully completed walk may report an exhausted queue.
  const maxId=previousScan?.maxId??population?.maxId??0;
  const params: (string|number)[] = [me.id];
  const where: string[]=[];
  if(filterGameId!==null){where.push('g.id=?');params.push(filterGameId);}
  else {
    where.push('g.id<=?');params.push(maxId);
    if(previousScan){
      if(previousScan.endTime===null){where.push('g.end_time IS NULL AND g.id<?');params.push(previousScan.id);}
      else {where.push('(g.end_time<? OR (g.end_time=? AND g.id<?) OR g.end_time IS NULL)');
        params.push(previousScan.endTime,previousScan.endTime,previousScan.id);}
    }
  }
  const candidates=db.prepare(`${GAME_SQL} ${where.map(part=>'AND '+part).join(' ')}
    ORDER BY g.end_time DESC,g.id DESC ${filterGameId===null?'LIMIT '+(TRAIN_CANDIDATE_PAGE+1):''}`);
  const findAttempt=db.prepare(`SELECT game_id, ply, fen, solution_uci, solved, due_on, last_day,recall_stage,recall_line_json
    FROM puzzle_attempts WHERE user_id=? AND game_id=? AND ply=?`);

  let admittedFinished=0,examined=0,moreCandidates=false;
  let lastExamined:TrainScanAnchor|null=null;
  for (const r of candidates.iterate(...params) as Iterable<PuzzleCandidate>) {
    if(filterGameId===null&&examined===TRAIN_CANDIDATE_PAGE){moreCandidates=true;break;}
    examined++;
    if(population)lastExamined={maxId,id:r.game_id,endTime:r.end_time,stamp:population.stamp};
    // Only an exact, admitted summary can rule out all personal puzzles in
    // this game. A positive hint still requires the full current replay.
    // Legacy, corrupt, changed and unsigned evidence follows admission;
    // neither a scan limit nor a stale summary can report false exhaustion.
    const summary = personalAnalysisSummary(r,db);
    if (filterGameId === null && r.result !== null && r.result !== '*' &&
        Number.isSafeInteger(r.current_analysis_epoch) && r.current_analysis_epoch >= r.analysis_generation &&
        summary?.completeScores) admittedFinished++;
    if(summary?.hasPuzzle===false)continue;
    const moves = admittedMoves(r);
    if (!moves) continue;
    for (const m of moves) {
      if (skipped.has(`${r.game_id}:${m.ply}`)) continue;
      if (!eligibleMove(m, r)) continue;
      const previous = findAttempt.get(me.id,r.game_id,m.ply) as AttemptRow|undefined;
      const before = previous && samePuzzle(previous, m) ? previous : null;
      if (excludeSolved && before && !recallDue(before,today,recall)) continue;
      const puzzle = toPuzzle(r, m, !!before && recallDue(before,today,recall),calendar);
      if (puzzle) return c.json({ puzzle, due });
    }
  }
  if(moreCandidates&&lastExamined){
    return c.json({puzzle:null,due,scan_incomplete:true,
      scan_cursor:makeTrainScanCursor(scanScope,lastExamined),scanned_games:examined});
  }
  // A completed continuation knows only the current page's admitted count;
  // never derive lifetime awaiting-analysis from this partial denominator.
  return c.json({puzzle:null,due,scan_incomplete:false,scan_cursor:null,
    awaiting_analysis:awaitingAnalysisCount(me.id,filterGameId===null&&previousScan===null?admittedFinished:undefined)});
  })();
});

const uciSchema = z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/i);

// The client must attest to the analysis it actually displayed. Game/ply
// alone is not sufficient: an open tab can outlive a source edit and a fresh
// analysis, and submitting its old result could mark a new puzzle learned.
const snapshotSchema = {
  source_revision: z.number().int().nonnegative(),
  analysis_generation: z.number().int().positive(),
  analysis_epoch: z.number().int().nonnegative().optional(),
  evidence_digest:z.string().regex(/^[a-f0-9]{64}$/).optional(),
};
function matchesSnapshot(game: PuzzleCandidate, snapshot: { source_revision: number; analysis_generation: number; analysis_epoch?: number; evidence_digest?:string }) {
  return game.source_revision === snapshot.source_revision
    && game.analysis_generation === snapshot.analysis_generation
    // Old clients can submit only if no intervening evidence mutation occurred
    // after the generation was written. A new client must echo the exact epoch.
    && game.current_analysis_epoch === (snapshot.analysis_epoch ?? snapshot.analysis_generation)
    && (snapshot.evidence_digest===undefined||evidenceDigest(game,true)===snapshot.evidence_digest);
}

// Compare exact raw evidence, not only the generation/revision or puzzle's
// first move. A direct repair/corruption can leave the stamps unchanged.
function sameEvidence(a: PuzzleCandidate, b: PuzzleCandidate): boolean {
  const { white: _aw, black: _ab, end_time: _at, ...before } = a;
  const { white: _bw, black: _bb, end_time: _bt, ...after } = b;
  return Object.keys(before).length === Object.keys(after).length
    && Object.entries(before).every(([key, value]) => {
      const other=after[key as keyof typeof after];
      return Buffer.isBuffer(value) ? Buffer.isBuffer(other)&&value.equals(other) : Object.is(value,other);
    });
}

// POST /api/train/attempt — the first try at a puzzle: solved or not. The
// page checks the moves itself (it has the line); a second go the same day is
// practice and isn't sent.
const attemptSchema = z.object({
  game_id: z.number().int().positive(),
  ply: z.number().int().positive(),
  ...snapshotSchema,
  solved: z.boolean(),
  attempted_uci: uciSchema.optional(),
  today: z.string().max(10).optional(),
  study_day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  study_offer:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  owner_id: z.number().int().positive().safe().optional(),
  operation_id: z.string().uuid().optional(),
  played_line: z.array(uciSchema).min(1).max(5).optional(),
  alternative_receipt:z.string().max(4096).optional(),
  first_failure:z.object({kind:z.enum(['move','hint','reveal']),step:z.number().int().min(0).max(4),prefix:z.array(uciSchema).max(4)}).strict().optional(),
});

// A read cannot award practice credit or reconstruct a lost signed command.
// Only already committed, versioned receipts are eligible. Project no private
// position, move line, signed offer, hash, or failure context into history.
const personalReceiptQuery=z.object({
  owner_id:z.coerce.number().int().positive().safe(),
  account_created_at:z.string().min(1).max(128),
  operation_id:z.string().uuid().optional(),
  request_hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
type PersonalReceiptRow={operation_id:string;request_hash:string;game_id:number;ply:number;study_day:string;reported_solved:number;verification:string;alternative_kind:string|null;counted:number;done:number;created_at:string;due_on:string|null;first_failure_kind:string|null;first_failure_json:string|null;failure_oversize:number};
const personalReceiptColumns=`operation_id,request_hash,game_id,ply,study_day,reported_solved,verification,alternative_kind,counted,done,created_at,due_on,first_failure_kind,
  CASE WHEN length(CAST(first_failure_json AS BLOB))<=1024 THEN first_failure_json ELSE NULL END AS first_failure_json,
  CASE WHEN length(CAST(first_failure_json AS BLOB))>1024 THEN 1 ELSE 0 END AS failure_oversize`;
const storedFailure=z.object({kind:z.enum(['move','hint','reveal']),step:z.number().int().min(0).max(4),prefix:z.array(uciSchema).max(4),move_legal:z.boolean().optional()}).strict();
function parsePersonalFailure(row:PersonalReceiptRow){
  if(row.failure_oversize)return undefined;
  if(row.first_failure_json===null)return row.first_failure_kind===null?null:undefined;
  try{
    const parsed=storedFailure.safeParse(JSON.parse(row.first_failure_json));
    if(!parsed.success)return undefined;
    const f=parsed.data;
    return f.kind===row.first_failure_kind&&f.step===f.prefix.length&&
      (f.kind==='move')===(typeof f.move_legal==='boolean')&&row.reported_solved===0&&row.verification==='self_reported'&&row.alternative_kind===null?f:undefined;
  }catch{return undefined;}
}
function personalReceipt(row:PersonalReceiptRow){
  if(!receiptOperationPattern.test(row.operation_id)||! /^[a-f0-9]{64}$/.test(row.request_hash)||
    !Number.isSafeInteger(row.game_id)||row.game_id<1||!Number.isSafeInteger(row.ply)||row.ply<1||!validReceiptDay(row.study_day)||!validReceiptTimestamp(row.created_at)||
    (row.due_on!==null&&!validReceiptDay(row.due_on))||!['canonical_line','self_reported'].includes(row.verification)||
    (row.alternative_kind!==null&&!['terminal_mate','terminal_draw','engine_estimate'].includes(row.alternative_kind))||
    ![row.reported_solved,row.counted,row.done].every(v=>v===0||v===1)||
    ((row.verification==='canonical_line'||row.alternative_kind!==null)&&row.reported_solved!==1)||
    (row.alternative_kind!==null&&row.verification!=='self_reported')||parsePersonalFailure(row)===undefined)return null;
  return {operation_id:row.operation_id,game_id:row.game_id,ply:row.ply,study_day:row.study_day,
    reported_solved:!!row.reported_solved,verification:row.alternative_kind?'verified_alternative':row.verification,
    counted:!!row.counted,done:!!row.done,recorded_at:row.created_at};
}
router.get('/receipts',c=>{
  c.header('Cache-Control','private, no-store');
  const query=personalReceiptQuery.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if(!query.success)return c.json({error:'invalid_input'},400);
  const me=c.get('user'),{owner_id,account_created_at,operation_id,request_hash}=query.data;
  if(owner_id!==me.id||account_created_at!==me.created_at)return c.json({error:'account_changed'},409);
  if((operation_id===undefined)!==(request_hash===undefined))return c.json({error:'invalid_input'},400);
  return db.transaction(()=>{
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'unauthorized'},401);
    if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(me.id,me.created_at))return c.json({error:'account_changed'},409);
    if(operation_id){
      const row=db.prepare(`SELECT ${personalReceiptColumns} FROM personal_practice_events WHERE user_id=? AND operation_id=?`).get(me.id,operation_id) as PersonalReceiptRow|undefined;
      if(!row)return c.json({state:'not_found'},404);
      if(row.request_hash!==request_hash)return c.json({state:'payload_mismatch'},409);
      const receipt=personalReceipt(row);
      return receipt?c.json({state:'confirmed',receipt}):c.json({state:'invalid_receipt'},422);
    }
    const rows=db.prepare(`SELECT ${personalReceiptColumns} FROM personal_practice_events WHERE user_id=? AND operation_id IS NOT NULL AND request_hash IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 20`).all(me.id) as PersonalReceiptRow[];
    return c.json({receipts:rows.map(personalReceipt).filter(r=>r!==null),limit:20});
  })();
});

router.post('/attempt', async (c) => {
  const me = c.get('user');
  const parsed = attemptSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { game_id, ply, solved, attempted_uci } = parsed.data;

  const {owner_id,operation_id,played_line,first_failure}=parsed.data;
  if(owner_id!==undefined&&owner_id!==me.id)return c.json({error:'account_changed'},409);
  if(operation_id!==undefined&&owner_id===undefined)return c.json({error:'invalid_input'},400);
  if(first_failure&&(!operation_id||solved||played_line!==undefined||parsed.data.alternative_receipt!==undefined||
    (first_failure.kind==='move')!==(attempted_uci!==undefined)))return c.json({error:'invalid_first_failure'},400);
  const requestHash=createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex');

  // Acquire the write lock before reading the source/attempt. No other
  // connection can change the validated evidence before this write commits.
  return db.transaction(() => {
    const cookie=c.get('authenticatedCookie');
    if(!cookie||!sessionBelongsTo(cookie,me.id))return c.json({error:'analysis_session_revoked'},403);
    if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(me.id,me.created_at))return c.json({error:'account_changed'},409);
    if(operation_id){
      const receipt=db.prepare(`SELECT ${personalReceiptColumns} FROM personal_practice_events WHERE user_id=? AND operation_id=?`).get(me.id,operation_id) as PersonalReceiptRow|undefined;
      if(receipt){
        if(receipt.request_hash!==requestHash)return c.json({error:'operation_conflict'},409);
        const summary=personalReceipt(receipt),failure=parsePersonalFailure(receipt);
        if(!summary||summary.game_id!==game_id||summary.ply!==ply||summary.reported_solved!==solved||
          (parsed.data.study_day!==undefined&&summary.study_day!==parsed.data.study_day)||
          (parsed.data.today!==undefined&&parsed.data.study_day===undefined&&validReceiptDay(parsed.data.today)&&summary.study_day!==parsed.data.today)||
          (!!parsed.data.alternative_receipt)!==(receipt.alternative_kind!==null)||
          (played_line!==undefined&&!parsed.data.alternative_receipt&&receipt.verification!=='canonical_line')||
          (!!first_failure)!==!!failure||(first_failure&&failure&&(failure.kind!==first_failure.kind||failure.step!==first_failure.step||
            JSON.stringify(failure.prefix)!==JSON.stringify(first_failure.prefix.map(u=>u.toLowerCase())))))return c.json({error:'invalid_receipt'},422);
        return c.json({counted:summary.counted,done:summary.done,due_on:receipt.due_on,verification:summary.verification,completion_scope:receipt.alternative_kind?'position_solved':receipt.verification==='canonical_line'?'canonical_line_completed':'unverified',...(receipt.alternative_kind?{alternative_kind:receipt.alternative_kind}:{}),...(failure?{first_failure:failure}:{}),operation_id});
      }
    }
    const found = loadPuzzleMove(me.id, game_id, ply);
    if (!found) return c.json({ error: 'not_found' }, 404);
    const { game, move } = found;
    if (!matchesSnapshot(game, parsed.data)) return c.json({ error: 'stale_puzzle' }, 409);
    const calendar=studyCalendar(me.id);
    // A configured calendar requires the actual offered day and evidence.
    // An old tab opened before configuration cannot be silently credited to
    // a new day or use a pre-change recall policy. Committed receipts above
    // remain replayable after settings changes or reanalysis.
    const binding=practiceStudyBinding(me.id,ply,parsed.data,calendar);
    if(!binding)return c.json({error:'study_day_stale'},409);
    const today=binding.day;
    // A canonical replay is checked against the admitted current line. This
    // proves only the submitted sequence, not unaided human recall.
    const canonical=safePuzzleLine(move)!.uci;
    // Context is a reported first failure, not proof of an engine verdict or
    // unaided play. Check the exact admitted prefix, then derive move legality.
    let failureContext:(NonNullable<typeof first_failure>&{move_legal?:boolean})|null=null;
    if(first_failure){
      const {kind,step}=first_failure;
      const prefix=first_failure.prefix.map(u=>u.toLowerCase());
      if(step>=canonical.length||prefix.length!==step||prefix.some((u,i)=>u!==canonical[i]))
        return c.json({error:'invalid_first_failure'},400);
      failureContext={kind,step,prefix};
      if(kind==='move'){
        const uci=attempted_uci!.toLowerCase(),want=canonical[step]!;
        if(step%2!==0||uci===want||(want.endsWith('q')&&uci===want.slice(0,4)))
          return c.json({error:'invalid_first_failure'},400);
        const fen=positionAfter(move.fen_before,canonical,step);
        if(!fen)return c.json({error:'invalid_first_failure'},400);
        try{
          new Chess(fen).move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci.slice(4)||undefined});
          failureContext.move_legal=true;
        }catch{failureContext.move_legal=false;}
      }
    }
    let alternative:AlternativeEvidence|null=null;
    if(parsed.data.alternative_receipt){
      const proof=readAlternative(parsed.data.alternative_receipt);
      const digest=evidenceDigest(game,true);
      if(!proof||!digest||!solved||!operation_id||!played_line||proof.owner_id!==me.id||proof.game_id!==game_id||proof.ply!==ply||proof.operation_id!==operation_id||proof.source_digest!==digest||proof.study_day!==binding.day||proof.study_calendar_revision!==binding.revision||JSON.stringify(proof.line)!==JSON.stringify(played_line.map(u=>u.toLowerCase()))||proof.line.at(-1)!==attempted_uci?.toLowerCase()||
        (proof.result_fen!==undefined&&positionAfter(move.fen_before,proof.line,proof.line.length)!==proof.result_fen))return c.json({error:'invalid_alternative_receipt'},409);
      alternative=proof;
    }
    const verified=!alternative&&played_line!==undefined&&solved&&played_line.length===canonical.length&&played_line.every((u,i)=>u.toLowerCase()===canonical[i]);
    if(played_line!==undefined&&!verified&&!alternative)return c.json({error:'invalid_practice_line'},400);
    const verification=verified?'canonical_line':'self_reported';

    const before = db.prepare(`
      SELECT game_id, ply, fen, solution_uci, solved, due_on, last_day,recall_stage,recall_line_json FROM puzzle_attempts WHERE user_id = ? AND game_id = ? AND ply = ?
    `).get(me.id, game_id, ply) as AttemptRow | undefined;
    // Preserve current queue semantics: a different position/answer is a
    // fresh exercise, even if it appeared in an older game revision. The
    // immutable ledger retains that older learning credit separately.
    const previous=before&&samePuzzle(before,move)?before:null;
    if(before?.last_day&&before.last_day>today)return c.json({error:'study_day_before_last_attempt'},409);
    const next = afterRecallTry(previous??null,solved,verified||alternative?.kind==='terminal_mate'||alternative?.kind==='terminal_draw',today,calendar?.recall_enabled??false);
    const recallLine=next.recall_stage!=null?JSON.stringify(canonical):null;

    if(before&&(!previous||next.counts)){
      db.prepare(`INSERT INTO personal_practice_legacy_snapshots(original_attempt_id,user_id,game_id,ply,fen,solution_uci,attempted_uci,solved,due_on,last_day,created_at)
        SELECT p.id,p.user_id,p.game_id,p.ply,p.fen,p.solution_uci,p.attempted_uci,p.solved,p.due_on,p.last_day,p.created_at FROM puzzle_attempts p
        WHERE p.user_id=? AND p.game_id=? AND p.ply=? AND NOT EXISTS (
          SELECT 1 FROM personal_practice_events e WHERE e.user_id=p.user_id AND e.game_id=p.game_id AND e.ply=p.ply
            AND e.counted=1 AND e.fen=p.fen AND e.solution_uci=p.solution_uci AND e.done=p.solved AND e.study_day IS p.last_day AND e.created_at=p.created_at
        ) ON CONFLICT(user_id,original_attempt_id,fen,solution_uci,created_at,solved) DO NOTHING`).run(me.id,game_id,ply);
    }

    const queueAttemptedUci=first_failure&&first_failure.step>0?null:attempted_uci?.toLowerCase()??null;
    if (!before) {
      db.prepare(`
        INSERT INTO puzzle_attempts (user_id, game_id, ply, fen, solution_uci, attempted_uci, solved, due_on, last_day,recall_stage,recall_line_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(me.id, game_id, ply, move.fen_before, move.best_move_uci!.toLowerCase(), queueAttemptedUci, next.solved, next.due_on, next.last_day,next.recall_stage??null,recallLine);
    } else if (!samePuzzle(before,move)) {
      // Switch the current queue projection; the event ledger retains the
      // old state without reviving it in the new exercise.
      db.prepare(`
        UPDATE puzzle_attempts
        SET fen = ?, solution_uci = ?, attempted_uci = ?, solved = ?, due_on = ?,
            last_day = ?, recall_stage=?, recall_line_json=?, created_at = datetime('now')
        WHERE user_id = ? AND game_id = ? AND ply = ?
      `).run(move.fen_before, move.best_move_uci!.toLowerCase(), queueAttemptedUci,
        next.solved, next.due_on, next.last_day,next.recall_stage??null,recallLine, me.id, game_id, ply);
    } else if (next.counts) {
      db.prepare(`
        UPDATE puzzle_attempts SET solved = ?, due_on = ?, last_day = ?, attempted_uci = ?, recall_stage=?, recall_line_json=?, created_at = datetime('now')
        WHERE user_id = ? AND game_id = ? AND ply = ?
      `).run(next.solved, next.due_on, next.last_day, queueAttemptedUci,next.recall_stage??null,recallLine, me.id, game_id, ply);
    }

    if(next.counts||operation_id){
      db.prepare(`INSERT INTO personal_practice_events(user_id,game_id,ply,source_revision,analysis_generation,analysis_epoch,fen,solution_uci,attempted_uci,study_day,played_line_json,reported_solved,verification,counted,done,due_on,operation_id,request_hash,alternative_kind,alternative_evidence_json,event_version,recall_stage,expected_line_json,evidence_digest,study_calendar_revision,first_failure_kind,first_failure_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(me.id,game_id,ply,game.source_revision,game.analysis_generation,game.current_analysis_epoch,move.fen_before,move.best_move_uci!.toLowerCase(),attempted_uci?.toLowerCase()??null,today,alternative?JSON.stringify(alternative.line):verified?JSON.stringify(canonical):null,Number(solved),verification,Number(next.counts),next.solved,next.due_on,operation_id??null,operation_id?requestHash:null,alternative?.kind??null,alternative?JSON.stringify(alternative):null,failureContext?4:next.recall_stage!=null?3:alternative?2:1,next.recall_stage??null,JSON.stringify(canonical),evidenceDigest(game,true),calendar?.revision??null,failureContext?.kind??null,failureContext?JSON.stringify(failureContext):null);
    }
    return c.json({ counted: next.counts, done: next.solved === 1, due_on: next.due_on, ...(operation_id?{verification:alternative?'verified_alternative':verification,completion_scope:alternative?'position_solved':verified?'canonical_line_completed':'unverified',...(alternative?{alternative_kind:alternative.kind}:{}),...(failureContext?{first_failure:failureContext}:{}),operation_id}:{}) });
  }).immediate();
});

// POST /api/train/check — is a move that isn't the line's just as good? The
// engine compares the position after it with the position after the line's
// move; within ALT_MAX_DROP win-chance points (Patzer calls that "excellent")
// it counts as solved, so nobody is told a good move is wrong. Your own move
// from the game never counts.
const ALT_MAX_DROP = 2;
const CHECK_DEPTH = 14;
const checkInflight = new Set<number>();

const checkSchema = z.object({
  game_id: z.number().int().positive(),
  ply: z.number().int().positive(),
  ...snapshotSchema,
  step: z.number().int().min(0).max(8),
  uci: uciSchema,
  owner_id: z.number().int().positive().safe().optional(),
  operation_id:z.string().uuid().optional(),
  today:z.string().max(10).optional(),
  study_day:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  study_offer:z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

router.post('/check', async (c) => {
  const me = c.get('user');
  const guard=browserWorkGuard(c,me.id);
  const parsed = checkSchema.safeParse(await c.req.json().catch(() => ({})));
  if(!guard.check())return c.json({error:'analysis_session_revoked'},403);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  if(parsed.data.owner_id!==undefined&&parsed.data.owner_id!==me.id)return c.json({error:'account_changed'},409);
  if(parsed.data.operation_id!==undefined&&(parsed.data.owner_id===undefined||parsed.data.analysis_epoch===undefined))return c.json({error:'invalid_input'},400);
  const { game_id, ply, step } = parsed.data;
  const uci = parsed.data.uci.toLowerCase();

  const {found,binding}=db.transaction(()=>({found:loadPuzzleMove(me.id,game_id,ply),binding:practiceStudyBinding(me.id,ply,parsed.data,studyCalendar(me.id))}))();
  if (!found) return c.json({ error: 'not_found' }, 404);
  const { game, move } = found;
  if (!matchesSnapshot(game, parsed.data)) return c.json({ error: 'stale_puzzle' }, 409);
  if(!binding)return c.json({error:'study_day_stale'},409);
  const offeredStudy=binding;
  const sameBinding=()=>{
    const current=practiceStudyBinding(me.id,ply,parsed.data,studyCalendar(me.id));
    return current!==null&&current.day===binding.day&&current.revision===binding.revision;
  };
  const line = puzzleLine(move.fen_before, move.best_move_uci!, move.best_pv ?? []).uci;
  if (step % 2 !== 0 || step >= line.length) return c.json({ error: 'invalid_input' }, 400);

  const fen = positionAfter(move.fen_before, line, step);
  if (!fen) return c.json({ error: 'not_found' }, 404);
  const expected = line[step]!;
  if (uci === expected || (expected.length === 5 && uci === expected.slice(0, 4) && expected.endsWith('q'))) return c.json({ ok: true });
  if (step === 0 && uci === move.uci.toLowerCase()) return c.json({ ok: false });

  const after = (u: string): Chess | null => {
    const chess = new Chess(fen);
    try {
      chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4, 5) || undefined });
      return chess;
    } catch {
      return null;
    }
  };
  const alt = after(uci);
  const want = after(expected);
  if (!want) return c.json({ ok: null, engine: false, error: 'evaluation_unavailable' });
  if (!alt) return c.json({ ok: false });
  const alternativeFen=alt.fen();
  function accepted(kind:AlternativeKind,observed?:{expected_cp:number|null;alternate_cp:number|null;expected_mate:number|null;alternate_mate:number|null}){
    if(!parsed.success||!parsed.data.operation_id)return c.json({ok:true});
    // The exact source and original authorization are checked again within
    // one read snapshot before minting a receipt for the accepted branch.
    return db.transaction(()=>{
      if(!guard.check())return c.json({error:'analysis_session_revoked'},403);
      const current=loadPuzzleMove(me.id,game_id,ply);
      if(!current||!matchesSnapshot(current.game,parsed.data)||!sameEvidence(game,current.game))return c.json({error:'stale_puzzle'},409);
      if(!sameBinding())return c.json({error:'study_day_stale'},409);
      const digest=evidenceDigest(current.game,true);
      if(!digest)return c.json({ok:null,engine:false,error:'evaluation_unavailable'});
      const proof:AlternativeEvidence={kind,owner_id:me.id,game_id,ply,operation_id:parsed.data.operation_id!,source_digest:digest,study_day:offeredStudy.day,study_calendar_revision:offeredStudy.revision,line:[...line.slice(0,step),uci],result_fen:alternativeFen,depth:kind==='engine_estimate'?CHECK_DEPTH:null,expected_cp:null,alternate_cp:null,expected_mate:null,alternate_mate:null,...observed};
      if(positionAfter(move.fen_before,proof.line,proof.line.length)!==proof.result_fen)return c.json({ok:null,engine:false,error:'evaluation_unavailable'});
      return c.json({ok:true,completion_scope:'position_solved',result_fen:proof.result_fen,operation_id:proof.operation_id,alternative_kind:kind,alternative_receipt:signAlternative(proof)});
    })();
  }
  if (alt.isCheckmate()) return accepted('terminal_mate');
  if (want.isCheckmate()) return c.json({ ok: false });
  const terminalDraw=(board:Chess)=>board.isStalemate()||board.isInsufficientMaterial()||Number(board.fen().split(' ')[4])>=150;
  if(terminalDraw(want)&&terminalDraw(alt))return accepted('terminal_draw');

  if (checkInflight.has(me.id)) return c.json({ error: 'already_analyzing' }, 429);
  checkInflight.add(me.id);
  let verdict: boolean | null = null;
  let observed:{expected_cp:number|null;alternate_cp:number|null;expected_mate:number|null;alternate_mate:number|null}|undefined;
  try {
    guard.start();
    verdict=await runOwnerAnalysis(db.name,me.id,async()=>{
      let engine: AnalysisEngine | undefined;
      let stop: (()=>void)|undefined;
      const signal=guard.signal;
      guard.assert();
      const fresh=loadPuzzleMove(me.id,game_id,ply);
      if(!fresh||!matchesSnapshot(fresh.game,parsed.data)||!sameEvidence(game,fresh.game))throw Error('stale_puzzle');
      if(!sameBinding())throw Error('study_day_stale');
      try{
        const mover = new Chess(fen).turn();
        // Win chance for the side that moved, from the engine's view of the
        // position after the move (where the other side is to move).
        const winFor = async (chess: Chess) => {
          // Board-proven terminal results need no engine evidence. Mate zero
          // from an engine in a nonterminal position is not a valid score.
          if (chess.isCheckmate()) return {wp:100,cp:null,mate:0};
          if (terminalDraw(chess)) return {wp:50,cp:0,mate:null};
          signal.throwIfAborted();
          if (!engine) {
            engine = createAnalysisEngine();
            stop=stopEngineOnAbort(signal,engine);
            signal.throwIfAborted();
            await engine.start();
            await engine.setOption('Threads', '2');
            await engine.setOption('Hash', '64');
          }
          const e = await engine.evaluateMulti(chess.fen(), CHECK_DEPTH, 1);
          signal.throwIfAborted();
          const valid = e && validRawScore(e);
          if (!valid) throw new Error('evaluation_unavailable');
          const white = normalizeEval(e.cp, e.mate, chess.turn());
          const sign=mover===chess.turn()?1:-1;
          return {wp:cpToWinPct(mover === 'w' ? white : -white),cp:e.cp===null?null:sign*e.cp,mate:e.mate===null?null:sign*e.mate};
        };
        const wantWin = await winFor(want);
        const altWin = await winFor(alt);
        observed={expected_cp:wantWin.cp,alternate_cp:altWin.cp,expected_mate:wantWin.mate,alternate_mate:altWin.mate};
        const withinTolerance=wantWin.wp-altWin.wp<ALT_MAX_DROP;
        // A clearly inferior estimate is still a negative result. A saturated
        // estimate within tolerance cannot establish preservation of a mate.
        if(withinTolerance&&wantWin.mate!==null&&wantWin.mate>0&&altWin.mate===null)return null;
        return withinTolerance;
      } finally {
        stop?.();
        await engine?.quit();
      }
    },guard.signal);
  } catch {
    // Missing evidence is neither a successful nor a failed attempt.
  } finally {
    guard.close();
    checkInflight.delete(me.id);
  }
  // Check after the last awaited operation, including engine shutdown.
  if(!guard.check())return c.json({error:'analysis_session_revoked'},403);
  if(guard.signal.aborted)return c.json({ok:null,engine:false,error:'evaluation_unavailable'});
  const current = loadPuzzleMove(me.id, game_id, ply);
  if (!current || !matchesSnapshot(current.game, parsed.data) || !sameEvidence(game, current.game))
    return c.json({ error: 'stale_puzzle' }, 409);
  if(!sameBinding())return c.json({error:'study_day_stale'},409);
  return verdict === null
    ? c.json({ ok: null, engine: false, error: 'evaluation_unavailable' })
    : verdict?accepted('engine_estimate',observed):c.json({ ok: false });
});

export function personalPracticeStats(userId:number,today:string) {
  return db.transaction(()=>{
  const stats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN solved = 1 THEN 1 ELSE 0 END) AS solved,
      SUM(CASE WHEN solved = 0 THEN 1 ELSE 0 END) AS failed
    FROM puzzle_attempts WHERE user_id = ?
  `).get(userId) as { total: number; solved: number; failed: number };
  const current = currentAttemptCoverage(userId, today);
  const events=personalPracticeEventCounts(userId).events;
  const legacy=db.prepare('SELECT COUNT(*) AS total FROM personal_practice_legacy_snapshots WHERE user_id=?').get(userId) as {total:number};
  // Recent attempt stream
  const recent = db.prepare(`
    SELECT game_id, ply, solved, attempted_uci, solution_uci, created_at
    FROM puzzle_attempts
    WHERE user_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(userId);
  return {
    total: stats.total ?? 0,
    solved: stats.solved ?? 0,
    failed: stats.failed ?? 0,
    accuracy: stats.total > 0 ? Math.round(((stats.solved ?? 0) / stats.total) * 100) : 0,
    // Keep historical attempts intact; these fields describe practice whose
    // position still exists in the current game's analysis.
    current_total: current.total,
    current_solved: current.solved ?? 0,
    current_accuracy: current.total > 0 ? Math.round(((current.solved ?? 0) / current.total) * 100) : null,
    outdated_attempts: (stats.total ?? 0) - current.total,
    due: current.due,
    recall_scheduled:current.scheduled,
    practice_events:events,
    legacy_practice_snapshots:legacy.total,
    recent,
  };
  })();
}
router.get('/stats',c=>c.json(personalPracticeStats(c.get('user').id,todayOf(c.get('user').id,c.req.query('today')))));

export default router;
