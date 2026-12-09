// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash,webcrypto} from 'node:crypto';
import {canonicalTacticsCommand,receiptMatchesCommand,tacticsReceiptHash,type ConfirmedTacticsReceipt} from './tacticsReceiptReconcile';

const id='12345678-1234-4234-8234-123456789abc';
const body={id:'l2IPm',solved:true,owner_id:5,operation_id:id,played_line:['f5g4','e2g2']};
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
afterEach(()=>vi.unstubAllGlobals());

describe('browser read-only tactics reconciliation',()=>{
  it('hashes the parsed server property order, including signed recall data without exposing it in a URL',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    const regular={id:body.id,solved:true,played_line:body.played_line,owner_id:5,operation_id:id};
    expect(canonicalTacticsCommand(body)).toEqual(regular);
    expect(await tacticsReceiptHash(body)).toBe(sha(regular));
    const daily={...body,daily:'2026-12-08'};
    expect(await tacticsReceiptHash(daily)).toBe(sha({id:body.id,solved:true,daily:'2026-12-08',played_line:body.played_line,owner_id:5,operation_id:id}));
    const recall={cutoff_utc:'2026-12-08 20:00:00',day:'2026-12-09',digest:'a'.repeat(64),offer:'b'.repeat(64)};
    expect(await tacticsReceiptHash({...body,recall})).toBe(sha({id:body.id,solved:true,recall,played_line:body.played_line,owner_id:5,operation_id:id}));
  });

  it('confirms a committed operation only when the original identity, mode, outcome and day agree',()=>{
    const receipt:ConfirmedTacticsReceipt={operation_id:id,puzzle_id:body.id,mode:'regular',study_day:null,
      reported_solved:true,verification:'canonical_line',rated:true,daily_counted:null,recall_counted:null,recorded_at:'2026-12-09 18:45:00'};
    expect(receiptMatchesCommand(receipt,body)).toBe(true);
    expect(receiptMatchesCommand({...receipt,recorded_at:'2026-02-30 00:00:00'},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,request_hash:'private fixture'} as ConfirmedTacticsReceipt,body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,daily_counted:true},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,puzzle_id:'other'},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,reported_solved:false},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,operation_id:'another'},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,mode:'daily',study_day:'2026-12-08'},body)).toBe(false);
    expect(receiptMatchesCommand({...receipt,mode:'daily',study_day:'2026-12-08',daily_counted:false},{...body,daily:'2026-12-08'})).toBe(true);
    expect(receiptMatchesCommand({...receipt,mode:'recall',study_day:'2026-12-09',rated:false,recall_counted:true},
      {...body,recall:{cutoff_utc:'2026-12-08 20:00:00',day:'2026-12-09',digest:'a'.repeat(64),offer:'b'.repeat(64)}})).toBe(true);
  });
});
