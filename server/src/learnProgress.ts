// Learn section (roadmap #7) — progress per profile and lesson. The lesson
// content lives in the web app; the server stores where you are and how well
// you did, as private self-reported progress, with immutable command receipts.

import { db } from './db.js';
import { createHash } from 'node:crypto';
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
type CommandResult={status:200|400|409;body:object};
// Retain receipts without evicting acknowledged operations. Refuse new
// commands at the bound rather than turn a retry into a fresh mutation.
export const MAX_LESSON_RECEIPTS=50_000;
export function recordLessonCommand(owner:number,cookie:string|undefined,lesson:string,command:LessonResult|LessonCommand):CommandResult{
  return db.transaction(():CommandResult=>{
    if(!cookie||!sessionBelongsTo(cookie,owner))return {status:409,body:{error:'session_revoked'}};
    const versioned='operation_id' in command;
    const current=getProgress(owner,lesson);
    const hash=versioned?createHash('sha256').update(JSON.stringify([lesson,command])).digest('hex'):null;
    if(versioned){
      if(command.owner_id!==owner)return {status:409,body:{error:'account_changed'}};
      const prior=db.prepare('SELECT request_hash,response_json FROM learn_save_receipts WHERE user_id=? AND operation_id=?').get(owner,command.operation_id) as {request_hash:string;response_json:string}|undefined;
      if(prior)return prior.request_hash===hash?{status:200,body:JSON.parse(prior.response_json)}:{status:409,body:{error:'operation_conflict'}};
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
