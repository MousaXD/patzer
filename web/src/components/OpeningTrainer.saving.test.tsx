// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { createHash, webcrypto } from 'node:crypto';
const mocks = vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),del:vi.fn(),day:'2026-12-09'}));
vi.mock('../api',()=>({api:mocks}));
vi.mock('../lib/openingTrainer',async original=>({...await original<typeof import('../lib/openingTrainer')>(),localDay:()=>mocks.day}));
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string,opts?:{defaultValue?:string})=>opts?.defaultValue??key})}));
vi.mock('../lib/sounds',()=>({soundForMove:vi.fn(),inferMoveFlagsFromSan:vi.fn()}));
vi.mock('./ChessBoard',()=>({default:({onMove,movable}: {onMove:(uci:string)=>void;movable:boolean})=><>
  <button disabled={!movable} onClick={()=>onMove('e2e4')}>Play e4</button>
  <button disabled={!movable} onClick={()=>onMove('d2d4')}>Play d4</button>
</>}));
import OpeningTrainer,{trainerQueryKey} from './OpeningTrainer';
import {clearOpeningPending,markOpeningPendingConflict,openingPendingState,
  restoreOpeningPending,retainOpeningPending,type OpeningPending} from '../lib/openingSaveRecovery';
import { useAuth, type User } from '../state/auth';
const user=(id:number,incarnation='account-'+id)=>({id,created_at:incarnation,username:'fixture'+id,role:'user',profile:{board_theme:'green'}} as User);
const line={id:'fixture',eco:'A00',name:'Fixture opening',moves:['e4'],color:'white'};
const item={id:42,revision:7,line_id:null,line_name:'Fixture',color:'white',moves:[],fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',misses:1,streak:0};
const pendingScope={owner:1,incarnation:'account-1'};
const pending=(operation_id='12345678-1234-4234-8234-123456789abc'):Extract<OpeningPending,{kind:'miss'}>=>({kind:'miss',body:{
  operation_id,owner_id:1,moves:['e4'],color:'white',line_name:'Private opening',today:'2026-12-09',
}});
const storageNotice=(key:string|null)=>act(()=>window.dispatchEvent(new StorageEvent('storage',{key,storageArea:localStorage})));
function mount(){
 const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
 const router=createMemoryRouter([{path:'/',element:<><Link to="/home">Global Home</Link><OpeningTrainer repertoirePrefix={null} onClearRepertoire={()=>{}}/></>},{path:'/home',element:<p>Home reached</p>}],{initialEntries:['/']});
 render(<StrictMode><QueryClientProvider client={qc}><RouterProvider router={router}/></QueryClientProvider></StrictMode>);
 return {qc,router};
}
beforeEach(()=>{
 mocks.day='2026-12-09';
 useAuth.setState({user:user(1),loading:false});
 mocks.get.mockImplementation((url:string)=>{
  if(url.startsWith('/api/openings/trainer/review?'))return Promise.resolve({items:[item]});
  if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
  throw new Error('unexpected request '+url);
 });
});
afterEach(()=>{cleanup();vi.clearAllMocks();vi.unstubAllGlobals();localStorage.clear();sessionStorage.clear();useAuth.setState({user:null});});
async function drill(){
 fireEvent.click(await screen.findByRole('button',{name:/openings.trainer.lineNames.fixture|Fixture opening/}));
 fireEvent.click(screen.getByRole('button',{name:/openings.trainer.practiseNow/}));
}
async function review(){fireEvent.click(await screen.findByRole('button',{name:'openings.trainer.reviewStart'}));await screen.findByRole('button',{name:'Play e4'});}
describe('opening save acknowledgements',()=>{
 it('refreshes an idle opening picker on a new local day without sending a practice attempt',async()=>{
  const {qc}=mount();
  await screen.findByRole('button',{name:'Check saved opening attempts (read only)'});
  await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>String(url).includes('/api/openings/trainer?today=2026-12-09'))).toBe(true));
  mocks.day='2026-12-10';
  act(()=>window.dispatchEvent(new Event('focus')));
  await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>String(url).includes('/api/openings/trainer?today=2026-12-10'))).toBe(true));
  const keys=qc.getQueryCache().findAll({queryKey:['opening-trainer',1,'account-1']}).map(q=>q.queryKey);
  expect(keys.some(k=>k.includes('2026-12-09'))).toBe(true);
  expect(keys.some(k=>k.includes('2026-12-10'))).toBe(true);
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('pins a running opening drill to its original study day across midnight and identical manual retry',async()=>{
  mocks.post.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ok:true});
  mount();await drill();
  mocks.day='2026-12-10';
  act(()=>window.dispatchEvent(new Event('focus')));
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({today:'2026-12-09',owner_id:1,operation_id:expect.any(String)});
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
  expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
 });
 it('isolates opening trainer caches for account incarnations sharing a numeric owner',()=>{
  expect(trainerQueryKey(1,'2026-12-09','old-account')).not.toEqual(trainerQueryKey(1,'2026-12-09','recreated-account'));
  expect(trainerQueryKey(1,'2026-12-09','old-account',1)).not.toEqual(trainerQueryKey(1,'2026-12-09','old-account',2));
  expect(trainerQueryKey(1,'2026-12-09','old-account').slice(0,2)).toEqual(['opening-trainer',1]);
 });
 it('lists committed opening attempts only after a manual GET, with no new practice or private move payload',async()=>{
  const receipt={operation_id:'12345678-1234-4234-8234-123456789abc',kind:'review_answer',
    result:'correct',study_day:'2026-12-08',card_id:42,counted:true,recorded_at:'2026-12-09 09:00:00'};
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?')){
      const query=new URL(url,'https://example.test').searchParams;
      expect(query.get('owner_id')).toBe('1');
      expect(query.get('account_created_at')).toBe('account-1');
      expect(query.has('operation_id')).toBe(false);
      return Promise.resolve({receipts:[receipt],limit:20,unavailable_count:1});
    }
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error('unexpected request '+url);
  });
  mount();
  await screen.findByRole('button',{name:'Check saved opening attempts (read only)'});
  expect(mocks.get.mock.calls.some(([url])=>url.startsWith('/api/openings/trainer/receipts?'))).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Check saved opening attempts (read only)'}));
  await screen.findByRole('region',{name:'Committed opening receipts'});
  expect(screen.getByText(/Original study day:/)).toBeTruthy();
  expect(screen.getByText(/Review answered correctly/)).toBeTruthy();
  expect(screen.getByText(/Counted review/)).toBeTruthy();
  expect(screen.getByText(/stored receipts could not be displayed safely/)).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
  expect(screen.queryByText(/e2e4/)).toBeNull();
 });
 it('checks a previous dispatched miss by exact canonical hash without another POST',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  mocks.post.mockImplementationOnce(()=>new Promise(()=>{}));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
  const original=mocks.post.mock.calls[0]![1] as {operation_id:string;owner_id:number;moves:string[];color:string;line_name:string;today:string};
  cleanup();
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?')){
      const query=new URL(url,'https://example.test').searchParams;
      const expected=createHash('sha256').update(JSON.stringify(['miss',{operation_id:original.operation_id,
        owner_id:original.owner_id,moves:original.moves,color:original.color,line_name:original.line_name,today:original.today}])).digest('hex');
      expect(query.get('request_hash')).toBe(expected);
      expect(query.get('operation_id')).toBe(original.operation_id);
      expect(query.get('account_created_at')).toBe('account-1');
      return Promise.resolve({state:'confirmed',receipt:{operation_id:original.operation_id,kind:'drill_miss',result:'queued',
        card_id:42,study_day:original.today,counted:false,recorded_at:'2026-12-09 09:00:00'}});
    }
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Check original server receipt (read only)'}));
  await screen.findByText(/Previous opening save acknowledged/);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
 });
 it('keeps an original pending command after missing GET and blocks a conflicting hash retry',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  mocks.post.mockRejectedValueOnce(new Error('offline'));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  cleanup();
  let status=404;
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))return Promise.reject(Object.assign(new Error(status===404?'not_found':'payload_mismatch'),{status}));
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  const button=await screen.findByRole('button',{name:'Check original server receipt (read only)'});
  expect(mocks.post).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  await screen.findByText(/No committed receipt for this operation/);
  expect(localStorage.length).toBe(1);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  status=409;
  fireEvent.click(button);
  await screen.findByText(/different saved command/);
  expect(screen.queryByRole('button',{name:'Retry original save'})).toBeNull();
  expect(localStorage.length).toBe(1);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Continue without confirmation'}));
  expect(localStorage.length).toBe(0);
 });
 it('keeps a committed payload mismatch blocked across remount and account-incarnation changes',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const original=pending();
  expect(retainOpeningPending(pendingScope,original)).toBe(true);
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))return Promise.reject(Object.assign(new Error('HTTP 409'),
      {status:409,data:{state:'payload_mismatch'}}));
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
  await screen.findByText(/different saved command/);
  expect(openingPendingState(pendingScope,original)).toBe('conflict');
  expect(screen.queryByRole('button',{name:'Retry original save'})).toBeNull();
  cleanup();
  mount();
  expect(await screen.findByText(/different saved command/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Retry original save'})).toBeNull();
  expect((screen.getByRole('button',{name:'Check original server receipt (read only)'}) as HTMLButtonElement).disabled).toBe(true);
  act(()=>useAuth.getState().setUser(user(1,'reincarnated')));
  await screen.findByRole('button',{name:'Check saved opening attempts (read only)'});
  expect(screen.queryByText(/different saved command/)).toBeNull();
  act(()=>useAuth.getState().setUser(user(1)));
  expect(await screen.findByText(/different saved command/)).toBeTruthy();
  expect(openingPendingState(pendingScope,original)).toBe('conflict');
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Continue without confirmation'}));
  expect(openingPendingState(pendingScope,original)).toBe('absent');
 });
 it('does not mistake a revoked account 409 for an exact command hash conflict',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const original=pending();
  retainOpeningPending(pendingScope,original);
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))
      return Promise.reject(Object.assign(new Error('account_changed'),{status:409,data:{error:'account_changed'}}));
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
  await screen.findByText(/Could not verify the committed receipt/);
  expect(openingPendingState(pendingScope,original)).toBe('present');
  expect(screen.getByRole('button',{name:'Retry original save'})).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('persists an explicit retry POST operation conflict without issuing a second retry',async()=>{
  const original=pending();
  retainOpeningPending(pendingScope,original);
  mocks.post.mockRejectedValueOnce(Object.assign(new Error('operation_conflict'),{status:409}));
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Retry original save'}));
  await screen.findByText(/different saved command/);
  expect(openingPendingState(pendingScope,original)).toBe('conflict');
  expect(mocks.post).toHaveBeenCalledTimes(1);
  cleanup();
  mount();
  expect(await screen.findByText(/different saved command/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Retry original save'})).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
 });
 it('reacts to a separate tab adding and removing a private pending command without network activity',async()=>{
  mount();
  await screen.findByRole('button',{name:'Check saved opening attempts (read only)'});
  const original=pending();
  retainOpeningPending(pendingScope,original);
  storageNotice(localStorage.key(0));
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.get.mock.calls.some(([url])=>url.startsWith('/api/openings/trainer/receipts?'))).toBe(false);
  clearOpeningPending(pendingScope,original);
  storageNotice('patzer.opening.pending.v1:'+JSON.stringify([1,'account-1'])+':'+original.body.operation_id);
  expect(await screen.findByRole('button',{name:'Check saved opening attempts (read only)'})).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('holds a live drill on screen when another tab adds a pending command, then recovers it on exit',async()=>{
  mount();await drill();
  const original=pending();
  retainOpeningPending(pendingScope,original);
  storageNotice(localStorage.key(0));
  expect(screen.queryByRole('region',{name:'Previous opening saves'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.otherLine'}));
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('ignores an old read-only receipt after another tab discards or replaces that operation',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const old=pending();
  retainOpeningPending(pendingScope,old);
  let resolve!: (value:unknown)=>void;
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))return new Promise(res=>{resolve=res;});
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
  await waitFor(()=>expect(resolve).toBeTypeOf('function'));
  clearOpeningPending(pendingScope,old);
  const replacement={...old,body:{...old.body,moves:['d4']}};
  retainOpeningPending(pendingScope,replacement);
  storageNotice(localStorage.key(0));
  await screen.findByRole('region',{name:'Previous opening saves'});
  await act(async()=>resolve({state:'confirmed',receipt:{operation_id:old.body.operation_id,kind:'drill_miss',
    result:'queued',study_day:old.body.today,card_id:42,counted:false,recorded_at:'2026-12-09 09:00:00'}}));
  expect(openingPendingState(pendingScope,replacement)).toBe('present');
  expect(screen.queryByText(/Previous opening save acknowledged/)).toBeNull();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('fences a late original-session result even after the same account signs out and back in',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const original=pending();
  retainOpeningPending(pendingScope,original);
  let resolve!: (value:unknown)=>void;
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))return new Promise(res=>{resolve=res;});
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
  await waitFor(()=>expect(resolve).toBeTypeOf('function'));
  act(()=>{
    useAuth.getState().setUser(null);
    useAuth.getState().setUser(user(1));
  });
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  await act(async()=>resolve({state:'confirmed',receipt:{operation_id:original.body.operation_id,kind:'drill_miss',
    result:'queued',study_day:original.body.today,card_id:42,counted:false,recorded_at:'2026-12-09 09:00:00'}}));
  expect(openingPendingState(pendingScope,original)).toBe('present');
  expect(screen.queryByText(/Previous opening save acknowledged/)).toBeNull();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('ignores old manual history GET results after account incarnation changes',async()=>{
  let resolve!: (value:unknown)=>void;
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?'))return new Promise(res=>{resolve=res;});
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Check saved opening attempts (read only)'}));
  await waitFor(()=>expect(resolve).toBeTypeOf('function'));
  act(()=>useAuth.getState().setUser(user(1,'recreated-account')));
  await screen.findByRole('button',{name:'Check saved opening attempts (read only)'});
  await act(async()=>resolve({receipts:[{operation_id:'12345678-1234-4234-8234-123456789abc',
    kind:'drill_miss',result:'queued',card_id:42,study_day:'2026-12-09',counted:false,recorded_at:'2026-12-09 09:00:00'}],
    limit:20,unavailable_count:0}));
  expect(screen.queryByText('Drill miss saved')).toBeNull();
  expect(mocks.post).not.toHaveBeenCalled();
 });
 it('blocks a live drill save if another tab marks the exact operation as conflicting before manual retry',async()=>{
  mocks.post.mockRejectedValueOnce(Error('offline'));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByText(/Some missed moves were not confirmed/);
  const [original]=restoreOpeningPending(pendingScope);
  expect(original).toBeDefined();
  expect(markOpeningPendingConflict(pendingScope,original!)).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText(/different saved command/);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(openingPendingState(pendingScope,original!)).toBe('conflict');
 });
 it('blocks a live drill operation when the server reports an immutable operation conflict',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('operation_conflict'));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByText(/different saved command/);
  const [original]=restoreOpeningPending(pendingScope);
  expect(openingPendingState(pendingScope,original!)).toBe('conflict');
  expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
 });
 it('blocks a live review retry when the persisted operation becomes a conflict in a second tab',async()=>{
  mocks.post.mockRejectedValueOnce(Error('offline'));
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  await screen.findByText(/Your review progress has not been counted/);
  const [original]=restoreOpeningPending(pendingScope);
  expect(original?.kind).toBe('review');
  expect(markOpeningPendingConflict(pendingScope,original!)).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText(/different saved command/);
  expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
 });
 it('preserves a mismatch for one pending operation while checking a different one',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  const scope={owner:1,incarnation:'account-1'};
  const ids=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];
  for(const operation_id of ids)expect(retainOpeningPending(scope,{kind:'miss',body:{
    operation_id,owner_id:1,moves:['e4'],color:'white',line_name:'Line',today:'2026-12-09',
  }})).toBe(true);
  mocks.get.mockImplementation((url:string)=>{
    if(url.startsWith('/api/openings/trainer/receipts?')){
      const uuid=new URL(url,'https://example.test').searchParams.get('operation_id');
      return Promise.reject(Object.assign(new Error(uuid===ids[0]?'payload_mismatch':'not_found'),
        {status:uuid===ids[0]?409:404}));
    }
    if(url.startsWith('/api/openings/trainer?'))return Promise.resolve({lines:[line],learned_after:3,due:1,learning:1,learned:0});
    throw Error(url);
  });
  mount();
  const checks=await screen.findAllByRole('button',{name:'Check original server receipt (read only)'});
  fireEvent.click(checks[0]!);
  await screen.findByText(/different saved command/);
  expect(screen.getAllByRole('button',{name:'Retry original save'})).toHaveLength(1);
  fireEvent.click(checks[1]!);
  await screen.findByText(/No committed receipt for this operation/);
  expect(screen.getByText(/different saved command/)).toBeTruthy();
  expect(screen.getAllByRole('button',{name:'Retry original save'})).toHaveLength(1);
  expect(mocks.post).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(2);
 });
 it('restores a dispatched miss after tab closure, requiring explicit retry of the original command',async()=>{
  mocks.post.mockImplementationOnce(()=>new Promise(()=>{})).mockResolvedValueOnce({ok:true});
  mount();await drill();
  // No command exists merely from selecting or attempting the line.
  expect(localStorage.length).toBe(0);
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
  const first=mocks.post.mock.calls[0];
  expect(localStorage.length).toBe(1);
  cleanup();sessionStorage.clear(); // a new tab has no session memory
  mount();
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/original study day/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Retry original save'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
  expect(mocks.post.mock.calls[1]).toEqual(first);
  await screen.findByText(/Previous opening save acknowledged/);
  expect(localStorage.length).toBe(0);
 });
 it('restores the exact failed review receipt with its original revision and first-try flag',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({correct:true,expected_san:'e4',expected_uci:'e2e4',streak:1,learned:false});
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  await screen.findByRole('alert');
  const original=mocks.post.mock.calls[0];
  expect(original[1]).toMatchObject({revision:7,first:true,uci:'e2e4',owner_id:1,operation_id:expect.any(String)});
  expect(localStorage.length).toBe(1);
  cleanup();
  mount();
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Retry original save'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
  expect(mocks.post.mock.calls[1]).toEqual(original);
  await screen.findByText(/Previous opening save acknowledged/);
  expect(localStorage.length).toBe(0);
 });
 it('does not expose or replay another incarnation of the same numeric owner and only dismisses browser state',async()=>{
  mocks.post.mockImplementationOnce(()=>new Promise(()=>{}));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
  cleanup();
  useAuth.setState({user:user(1,'recreated-account')});
  mount();
  expect(await screen.findByRole('button',{name:/Fixture opening/})).toBeTruthy();
  expect(screen.queryByRole('region',{name:'Previous opening saves'})).toBeNull();
  expect(localStorage.length).toBe(1);
  cleanup();
  useAuth.setState({user:user(1)});
  mount();
  expect(await screen.findByRole('region',{name:'Previous opening saves'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Continue without confirmation'}));
  await screen.findByRole('button',{name:/Fixture opening/});
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
 });
 it('does not claim failed misses are queued; retries the identical operation after completion',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ok:true});
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  expect(screen.queryByText('openings.trainer.doneMissed')).toBeNull();
  expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({moves:['e4'],owner_id:1,operation_id:expect.any(String)});
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText('openings.trainer.doneMissed');
  expect(mocks.post.mock.calls[0]).toEqual(mocks.post.mock.calls[1]);
 });
 it('blocks navigation while a save is unconfirmed and permits explicit leave',async()=>{
  mocks.post.mockRejectedValue(new Error('queue_full'));
  const {router}=mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Global Home'));
  await screen.findByRole('button',{name:'Stay and save'});
  expect(router.state.location.pathname).toBe('/');
  fireEvent.click(screen.getByRole('button',{name:'Leave without confirmation'}));
  await screen.findByText('Home reached');
 });
 it('does not let a failed review answer turn into a different attempt; same payload can retry',async()=>{
  mocks.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({correct:true,expected_san:'e4',expected_uci:'e2e4',streak:1,learned:false});
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  await screen.findByRole('alert');
  expect((screen.getByRole('button',{name:'Play d4'}) as HTMLButtonElement).disabled).toBe(true);
  expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({owner_id:1,revision:7,uci:'e2e4',first:true});
  fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
  await screen.findByText('openings.trainer.correct');
  expect(mocks.post.mock.calls[0]).toEqual(mocks.post.mock.calls[1]);
 });
 it('treats a stale review as unrecorded and never retries it blindly',async()=>{
  mocks.post.mockRejectedValue(new Error('stale_review'));
  mount();await review();
  fireEvent.click(screen.getByRole('button',{name:'Play e4'}));
  expect((await screen.findByRole('alert')).textContent).toContain('This review item changed');
  expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  expect(screen.queryByText('openings.trainer.correct')).toBeNull();
 });
 it('remounts on account switch and ignores the old request acknowledgement',async()=>{
  let resolve!: (x:unknown)=>void;
  mocks.post.mockReturnValueOnce(new Promise(res=>{resolve=res;}));
  mount();await drill();
  fireEvent.click(screen.getByRole('button',{name:'openings.trainer.showMove'}));
  await screen.findByText('Saving missed moves…');
  act(()=>useAuth.setState({user:user(2)}));
  await screen.findByRole('button',{name:/Fixture opening/});
  await act(async()=>resolve({ok:true}));
  expect(screen.queryByText('openings.trainer.doneMissed')).toBeNull();
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.get.mock.calls.some(([url])=>url.includes('owner_id=2'))).toBe(true);
 });
});
