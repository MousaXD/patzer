// Tactic puzzles — the "Puzzles" tab of the Train page. Unlike the Tactic
// Trainer (puzzles from your own mistakes, routes/train.ts) these are puzzles
// from the Lichess puzzle database (CC0) that ship with Patzer: a few thousand
// popular, often-played ones spread over the whole rating range
// (chess/tacticsSet.json, made by scripts/build-tactics-set.mjs — see there).
//
// Each profile has a puzzle rating (Glicko-1, the same maths as the game
// ratings). A puzzle counts as a game against its own Lichess rating; only the
// first try at a puzzle is rated, and the next puzzle is picked close to your
// rating from the ones you haven't tried yet.

import { db } from '../db.js';
import { Chess } from 'chess.js';
import { createHash } from 'node:crypto';
import {z} from 'zod';
import {validReceiptDay,validReceiptTimestamp,receiptOperationPattern} from './receiptValidation.js';
import { studyCalendar,studyTimezone,studyDay,studyCutoff,previousStudyDay,studyOffer,validStudyOffer } from './studyCalendar.js';
import { afterRecallTry,type RecallState } from './gamePuzzles.js';
export { studyTimezone,studyDay,studyCutoff } from './studyCalendar.js';
import { GLICKO_DEFAULTS, PROVISIONAL_RD_THRESHOLD, inflateRd, updateGlicko } from './glicko.js';
import TACTICS_SET from './tacticsSet.json' with { type: 'json' };

export interface TacticsPuzzle {
  id: string;
  /** Position before the opponent's move that sets the puzzle up. */
  fen: string;
  /** UCI: the opponent's move first, then yours and theirs in turn — the
   *  line ends with your move. */
  moves: string[];
  rating: number;
  themes: string[];
}

/** The theme filters the page offers, each a set of Lichess theme tags. */
export const THEME_FILTERS: Record<string, string[]> = {
  mate: ['mate'],
  fork: ['fork'],
  pin: ['pin', 'skewer'],
  discovered: ['discoveredAttack', 'doubleCheck'],
  sacrifice: ['sacrifice'],
  hanging: ['hangingPiece', 'trappedPiece'],
  defence: ['defensiveMove'],
  endgame: ['endgame'],
};

/** A puzzle's rating is well known after thousands of plays. */
const PUZZLE_RD = 80;

let cache: TacticsPuzzle[] | null = null;

/** Every puzzle, sorted by rating (parsed once, on first use). */
export function allPuzzles(): TacticsPuzzle[] {
  if (cache) return cache;
  cache = TACTICS_SET.puzzles.map((line) => {
    const [id, fen, moves, rating, themes] = line.split('|');
    return { id: id!, fen: fen!, moves: moves!.split(' '), rating: Number(rating), themes: themes ? themes.split(' ') : [] };
  }).sort((a, b) => a.rating - b.rating);
  return cache;
}

let catalogById:Map<string,TacticsPuzzle>|null=null;
function puzzleById(id: string): TacticsPuzzle | undefined {
  catalogById??=new Map(allPuzzles().map(p=>[p.id,p]));
  return catalogById.get(id);
}

interface RatingRow { rating: number; rd: number; best: number; updated_at: string }

/** Your puzzle rating, with the rating deviation grown for the days you
 *  didn't solve puzzles (like the game ratings). */
export function ratingOf(userId: number, now = Date.now()): { rating: number; rd: number; best: number } {
  const row = db.prepare('SELECT rating, rd, best, updated_at FROM tactics_ratings WHERE user_id = ?').get(userId) as RatingRow | undefined;
  if (!row) return { rating: GLICKO_DEFAULTS.rating, rd: GLICKO_DEFAULTS.rd, best: GLICKO_DEFAULTS.rating };
  const days = (now - Date.parse(`${row.updated_at.replace(' ', 'T')}Z`)) / 86_400_000;
  return { rating: row.rating, rd: inflateRd(row.rd, Math.floor(days)), best: row.best };
}

/** The next puzzle for you: one you haven't tried, as close to your rating as
 *  possible (a random one of those within the smallest window that has any),
 *  optionally only of one theme. `skip` omits locally abandoned unsaved
 *  puzzles for this request only. Null once every eligible one is excluded. */
export function nextPuzzle(userId: number, theme: string | null, rng = Math.random, skip: ReadonlySet<string> = new Set()): TacticsPuzzle | null {
  const tried = new Set((db.prepare('SELECT puzzle_id FROM tactics_attempts WHERE user_id = ?').all(userId) as { puzzle_id: string }[])
    .map((r) => r.puzzle_id));
  const tags = theme ? THEME_FILTERS[theme] : null;
  const pool = allPuzzles().filter((p) => !tried.has(p.id) && !skip.has(p.id)
    && (!tags || p.themes.some((t) => tags.includes(t))));
  if (pool.length === 0) return null;
  const { rating } = ratingOf(userId);
  for (let window = 75; ; window *= 2) {
    const near = pool.filter((p) => Math.abs(p.rating - rating) <= window);
    if (near.length > 0) return near[Math.floor(rng() * near.length)]!;
  }
}

// ---- The puzzle of the day ----
//
// One puzzle a day on the Home card, near your rating, and a streak: the days
// in a row you did it. Deliberately plain — a counter, no badges.
//
// The pick must not move during the day, so it only looks at what was true
// before the day began: your rating after your last puzzle before today, and
// the puzzles you had tried by then. Among those the same window search as
// `nextPuzzle`, but the "random" choice comes from the date.

/** A small deterministic generator (mulberry32) seeded from a string. */
function seeded(seed: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The calendar day before `day` (YYYY-MM-DD). */
export function dayBefore(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** Your puzzle of the day for `day` (the browser's calendar day). Null only
 *  when you have tried every puzzle in the set. */
type DailyAssignment={puzzle_json:string|null;timezone:string};
function assignment(userId:number,day:string):DailyAssignment|undefined {
  return db.prepare('SELECT puzzle_json,timezone FROM tactics_daily_assignments WHERE user_id=? AND day=?').get(userId,day) as DailyAssignment|undefined;
}
export function dailyPuzzle(userId: number, day: string, timezone='UTC'): TacticsPuzzle | null {
  return db.transaction(()=>{
  const existing=assignment(userId,day);
  if(existing)return existing.puzzle_json?JSON.parse(existing.puzzle_json) as TacticsPuzzle:null;
  const done = db.prepare('SELECT puzzle_id FROM tactics_attempts WHERE user_id = ? AND daily_on = ?').get(userId, day) as { puzzle_id: string } | undefined;
  const calendar=studyCalendar(userId);
  const cutoff=calendar?.day===day&&calendar.timezone===timezone?calendar.cutoff_utc:studyCutoff(day,timezone);
  const before = (db.prepare('SELECT puzzle_id, rating_after FROM tactics_attempts WHERE user_id = ? AND datetime(created_at) < datetime(?) ORDER BY datetime(created_at) DESC, rowid DESC')
    .all(userId, cutoff) as { puzzle_id: string; rating_after: number }[]);
  const tried = new Set(before.map((r) => r.puzzle_id));
  const rating = before[0]?.rating_after ?? GLICKO_DEFAULTS.rating;
  const pool = allPuzzles().filter((p) => !tried.has(p.id));
  let selected:TacticsPuzzle|null=done?(puzzleById(done.puzzle_id)??null):null;
  const rng = seeded(day);
  if(!done&&pool.length)for (let window = 75; ; window *= 2) {
    const near = pool.filter((p) => Math.abs(p.rating - rating) <= window);
    if (near.length > 0) {selected=near[Math.floor(rng() * near.length)]!;break;}
  }
  db.prepare('INSERT INTO tactics_daily_assignments(user_id,day,timezone,cutoff_utc,selection_rating,eligible_count,puzzle_json) VALUES(?,?,?,?,?,?,?)').run(userId,day,timezone,cutoff,rating,pool.length,selected?JSON.stringify(selected):null);
  return selected;
  }).immediate();
}

/** How you did today's puzzle, or null while it's still to do. */
export function dailyDone(userId: number, day: string): { solved: boolean } | null {
  const completion=db.prepare('SELECT solved FROM tactics_daily_completions WHERE user_id=? AND day=?').get(userId,day) as {solved:number}|undefined;
  if(completion)return {solved:completion.solved===1};
  const row = db.prepare('SELECT solved FROM tactics_attempts WHERE user_id = ? AND daily_on = ?').get(userId, day) as { solved: number } | undefined;
  return row ? { solved: row.solved === 1 } : null;
}

/** Days in a row you did the puzzle of the day, up to `day` — or up to
 *  yesterday while today's is still open, so the morning doesn't read 0. */
export function dailyStreak(userId: number, day: string): number {
  const days = new Set((db.prepare('SELECT daily_on FROM tactics_attempts WHERE user_id = ? AND daily_on IS NOT NULL UNION SELECT day AS daily_on FROM tactics_daily_completions WHERE user_id=?').all(userId,userId) as { daily_on: string }[])
    .map((r) => r.daily_on));
  let d = days.has(day) ? day : previousStudyDay(userId,day);
  let streak = 0;
  while (days.has(d)) { streak++; d = previousStudyDay(userId,d); }
  return streak;
}

export interface AttemptResult {
  /** False when you had tried this puzzle before — nothing changed. */
  rated: boolean;
  rating_before: number;
  rating_after: number;
}

/** Record your first try at a puzzle and update your rating. Null for a
 *  puzzle that doesn't exist. With `daily` (a calendar day) the try is also
 *  that day's puzzle of the day — if it really is that day's puzzle. */
export function recordAttempt(userId: number, puzzleId: string, solved: boolean, daily: string | null = null): AttemptResult | null {
  return db.transaction(()=>{
  const puzzle = puzzleById(puzzleId);
  if (!puzzle) return null;
  const dailyOn = daily && dailyPuzzle(userId, daily)?.id === puzzleId ? daily : null;
  const before = ratingOf(userId);
  const known = db.prepare('SELECT 1 FROM tactics_attempts WHERE user_id = ? AND puzzle_id = ?').get(userId, puzzleId);
  if (known) {
    // Tried it earlier today on the Puzzles tab: it still counts for the day.
    if (dailyOn) db.prepare('UPDATE tactics_attempts SET daily_on = ? WHERE user_id = ? AND puzzle_id = ? AND daily_on IS NULL').run(dailyOn, userId, puzzleId);
    return { rated: false, rating_before: before.rating, rating_after: before.rating };
  }

  const next = updateGlicko({
    playerR: before.rating, playerRd: before.rd,
    opponentR: puzzle.rating, opponentRd: PUZZLE_RD,
    score: solved ? 1 : 0,
  });
  db.transaction(() => {
    db.prepare('INSERT INTO tactics_attempts (user_id, puzzle_id, solved, rating_before, rating_after, daily_on) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, puzzleId, solved ? 1 : 0, before.rating, next.newR, dailyOn);
    db.prepare(`
      INSERT INTO tactics_ratings (user_id, rating, rd, best, updated_at) VALUES (@user, @rating, @rd, @best, datetime('now'))
      ON CONFLICT(user_id) DO UPDATE SET rating = @rating, rd = @rd, best = @best, updated_at = datetime('now')
    `).run({ user: userId, rating: next.newR, rd: next.newRd, best: Math.max(before.best, next.newR) });
  })();
  return { rated: true, rating_before: before.rating, rating_after: next.newR };
  }).immediate();
}

export type RecallOffer={day:string;digest:string;offer:string;cutoff_utc:string};
const catalogDigest=(p:TacticsPuzzle)=>createHash('sha256').update(JSON.stringify(p)).digest('hex');
type TacticsRecallRow=RecallState&{catalog_digest:string;puzzle_id:string};
function recallRow(userId:number,id:string):TacticsRecallRow|undefined{
  return db.prepare('SELECT puzzle_id,catalog_digest,solved,recall_stage,last_day,due_on FROM tactics_recall WHERE user_id=? AND puzzle_id=?').get(userId,id) as TacticsRecallRow|undefined;
}
export function nextRecallPuzzle(userId:number,theme:string|null,skip:ReadonlySet<string>,now=new Date()){
  const calendar=studyCalendar(userId,now);
  if(!calendar?.recall_enabled)return {puzzle:null,recall_enabled:false,recall:null};
  const tags=theme?THEME_FILTERS[theme]:null;
  const candidates=db.prepare(`SELECT a.puzzle_id,r.catalog_digest FROM tactics_attempts a LEFT JOIN tactics_recall r USING(user_id,puzzle_id)
    WHERE a.user_id=? AND ((r.puzzle_id IS NULL AND a.solved=0 AND datetime(a.created_at)<datetime(?))
      OR (r.due_on<=? AND r.last_day<?))
    ORDER BY COALESCE(r.due_on,'') ASC,a.created_at,a.puzzle_id`).iterate(userId,calendar.cutoff_utc,calendar.day,calendar.day) as Iterable<{puzzle_id:string;catalog_digest:string|null}>;
  for(const row of candidates){
    const puzzle=puzzleById(row.puzzle_id);
    if(!puzzle||skip.has(puzzle.id)||(tags&&!puzzle.themes.some(t=>tags.includes(t))))continue;
    const digest=catalogDigest(puzzle);
    if(row.catalog_digest!==null&&row.catalog_digest!==digest)continue;
    return {puzzle,recall_enabled:true,recall:{day:calendar.day,digest,cutoff_utc:calendar.cutoff_utc,offer:studyOffer(userId,calendar.day,digest+":"+calendar.cutoff_utc,calendar.revision)}};
  }
  return {puzzle:null,recall_enabled:true,recall:null};
}
export type TacticsCommand={id:string;solved:boolean;owner_id:number;operation_id:string;daily?:string;played_line?:string[];recall?:RecallOffer};
/** Check the submitted trajectory, not a claim of unaided recall. Only
 * exact catalog moves or an actual terminal mating alternative qualify. */
export function verifyTacticsLine(puzzle:TacticsPuzzle,line:readonly string[]):'canonical_line'|'terminal_mate'|null {
  if(line.length<2||line.length>puzzle.moves.length||line.length%2!==0)return null;
  try{
    const board=new Chess(puzzle.fen);
    for(let i=0;i<line.length;i++){
      const u=line[i]!;const move=board.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u.slice(4,5)||undefined});
      if(move.lan!==puzzle.moves[i])return i%2===1&&i===line.length-1&&board.isCheckmate()?'terminal_mate':null;
      if(board.isCheckmate()&&i!==line.length-1)return null;
    }
    return line.length===puzzle.moves.length?'canonical_line':board.isCheckmate()?'terminal_mate':null;
  }catch{return null;}
}
export function recordTacticsCommand(userId:number,command:TacticsCommand,now=new Date()){
  return db.transaction(()=>{
    if(command.owner_id!==userId)return {status:409,body:{error:'account_changed'}};
    const hash=createHash('sha256').update(JSON.stringify(command)).digest('hex');
    const receipt=db.prepare(`SELECT ${tacticsReceiptColumns} FROM tactics_practice_receipts WHERE user_id=? AND operation_id=?`).get(userId,command.operation_id) as CommittedTacticsRow|undefined;
    if(receipt){
      if(receipt.request_hash!==hash)return {status:409,body:{error:'operation_conflict'}};
      const ack=parseTacticsReceipt(receipt);
      if(!ack||receipt.puzzle_id!==command.id||receipt.solved!==Number(command.solved)||receipt.day!==(command.daily??null)||receipt.recall_day!==(command.recall?.day??null))
        return {status:422,body:{error:'invalid_receipt'}};
      return {status:200,body:ack};
    }
    let puzzle=puzzleById(command.id);
    if(command.daily){
      const assigned=assignment(userId,command.daily);
      const today=studyCalendar(userId,now)?.day??studyDay(assigned?.timezone??'UTC',now);
      if(!assigned||!assigned.puzzle_json||(command.daily!==today&&command.daily!==previousStudyDay(userId,today)))return {status:409,body:{error:'daily_assignment_stale'}};
      const snapshot=JSON.parse(assigned.puzzle_json) as TacticsPuzzle;
      if(snapshot.id!==command.id||!puzzle||JSON.stringify(snapshot)!==JSON.stringify(puzzle))return {status:409,body:{error:'daily_assignment_changed'}};
      puzzle=snapshot;
    }
    if(!puzzle)return {status:404,body:{error:'not_found'}};
    const proof=command.played_line&&command.solved?verifyTacticsLine(puzzle,command.played_line):null;
    if(command.played_line&&!proof)return {status:400,body:{error:'invalid_practice_line'}};
    const verification=proof??'self_reported';
    if(command.recall){
      const calendar=studyCalendar(userId,now),r=command.recall,digest=catalogDigest(puzzle);
      if(command.daily||!calendar?.recall_enabled||r.digest!==digest||!validStudyOffer(userId,r.day,digest+":"+r.cutoff_utc,r.offer,calendar.revision)||
        (r.day!==calendar.day&&r.day!==previousStudyDay(userId,calendar.day)))return {status:409,body:{error:'recall_stale'}};
      const before=recallRow(userId,command.id);
      const ratedBefore=db.prepare('SELECT solved,created_at FROM tactics_attempts WHERE user_id=? AND puzzle_id=?').get(userId,command.id) as {solved:number;created_at:string}|undefined;
      if(!ratedBefore||(!before&&(ratedBefore.solved!==0||Date.parse(ratedBefore.created_at.replace(' ','T')+'Z')>=Date.parse(r.cutoff_utc.replace(' ','T')+'Z')))||
        (before&&before.catalog_digest!==digest))return {status:409,body:{error:'recall_stale'}};
      const next=afterRecallTry(before??null,command.solved,proof!==null,r.day,true);
      if(next.counts)db.prepare(`INSERT INTO tactics_recall(user_id,puzzle_id,catalog_digest,solved,recall_stage,last_day,due_on)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,puzzle_id) DO UPDATE SET solved=excluded.solved,recall_stage=excluded.recall_stage,last_day=excluded.last_day,due_on=excluded.due_on`).run(userId,command.id,digest,next.solved,next.recall_stage,next.last_day,next.due_on);
      const rating=Math.round(ratingOf(userId).rating);
      const body={rated:false,rating_before:rating,rating_after:rating,verification,operation_id:command.operation_id,recall_day:r.day,recall_counted:next.counts,recall_stage:next.recall_stage,due_on:next.due_on};
      db.prepare(`INSERT INTO tactics_practice_receipts(user_id,operation_id,request_hash,puzzle_id,solved,played_line_json,verification,result_json,recall_day,recall_counted,recall_stage,study_calendar_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(userId,command.operation_id,hash,command.id,Number(command.solved),command.played_line?JSON.stringify(command.played_line):null,verification,JSON.stringify(body),r.day,Number(next.counts),next.recall_stage,calendar.revision);
      return {status:200,body};
    }
    const rated=recordAttempt(userId,command.id,command.solved)!;
    let dailyCounted=false;
    if(command.daily&&!dailyDone(userId,command.daily))dailyCounted=db.prepare('INSERT INTO tactics_daily_completions(user_id,day,puzzle_id,solved,verification,operation_id) VALUES(?,?,?,?,?,?)').run(userId,command.daily,command.id,Number(command.solved),verification,command.operation_id).changes===1;
    const body={rated:rated.rated,rating_before:Math.round(rated.rating_before),rating_after:Math.round(rated.rating_after),verification,operation_id:command.operation_id,...(command.daily?{day:command.daily,daily_counted:dailyCounted,streak:dailyStreak(userId,command.daily)}:{})};
    db.prepare('INSERT INTO tactics_practice_receipts(user_id,operation_id,request_hash,puzzle_id,day,solved,played_line_json,verification,result_json) VALUES(?,?,?,?,?,?,?,?,?)').run(userId,command.operation_id,hash,command.id,command.daily??null,Number(command.solved),command.played_line?JSON.stringify(command.played_line):null,verification,JSON.stringify(body));
    return {status:200,body};
  }).immediate();
}

/** Read only *committed* v2 command receipts. The receipt ledger is inserted
 * in the same transaction as rating/daily/recall effects. Old tactics_attempts
 * rows cannot prove an operation ID or verification and are never synthesized
 * here. Do not return played lines, signed recall offers or request hashes. */
interface CommittedTacticsRow{
  operation_id:string;request_hash:string;puzzle_id:string;day:string|null;recall_day:string|null;
  solved:number;verification:string;result_json:string|null;created_at:string;recall_counted:number|null;recall_stage:number|null;
}
export interface CommittedTacticsSummary {
  operation_id:string;puzzle_id:string;mode:'regular'|'daily'|'recall';study_day:string|null;
  reported_solved:boolean;verification:'canonical_line'|'terminal_mate'|'self_reported';
  rated:boolean;daily_counted:boolean|null;recall_counted:boolean|null;recorded_at:string;
}
const tacticsReceiptColumns=`operation_id,request_hash,puzzle_id,day,recall_day,solved,verification,
  CASE WHEN length(CAST(result_json AS BLOB)) BETWEEN 2 AND 2048 THEN result_json ELSE NULL END AS result_json,
  recall_counted,recall_stage,created_at`;
const baseTacticsAck=z.object({rated:z.boolean(),rating_before:z.number().int().safe(),rating_after:z.number().int().safe(),
  verification:z.enum(['canonical_line','terminal_mate','self_reported']),operation_id:z.string().uuid()});
const tacticsAck=z.union([baseTacticsAck.strict(),
  baseTacticsAck.extend({day:z.string().refine(validReceiptDay),daily_counted:z.boolean(),streak:z.number().int().nonnegative().safe()}).strict(),
  baseTacticsAck.extend({rated:z.literal(false),recall_day:z.string().refine(validReceiptDay),recall_counted:z.boolean(),
    recall_stage:z.number().int().min(0).max(5),due_on:z.string().refine(validReceiptDay)}).strict()]);
type TacticsAck=z.infer<typeof baseTacticsAck>&{day?:string;daily_counted?:boolean;streak?:number;recall_day?:string;recall_counted?:boolean;recall_stage?:number;due_on?:string};
function parseTacticsReceipt(row:CommittedTacticsRow):TacticsAck|null{
  if(!receiptOperationPattern.test(row.operation_id)||! /^[a-f0-9]{64}$/.test(row.request_hash)||
    !/^[a-zA-Z0-9]{1,10}$/.test(row.puzzle_id)||!validReceiptTimestamp(row.created_at)||
    (row.solved!==0&&row.solved!==1)||(row.day!==null&&row.recall_day!==null)||
    row.result_json===null||Buffer.byteLength(row.result_json)>2048)return null;
  try{
    const parsed=tacticsAck.safeParse(JSON.parse(row.result_json));
    if(!parsed.success)return null;
    const body:TacticsAck=parsed.data;
    if(body.operation_id!==row.operation_id||body.verification!==row.verification||
      (body.verification!=='self_reported'&&row.solved!==1)||(!body.rated&&body.rating_before!==body.rating_after))return null;
    if('day' in body){
      if(body.day!==row.day||row.recall_day!==null||row.recall_counted!==null||row.recall_stage!==null)return null;
    }else if('recall_day' in body){
      if(body.recall_day!==row.recall_day||row.day!==null||row.recall_counted!==Number(body.recall_counted)||row.recall_stage!==body.recall_stage)return null;
    }else if(row.day!==null||row.recall_day!==null||row.recall_counted!==null||row.recall_stage!==null)return null;
    return body;
  }catch{return null;}
}
function receiptSummary(row:CommittedTacticsRow):CommittedTacticsSummary|null{
    const body=parseTacticsReceipt(row);
    if(!body)return null;
    const mode='recall_day' in body?'recall':'day' in body?'daily':'regular';
    return {
      operation_id:row.operation_id,puzzle_id:row.puzzle_id,mode,
      study_day:row.recall_day??row.day,reported_solved:row.solved===1,
      verification:row.verification as CommittedTacticsSummary['verification'],rated:body.rated,
      daily_counted:body.daily_counted??null,
      recall_counted:body.recall_counted??null,
      recorded_at:row.created_at,
    };
}

/** A hash match proves that the caller's original command matches the server's
 * immutable receipt; UUID alone is not enough to clear a browser retry. */
export function reconcileTacticsReceipt(userId:number,operationId:string,requestHash:string):
  {state:'confirmed';receipt:CommittedTacticsSummary}|
  {state:'not_found'|'payload_mismatch'|'unavailable'}{
  const row=db.prepare(`SELECT ${tacticsReceiptColumns} FROM tactics_practice_receipts WHERE user_id=? AND operation_id=?`)
    .get(userId,operationId) as CommittedTacticsRow|undefined;
  if(!row)return {state:'not_found'};
  if(row.request_hash!==requestHash)return {state:'payload_mismatch'};
  const receipt=receiptSummary(row);
  return receipt?{state:'confirmed',receipt}:{state:'unavailable'};
}

/** Cross-device historical evidence is a bounded authenticated ledger view,
 * not a re-attempt of commands that the new device does not possess. */
export function recentTacticsReceipts(userId:number,limit=20):CommittedTacticsSummary[]{
  const rows=db.prepare(`SELECT ${tacticsReceiptColumns} FROM tactics_practice_receipts WHERE user_id=? ORDER BY rowid DESC LIMIT ?`)
    .all(userId,Math.min(Math.max(Math.trunc(limit),1),20)) as CommittedTacticsRow[];
  return rows.map(receiptSummary).filter((x):x is CommittedTacticsSummary=>x!==null);
}

export interface TacticsStats {
  rating: number;
  provisional: boolean;
  best: number;
  played: number;
  solved: number;
  /** Your last tries, newest first: rating after each, for the little chart. */
  recent: { solved: boolean; rating: number }[];
  total: number;
}

export function statsOf(userId: number): TacticsStats {
  const r = ratingOf(userId);
  const counts = db.prepare('SELECT COUNT(*) AS played, COALESCE(SUM(solved), 0) AS solved FROM tactics_attempts WHERE user_id = ?')
    .get(userId) as { played: number; solved: number };
  const recent = db.prepare('SELECT solved, rating_after FROM tactics_attempts WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30')
    .all(userId) as { solved: number; rating_after: number }[];
  return {
    rating: Math.round(r.rating),
    provisional: r.rd > PROVISIONAL_RD_THRESHOLD,
    best: Math.round(r.best),
    played: counts.played,
    solved: counts.solved,
    recent: recent.map((x) => ({ solved: x.solved === 1, rating: Math.round(x.rating_after) })),
    total: allPuzzles().length,
  };
}

export function tacticsRecallSummary(owner:number,now=new Date()){
  const calendar=studyCalendar(owner,now);
  const rows=db.prepare('SELECT puzzle_id,catalog_digest,recall_stage,last_day,due_on FROM tactics_recall WHERE user_id=?').iterate(owner) as Iterable<{puzzle_id:string;catalog_digest:string;recall_stage:number;last_day:string;due_on:string}>;
  let scheduled=0,due=0,changed=0;
  for(const row of rows){
    const p=puzzleById(row.puzzle_id);
    if(!p||catalogDigest(p)!==row.catalog_digest){changed++;continue;}
    scheduled++;if(calendar?.recall_enabled&&row.last_day<calendar.day&&row.due_on<=calendar.day)due++;
  }
  const events=db.prepare("SELECT COUNT(*) AS counted,COALESCE(SUM(CASE WHEN solved=1 AND verification IN ('canonical_line','terminal_mate') THEN 1 ELSE 0 END),0) AS verified_solves FROM tactics_practice_receipts WHERE user_id=? AND recall_counted=1").get(owner);
  return {enabled:calendar?.recall_enabled??false,scheduled,due,changed,events};
}
