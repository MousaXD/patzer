import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { sessionBelongsTo } from '../auth/sessions.js';

type Result = { status: 200 | 400 | 404 | 409; body: object };

/** Owner-scoped, atomic command+receipt. Identical retries return the exact
 * prior answer before inspecting current queue state. Failed commands remain
 * retryable; reusing an ID for a different payload never changes progress. */
export function openingReceipt(
  owner: number, cookie:string|undefined, operationId: string | undefined, request: unknown,
  execute: () => Result,
): Result {
  return db.transaction((): Result => {
    // Body parsing may have yielded after requireAuth. Replay is a private
    // read as well as a possible mutation; fence both under the same lock.
    if(!cookie||!sessionBelongsTo(cookie,owner))return {status:409,body:{error:'session_revoked'}};
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    if (operationId) {
      const prior = db.prepare('SELECT request_hash,response_json FROM opening_save_receipts WHERE user_id=? AND operation_id=?')
        .get(owner, operationId) as { request_hash: string; response_json: string } | undefined;
      if (prior) {
        if (prior.request_hash !== hash) return { status: 409, body: { error:'operation_conflict' } };
        return { status:200, body:JSON.parse(prior.response_json) as object };
      }
    }
    const result = execute();
    if (operationId && result.status === 200) {
      db.prepare('INSERT INTO opening_save_receipts(user_id,operation_id,request_hash,response_json) VALUES(?,?,?,?)')
        .run(owner,operationId,hash,JSON.stringify(result.body));
    }
    return result;
  }).immediate();
}
