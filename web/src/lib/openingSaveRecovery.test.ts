// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {clearOpeningPending,markOpeningPendingConflict,openingPendingState,
  openingRecoveryScope,openingRecoveryStoragePrefix,restoreOpeningPending,
  retainOpeningPending,type OpeningPending} from './openingSaveRecovery';

const scope={owner:17,incarnation:'2026-12-01 00:00:00'};
const sameIdNewAccount={owner:17,incarnation:'2026-12-09 00:00:00'};
const other={owner:18,incarnation:scope.incarnation};
const operationIds=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];
const miss=(operation_id=operationIds[0]!):Extract<OpeningPending,{kind:'miss'}>=>({kind:'miss',body:{
  owner_id:scope.owner,operation_id,today:'2026-12-08',color:'white',
  line_name:'Private line',moves:['e4','e5','Nf3'],
}});

afterEach(()=>{localStorage.clear();sessionStorage.clear();vi.unstubAllGlobals();});

describe('device-local opening pending command recovery',()=>{
  it('retains independent same-owner tab operations and binds all storage to an account incarnation',()=>{
    const a=miss(),b=miss(operationIds[1]);
    expect(retainOpeningPending(scope,a)).toBe(true);
    expect(retainOpeningPending(scope,b)).toBe(true);
    expect(restoreOpeningPending(scope)).toEqual([a,b]);
    expect(restoreOpeningPending(sameIdNewAccount)).toEqual([]);
    expect(restoreOpeningPending(other)).toEqual([]);
    expect(openingRecoveryScope({id:17,created_at:scope.incarnation})).toEqual(scope);
    expect(openingRecoveryScope({id:17,created_at:''})).toBeNull();
    expect(openingRecoveryScope({id:17})).toBeNull();
    expect(openingRecoveryStoragePrefix(scope)).toContain(scope.incarnation);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(2);
  });

  it('persists a hash mismatch in the exact original command slot across tabs/remounts; never overwrites or retries its UUID',()=>{
    const a=miss(),b=miss(operationIds[1]);
    expect(retainOpeningPending(scope,a)).toBe(true);
    expect(retainOpeningPending(scope,b)).toBe(true);
    expect(markOpeningPendingConflict(scope,a)).toBe(true);
    expect(openingPendingState(scope,a)).toBe('conflict');
    expect(openingPendingState(scope,b)).toBe('present');
    expect(restoreOpeningPending(scope)).toEqual([a,b]);
    expect(retainOpeningPending(scope,a)).toBe(false);
    expect(markOpeningPendingConflict(scope,a)).toBe(true);
    expect(retainOpeningPending(scope,{...a,body:{...a.body,moves:['d4']}})).toBe(false);
    expect(clearOpeningPending(sameIdNewAccount,a)).toBe(false);
    expect(clearOpeningPending(other,a)).toBe(false);
    expect(openingPendingState(scope,a)).toBe('conflict');
    expect(clearOpeningPending(scope,b)).toBe(true);
    expect(openingPendingState(scope,a)).toBe('conflict');
    expect(restoreOpeningPending(scope)).toEqual([a]);
    expect(clearOpeningPending(scope,a)).toBe(true);
    expect(openingPendingState(scope,a)).toBe('absent');
    expect(localStorage.length).toBe(0);
  });

  it('never recreates a dismissed request or deletes a replaced command after a stale asynchronous result',()=>{
    const a=miss(),replacement:OpeningPending={...a,body:{...a.body,moves:['d4']}};
    expect(retainOpeningPending(scope,a)).toBe(true);
    expect(clearOpeningPending(scope,a)).toBe(true);
    expect(markOpeningPendingConflict(scope,a)).toBe(false);
    expect(openingPendingState(scope,a)).toBe('absent');
    expect(retainOpeningPending(scope,replacement)).toBe(true);
    expect(openingPendingState(scope,a)).toBe('conflict');
    expect(clearOpeningPending(scope,a)).toBe(false);
    expect(markOpeningPendingConflict(scope,a)).toBe(false);
    expect(restoreOpeningPending(scope)).toEqual([replacement]);
  });

  it('isolates corrupt/oversized records and rejects false conflict flags without hiding valid sibling operations',()=>{
    const a=miss(),b=miss(operationIds[1]);
    expect(retainOpeningPending(scope,a)).toBe(true);
    expect(retainOpeningPending(scope,b)).toBe(true);
    const key=localStorage.key(0)!;
    localStorage.setItem(key,'{invalid json');
    expect(restoreOpeningPending(scope)).toEqual([b]);
    expect(openingPendingState(scope,a)).toBe('conflict');
    expect(markOpeningPendingConflict(scope,a)).toBe(false);
    localStorage.setItem(key,'x'.repeat(5000));
    expect(restoreOpeningPending(scope)).toEqual([b]);
    const original=localStorage.key(1)!;
    const parsed=JSON.parse(localStorage.getItem(original)!) as Record<string,unknown>;
    localStorage.setItem(original,JSON.stringify({...parsed,conflict:false}));
    expect(restoreOpeningPending(scope)).toEqual([]);
    expect(openingPendingState(scope,b)).toBe('conflict');
  });

  it('treats inaccessible browser storage as unavailable without inventing a confirmed receipt',()=>{
    const a=miss();
    expect(retainOpeningPending(scope,a)).toBe(true);
    const storage=localStorage;
    vi.stubGlobal('localStorage',{getItem:()=>{throw Error('denied');}});
    expect(openingPendingState(scope,a)).toBe('unavailable');
    expect(markOpeningPendingConflict(scope,a)).toBe(false);
    expect(clearOpeningPending(scope,a)).toBe(false);
    vi.stubGlobal('localStorage',storage);
    expect(openingPendingState(scope,a)).toBe('present');
  });
});
