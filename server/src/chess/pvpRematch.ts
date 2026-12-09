import type Database from 'better-sqlite3';
import { createPvpGamePair } from './pvpGames.js';

type Side = 'white'|'black';
export interface RematchOrigin {
  whiteGameId:number; blackGameId:number; whiteUserId:number; blackUserId:number;
}
type OriginRow = {
  id:number; user_id:number; opponent_user_id:number; source:string; external_id:string;
  user_color:Side; result:string|null; pgn:string; white:string; black:string;
  time_control:string; rated:number; time_class:string|null; end_time:string|null;
};
type Receipt = { origin_black_id:number; offered_by:Side|null; next_white_id:number|null; next_black_id:number|null };
export type RematchResult =
  | {kind:'none'}
  | {kind:'offered'; by:Side}
  | {kind:'declined'; by:Side}
  | {kind:'accepted'; whiteGameId:number; blackGameId:number; newlyCommitted:boolean};

function originRows(db:Database.Database, origin:RematchOrigin) {
  const select=db.prepare(`SELECT id,user_id,opponent_user_id,source,external_id,user_color,result,pgn,
    white,black,time_control,rated,time_class,end_time FROM games WHERE id=?`);
  const white=select.get(origin.whiteGameId) as OriginRow|undefined;
  const black=select.get(origin.blackGameId) as OriginRow|undefined;
  if (!white || !black || white.id===black.id || white.user_id===black.user_id ||
      white.user_id!==origin.whiteUserId || black.user_id!==origin.blackUserId ||
      white.opponent_user_id!==black.user_id || black.opponent_user_id!==white.user_id ||
      white.source!=='pvp' || black.source!=='pvp' || !white.external_id || white.external_id!==black.external_id ||
      white.user_color!=='white' || black.user_color!=='black' ||
      white.pgn!==black.pgn || white.time_control!==black.time_control ||
      white.rated!==black.rated || white.time_class!==black.time_class ||
      !white.end_time || !black.end_time ||
      !((white.result==='win' && black.result==='loss') || (white.result==='loss' && black.result==='win') ||
        (white.result==='draw' && black.result==='draw'))) throw new Error('rematch_origin_unavailable');
  return {white,black};
}
const readReceipt=(db:Database.Database,origin:RematchOrigin)=>db.prepare(
  'SELECT origin_black_id,offered_by,next_white_id,next_black_id FROM pvp_rematch_receipts WHERE origin_white_id=?'
).get(origin.whiteGameId) as Receipt|undefined;
function successorId(origin:RematchOrigin) {
  return `pvp-rematch-${origin.whiteGameId}-${origin.blackGameId}`;
}
function accepted(db:Database.Database,origin:RematchOrigin,receipt:Receipt): RematchResult|null {
  if (receipt.origin_black_id!==origin.blackGameId) throw new Error('rematch_origin_unavailable');
  if (receipt.next_white_id===null && receipt.next_black_id===null) return null;
  const rows=db.prepare(`SELECT id,user_id,user_color,opponent_user_id FROM games WHERE source='pvp'
    AND external_id=? AND id IN (?,?)`).all(successorId(origin),receipt.next_white_id,receipt.next_black_id) as OriginRow[];
  if (!rows.some(r=>r.id===receipt.next_white_id && r.user_id===origin.blackUserId && r.opponent_user_id===origin.whiteUserId && r.user_color==='white') ||
      !rows.some(r=>r.id===receipt.next_black_id && r.user_id===origin.whiteUserId && r.opponent_user_id===origin.blackUserId && r.user_color==='black')) {
    throw new Error('rematch_unavailable');
  }
  return {kind:'accepted',whiteGameId:receipt.next_white_id!,blackGameId:receipt.next_black_id!,newlyCommitted:false};
}

/** A completed pair may have exactly one successor. Offers and acceptance
 * persist across reconnect/process restart, and the pair+receipt commit
 * under one write lock. No process-local offer state is authoritative. */
export function applyPvpRematch(db:Database.Database,origin:RematchOrigin,actor:number,action:'offer'|'accept'|'decline'|'read'): RematchResult {
  return db.transaction(():RematchResult=>{
    const {white,black}=originRows(db,origin);
    const side=actor===white.user_id?'white':actor===black.user_id?'black':null;
    if (!side) throw new Error('rematch_origin_unavailable');
    const other=side==='white'?'black':'white';
    const receipt=readReceipt(db,origin);
    if (receipt) {
      const existing=accepted(db,origin,receipt);
      if (existing) return existing;
    }
    const offered=receipt?.offered_by ?? null;
    if (action==='read') return offered?{kind:'offered',by:offered}:{kind:'none'};
    if (action==='decline') {
      if (offered!==other) return {kind:'none'};
      db.prepare('UPDATE pvp_rematch_receipts SET offered_by=NULL WHERE origin_white_id=?').run(origin.whiteGameId);
      return {kind:'declined',by:side};
    }
    if (offered===other) {
      const pair=createPvpGamePair({
        externalId:successorId(origin),
        whiteUserId:black.user_id,blackUserId:white.user_id,
        whiteName:black.black,blackName:white.white,timeControl:white.time_control,
      },db);
      const updated=db.prepare(`UPDATE pvp_rematch_receipts SET offered_by=NULL,next_white_id=?,next_black_id=?
        WHERE origin_white_id=? AND origin_black_id=? AND next_white_id IS NULL`)
        .run(pair.whiteGameId,pair.blackGameId,origin.whiteGameId,origin.blackGameId);
      if (updated.changes!==1) throw new Error('rematch_receipt_conflict');
      return {kind:'accepted',whiteGameId:pair.whiteGameId,blackGameId:pair.blackGameId,newlyCommitted:true};
    }
    if (action==='accept') return {kind:'none'};
    db.prepare(`INSERT INTO pvp_rematch_receipts(origin_white_id,origin_black_id,offered_by)
      VALUES(?,?,?) ON CONFLICT(origin_white_id) DO UPDATE SET offered_by=excluded.offered_by`)
      .run(origin.whiteGameId,origin.blackGameId,side);
    return {kind:'offered',by:side};
  }).immediate();
}
