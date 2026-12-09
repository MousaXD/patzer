// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash,webcrypto} from 'node:crypto';
import {canonicalOpeningCommand,openingReceiptHash,openingReceiptMatches,validOpeningReceipt,type OpeningCommittedReceipt} from './openingReceiptReconcile';
import type {OpeningPending} from './openingSaveRecovery';

const id='12345678-1234-4234-8234-123456789abc';
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const miss:OpeningPending={kind:'miss',body:{today:'2026-12-08',line_name:'Private line',
  moves:['e4','e5','Nf3'],color:'white',owner_id:1,operation_id:id}};
const review:OpeningPending={kind:'review',id:42,body:{today:'2026-12-09',revision:7,study_day:'2026-12-08',
  study_offer:'a'.repeat(64),first:true,uci:'d2d4',owner_id:1,operation_id:id}};
const receipt:OpeningCommittedReceipt={operation_id:id,kind:'review_first_try',result:'wrong_first_try',
  study_day:'2026-12-08',card_id:42,counted:false,recorded_at:'2026-12-09 12:00:00'};
afterEach(()=>vi.unstubAllGlobals());

describe('opening browser receipt reconciliation',()=>{
  it('hashes the exact parsed server command order, including optional original study metadata',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    const missCanonical=['miss',{operation_id:id,owner_id:1,moves:['e4','e5','Nf3'],color:'white',line_name:'Private line',today:'2026-12-08'}];
    expect(canonicalOpeningCommand(miss)).toEqual(missCanonical);
    expect(await openingReceiptHash(miss)).toBe(sha(missCanonical));
    const reviewCanonical=['review',42,{operation_id:id,owner_id:1,revision:7,study_day:'2026-12-08',
      study_offer:'a'.repeat(64),uci:'d2d4',first:true,today:'2026-12-09'}];
    expect(canonicalOpeningCommand(review)).toEqual(reviewCanonical);
    expect(await openingReceiptHash(review)).toBe(sha(reviewCanonical));
    const reveal:OpeningPending={kind:'review',id:42,body:{today:'2026-12-09',owner_id:1,
      operation_id:id,revision:8,reveal:true}};
    const revealCanonical=['review',42,{operation_id:id,owner_id:1,revision:8,reveal:true,today:'2026-12-09'}];
    expect(canonicalOpeningCommand(reveal)).toEqual(revealCanonical);
    expect(await openingReceiptHash(reveal)).toBe(sha(revealCanonical));
  });

  it('requires the committed owner command identity, review card, original day and result to agree',()=>{
    expect(validOpeningReceipt(receipt)).toBe(true);
    expect(openingReceiptMatches(review,receipt)).toBe(true);
    expect(openingReceiptMatches(review,{...receipt,operation_id:'another'})).toBe(false);
    expect(openingReceiptMatches(review,{...receipt,card_id:43})).toBe(false);
    expect(openingReceiptMatches(review,{...receipt,study_day:'2026-12-09'})).toBe(false);
    expect(openingReceiptMatches(review,{...receipt,counted:true})).toBe(false);
    expect(openingReceiptMatches(review,{...receipt,kind:'review_answer',result:'correct',counted:true})).toBe(true);
    expect(openingReceiptMatches(miss,{...receipt,kind:'drill_miss',result:'queued'})).toBe(true);
    expect(openingReceiptMatches(miss,receipt)).toBe(false);
    expect(validOpeningReceipt({...receipt,result:'queued'})).toBe(false);
    expect(validOpeningReceipt({...receipt,study_day:'today'})).toBe(false);
    expect(validOpeningReceipt({...receipt,expected_uci:'e2e4'})).toBe(false);
    expect(validOpeningReceipt({...receipt,study_day:'2026-02-31'})).toBe(false);
    expect(validOpeningReceipt({...receipt,recorded_at:'2026-02-31 09:00:00'})).toBe(false);
    expect(validOpeningReceipt({...receipt,card_id:null})).toBe(false);
  });
});
