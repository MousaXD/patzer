// Learn section (roadmap #7) — progress per profile and lesson. The lesson
// content lives in the web app; the server stores where you are and how well
// you did, as private self-reported progress, with immutable command receipts.

import { db } from './db.js';
import { createHash } from 'node:crypto';
import {z} from 'zod';
import { sessionBelongsTo } from './auth/sessions.js';
import { CURRENT_LESSON_IDS } from './lessonCatalog.js';

export interface LessonProgress {
  lesson_id: string;
  revision: number;
  step: number;
  flawed: number;
  stars: number;
  completed_at: string | null;
  updated_at: string;
}

/** Lesson ids are content-file keys: lowercase words joined by dashes. */
export const LESSON_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_STEPS = 60;
/** Far more lessons than there are; stops a script from filling the disk
 *  with made-up lesson ids. */
export const MAX_LESSONS_PER_USER = 500;

/** False when this would be a new row and the user already has the most. */
export function hasRoomFor(userId: number, lessonId: string): boolean {
  if (getProgress(userId, lessonId)) return true;
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM learn_progress WHERE user_id = ?').get(userId) as { n: number };
  return n < MAX_LESSONS_PER_USER;
}

export function listProgress(userId: number): LessonProgress[] {
  return db.prepare(`
    SELECT lesson_id, step, flawed, stars, completed_at, updated_at, revision
    FROM learn_progress WHERE user_id = ?
    ORDER BY updated_at DESC, lesson_id
  `).all(userId) as LessonProgress[];
}

/** Where you are in a lesson you haven't finished yet. */
export function saveStep(userId: number, lessonId: string, step: number, flawed: number): LessonProgress {
  db.prepare(`
    INSERT INTO learn_progress (user_id, lesson_id, step, flawed, updated_at, revision)
    VALUES (?, ?, ?, ?, datetime('now'),1)
    ON CONFLICT(user_id, lesson_id) DO UPDATE SET
      step = excluded.step, flawed = excluded.flawed, updated_at = excluded.updated_at, revision=learn_progress.revision+1
  `).run(userId, lessonId, step, flawed);
  return getProgress(userId, lessonId)!;
}

/** A finished lesson: keep the best result, remember when it was first done,
 *  and start the next run from the top. */
export function saveFinished(userId: number, lessonId: string, stars: number): LessonProgress {
  db.prepare(`
    INSERT INTO learn_progress (user_id, lesson_id, step, flawed, stars, completed_at, updated_at, revision)
    VALUES (?, ?, 0, 0, ?, datetime('now'), datetime('now'),1)
    ON CONFLICT(user_id, lesson_id) DO UPDATE SET
      step = 0, flawed = 0,
      stars = MAX(learn_progress.stars, excluded.stars),
      completed_at = COALESCE(learn_progress.completed_at, excluded.completed_at),
      updated_at = excluded.updated_at, revision=learn_progress.revision+1
  `).run(userId, lessonId, stars);
  return getProgress(userId, lessonId)!;
}

function getProgress(userId: number, lessonId: string): LessonProgress | null {
  return (db.prepare(`
    SELECT lesson_id, step, flawed, stars, completed_at, updated_at, revision
    FROM learn_progress WHERE user_id = ? AND lesson_id = ?
  `).get(userId, lessonId) as LessonProgress | undefined) ?? null;
}

/** Current curriculum credit only; retired/unknown progress and prior unlocks remain stored. */
export function learnTotals(userId: number): { lessons: number; stars: number } {
  const row = db.prepare(`
    SELECT COUNT(*) AS lessons, COALESCE(SUM(stars), 0) AS stars
    FROM learn_progress WHERE user_id = ? AND completed_at IS NOT NULL
      AND lesson_id IN (${CURRENT_LESSON_IDS.map(()=>'?').join(',')})
  `).get(userId,...CURRENT_LESSON_IDS) as { lessons: number; stars: number };
  return { lessons: row.lessons, stars: row.stars };
}

export type LessonResult={stars:number}|{step:number;flawed:number};
export type LessonCommand=LessonResult&{owner_id:number;revision:number;operation_id:string};
type CommandResult={status:200|400|409|422;body:object};
function validReceiptTime(value:string){
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return false;
  const date=new Date(value.replace(' ','T')+'Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19).replace('T',' ')===value;
}
const storedAck=z.object({owner_id:z.number().int().positive(),operation_id:z.string().uuid(),verification:z.literal('self_reported'),stars_gained:z.number().int().min(0).max(3),
  progress:z.object({lesson_id:z.string().regex(LESSON_ID),revision:z.number().int().positive().safe(),step:z.number().int().min(0).max(MAX_STEPS),flawed:z.number().int().min(0).max(MAX_STEPS),stars:z.number().int().min(0).max(3),completed_at:z.string().nullable(),updated_at:z.string()}).strict()}).strict();

// A replay and a read-only reconciliation use the same bounded, strict
// original envelope. Never echo arbitrary corrupted saved JSON or regenerate
// a receipt from mutable lesson progress.
export function parseLessonReceipt(raw:string|null,owner:number,lesson:string,operation:string,command?:LessonCommand){
  if(raw===null||Buffer.byteLength(raw)>2048)return null;
  let value:unknown;
  try{value=JSON.parse(raw);}catch{return null;}
  const parsed=storedAck.safeParse(value);
  if(!parsed.success)return null;
  const ack=parsed.data,p=ack.progress;
  if(ack.owner_id!==owner||ack.operation_id!==operation||p.lesson_id!==lesson||
    p.flawed>p.step||ack.stars_gained>p.stars||!validReceiptTime(p.updated_at)||
    (p.completed_at!==null&&!validReceiptTime(p.completed_at))||
    (p.completed_at===null)!==(p.stars===0))return null;
  if(command){
    if(p.revision!==command.revision+1)return null;
    if('stars' in command){
      if(p.step!==0||p.flawed!==0||p.stars<command.stars||p.completed_at===null)return null;
    }else if(p.step!==command.step||p.flawed!==command.flawed||ack.stars_gained!==0)return null;
  }
  return ack;
}

// Retain receipts without evicting acknowledged operations. Refuse new
// commands at the bound rather than turn a retry into a fresh mutation.
export const MAX_LESSON_RECEIPTS=50_000;
export function recordLessonCommand(owner:number,cookie:string|undefined,lesson:string,command:LessonResult|LessonCommand,incarnation:string):CommandResult{
  return db.transaction(():CommandResult=>{
    if(!cookie||!sessionBelongsTo(cookie,owner))return {status:409,body:{error:'session_revoked'}};
    if(!db.prepare('SELECT 1 FROM users WHERE id=? AND created_at=?').get(owner,incarnation))return {status:409,body:{error:'account_changed'}};
    const versioned='operation_id' in command;
    const current=getProgress(owner,lesson);
    const hash=versioned?createHash('sha256').update(JSON.stringify([lesson,command])).digest('hex'):null;
    if(versioned){
      if(command.owner_id!==owner)return {status:409,body:{error:'account_changed'}};
      const prior=db.prepare('SELECT request_hash,CASE WHEN length(CAST(response_json AS BLOB)) BETWEEN 2 AND 2048 THEN response_json ELSE NULL END AS response_json FROM learn_save_receipts WHERE user_id=? AND operation_id=?').get(owner,command.operation_id) as {request_hash:string;response_json:string|null}|undefined;
      if(prior){
        if(prior.request_hash!==hash)return {status:409,body:{error:'operation_conflict'}};
        const ack=parseLessonReceipt(prior.response_json,owner,lesson,command.operation_id,command);
        return ack?{status:200,body:ack}:{status:422,body:{error:'invalid_receipt'}};
      }
      if(command.revision!==(current?.revision??0))return {status:409,body:{error:'stale_lesson'}};
      if(command.revision>=Number.MAX_SAFE_INTEGER)return {status:409,body:{error:'lesson_revision_limit'}};
      if((db.prepare('SELECT COUNT(*) n FROM learn_save_receipts WHERE user_id=?').get(owner) as {n:number}).n>=MAX_LESSON_RECEIPTS)return {status:409,body:{error:'lesson_receipt_limit'}};
    }else if(db.prepare('SELECT 1 FROM learn_save_receipts WHERE user_id=? AND lesson_id=? LIMIT 1').get(owner,lesson)){
      // An old browser must not bypass an adopted lesson's revision fence.
      return {status:409,body:{error:'lesson_client_update_required'}};
    }
    if(!hasRoomFor(owner,lesson))return {status:409,body:{error:'too_many_lessons'}};
    const progress='stars' in command?saveFinished(owner,lesson,command.stars):saveStep(owner,lesson,command.step,command.flawed);
    if(!versioned)return {status:200,body:progress};
    const body={owner_id:owner,operation_id:command.operation_id,progress,stars_gained:progress.stars-(current?.stars??0),verification:'self_reported'};
    db.prepare('INSERT INTO learn_save_receipts(user_id,operation_id,lesson_id,request_hash,response_json) VALUES(?,?,?,?,?)')
      .run(owner,command.operation_id,lesson,hash,JSON.stringify(body));
    return {status:200,body};
  }).immediate();
}
