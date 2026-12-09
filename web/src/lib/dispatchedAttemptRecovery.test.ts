// @vitest-environment happy-dom
import {afterEach,describe,expect,it} from 'vitest';
import {clearDispatchedAttempt,restoreDispatchedAttempts,retainDispatchedAttempt,type DispatchedScope}
  from './dispatchedAttemptRecovery';

type Command={owner_id:number;operation_id:string;day:string;solved:boolean};
const scope:DispatchedScope={owner:17,incarnation:'fixture-created-2026'};
const one:Command={owner_id:17,operation_id:'11111111-1111-4111-8111-111111111111',day:'2026-12-08',solved:false};
const two:Command={owner_id:17,operation_id:'22222222-2222-4222-8222-222222222222',day:'2026-12-09',solved:true};
const valid=(value:unknown,s:DispatchedScope):value is Command=>{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  return Object.keys(v).sort().join(',')==='day,operation_id,owner_id,solved'&&
    v.owner_id===s.owner&&typeof v.operation_id==='string'&&
    typeof v.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v.day)&&typeof v.solved==='boolean';
};
const restore=(s:DispatchedScope|null=scope)=>restoreDispatchedAttempts('personal',s,valid,2048);
afterEach(()=>localStorage.clear());

describe('account-incarnation scoped closed-tab command storage',()=>{
  it('retains independent operations from concurrent tabs, with day and exact body unchanged',()=>{
    expect(restore()).toEqual([]);
    expect(retainDispatchedAttempt('personal',scope,one,valid,2048)).toBe(true);
    expect(retainDispatchedAttempt('personal',scope,two,valid,2048)).toBe(true);
    expect(localStorage.length).toBe(2);
    expect(restore()).toEqual([one,two]);
    clearDispatchedAttempt('personal',scope,one);
    expect(restore()).toEqual([two]);
    clearDispatchedAttempt('personal',scope,two);
    expect(restore()).toEqual([]);
  });

  it('does not overwrite an earlier first-attempt body with a colliding operation ID',()=>{
    expect(retainDispatchedAttempt('personal',scope,one,valid,2048)).toBe(true);
    expect(retainDispatchedAttempt('personal',scope,{...one,day:'2026-12-09',solved:true},valid,2048)).toBe(false);
    expect(restore()).toEqual([one]);
    clearDispatchedAttempt('personal',scope,{...one,solved:true});
    expect(restore()).toEqual([one]);
  });

  it('does not reveal or discard another account, including a reused numeric ID',()=>{
    const reincarnated={owner:17,incarnation:'different-account-created'};
    const other={owner:18,incarnation:'fixture-created-2026'};
    expect(retainDispatchedAttempt('personal',scope,one,valid,2048)).toBe(true);
    expect(restore(reincarnated)).toEqual([]);
    expect(restore(other)).toEqual([]);
    clearDispatchedAttempt('personal',reincarnated,one);
    expect(restore()).toEqual([one]);
    expect(retainDispatchedAttempt('personal',scope,{...one,owner_id:18},valid,2048)).toBe(false);
    expect(retainDispatchedAttempt('tactics',scope,one,valid,2048)).toBe(true);
    clearDispatchedAttempt('tactics',scope,one);
    expect(restore()).toEqual([one]);
  });

  it('ignores injected oversized, malformed, wrong-scope and invalid-day records',()=>{
    expect(retainDispatchedAttempt('personal',scope,one,valid,2048)).toBe(true);
    const goodKey=localStorage.key(0)!;
    const prefix=goodKey.slice(0,-one.operation_id.length);
    localStorage.setItem(prefix+two.operation_id,JSON.stringify({scope,command:{...two,day:'not-a-day'}}));
    localStorage.setItem(prefix+'33333333-3333-4333-8333-333333333333',JSON.stringify({scope:{...scope,incarnation:'other'},command:one}));
    localStorage.setItem(prefix+'44444444-4444-4444-8444-444444444444','{invalid-json');
    localStorage.setItem(prefix+'55555555-5555-4555-8555-555555555555','x'.repeat(2050));
    expect(restore()).toEqual([one]);
    expect(localStorage.length).toBe(5); // invalid records aren't trusted or deleted
  });
});
