// @vitest-environment happy-dom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';

const mocks=vi.hoisted(()=>({
  get:vi.fn(),post:vi.fn(),owner:7,incarnation:'account-first',epoch:0,
}));
vi.mock('../api',()=>({api:{get:mocks.get,post:mocks.post}}));
vi.mock('../state/auth',()=>{
  const state=()=>({sessionEpoch:mocks.epoch,user:{id:mocks.owner,created_at:mocks.incarnation}});
  return {useAuth:Object.assign(state,{getState:state})};
});
vi.mock('react-i18next',()=>({useTranslation:()=>({t:(key:string,v?:Record<string,unknown>)=>{
  if(key==='backgroundJobs.game')return `Saved game #${v?.id}`;
  if(key==='backgroundJobs.cancelFor')return `Cancel game #${v?.id}`;
  if(key==='backgroundJobs.progressLabel')return `Progress game #${v?.id}`;
  if(key==='backgroundJobs.progress')return `${v?.done} / ${v?.total} plies (not saved)`;
  if(key==='backgroundJobs.counts')return `${v?.queued} queued, ${v?.running} running, ${v?.retry} retry, ${v?.cancel_requested} cancelling`;
  if(key==='backgroundJobs.activeTotal')return `${v?.total} active total`;
  if(key==='backgroundJobs.more')return `Only ${v?.shown} recent jobs shown`;
  return key;
}})}));

import BackgroundAnalysisJobs,{backgroundJobsRefreshInterval,parseBackgroundJobs} from './BackgroundAnalysisJobs';

const uuid1='11111111-1111-4111-8111-111111111111';
const uuid2='22222222-2222-4222-8222-222222222222';
const uuid3='33333333-3333-4333-8333-333333333333';
const uuid4='44444444-4444-4444-8444-444444444444';
const job=(game_id:number,state:'queued'|'running'|'retry'|'cancel_requested'|'cancelled'|'complete'|'obsolete'='queued',operation_id=uuid1)=>({
  game_id,requested_at:1765000000000,operation_id,state,failures:0,
  next_attempt_at:null,depth:14 as const,can_request:false,
  progress_done:null,progress_total:null,
});
const list=(jobs:ReturnType<typeof job>[],active_count=jobs.filter(j=>['queued','running','retry','cancel_requested'].includes(j.state)).length,has_more=false)=>
  ({jobs,active_count,has_more});

function mount(){
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const view=()=><QueryClientProvider client={client}>
    <MemoryRouter><BackgroundAnalysisJobs/></MemoryRouter>
  </QueryClientProvider>;
  const page=render(view());
  return {...page,client,rerenderJobs:()=>page.rerender(view())};
}

beforeEach(()=>{
  mocks.owner=7;mocks.incarnation='account-first';mocks.epoch=0;
  mocks.get.mockReset().mockResolvedValue(list([]));
  mocks.post.mockReset();
});
afterEach(()=>cleanup());

describe('bounded owner-scoped background-analysis statuses',()=>{
  it('validates the bounded metadata contract rather than turning malformed/oversized reads into an empty queue',()=>{
    expect(parseBackgroundJobs(list([]))).toMatchObject({jobs:[],active_count:0,has_more:false});
    expect(backgroundJobsRefreshInterval(undefined)).toBe(false);
    expect(backgroundJobsRefreshInterval(list([]))).toBe(false);
    expect(backgroundJobsRefreshInterval(list([job(1,'complete')]))).toBe(false);
    expect(backgroundJobsRefreshInterval(list([job(1,'queued')]))).toBe(10_000);
    expect(()=>parseBackgroundJobs({jobs:Array.from({length:41},(_,i)=>job(i+1)),active_count:41,has_more:true})).toThrow();
    expect(()=>parseBackgroundJobs({jobs:[job(1),job(1)],active_count:2,has_more:false})).toThrow();
    expect(()=>parseBackgroundJobs({jobs:[{...job(1),operation_id:'not-an-id'}],active_count:1,has_more:false})).toThrow();
    expect(()=>parseBackgroundJobs({jobs:[job(1)],active_count:0,has_more:false})).toThrow();
    expect(()=>parseBackgroundJobs({jobs:[],active_count:1,has_more:true})).toThrow();
    expect(()=>parseBackgroundJobs({jobs:[],active_count:'0',has_more:false})).toThrow();
  });

  it('lists real statuses, the visible state counts, server-wide active count, Review links and only valid running progress',async()=>{
    const jobs=[
      job(11,'queued',uuid1),
      {...job(12,'running',uuid2),progress_done:7,progress_total:42,pgn:'PRIVATE SHOULD NEVER APPEAR'},
      {...job(13,'retry',uuid3),next_attempt_at:1765100000000,failures:2,progress_done:10,progress_total:20},
      job(14,'cancel_requested',uuid4),
      {...job(15,'complete',uuid1),progress_done:42,progress_total:42},
    ];
    mocks.get.mockResolvedValue(list(jobs as ReturnType<typeof job>[],6,true));
    mount();
    expect(await screen.findByText('Saved game #11')).toBeTruthy();
    expect(screen.getByText(/1 queued, 1 running, 1 retry, 1 cancelling/)).toBeTruthy();
    expect(screen.getByText(/6 active total/)).toBeTruthy();
    expect(screen.getByText('Only 5 recent jobs shown')).toBeTruthy();
    expect(screen.getByText('7 / 42 plies (not saved)')).toBeTruthy();
    expect(screen.queryByText('10 / 20 plies (not saved)')).toBeNull();
    expect(screen.queryByText('42 / 42 plies (not saved)')).toBeNull();
    const bar=screen.getByRole('progressbar',{name:'Progress game #12'});
    expect(bar.getAttribute('aria-valuenow')).toBe('7');
    expect(bar.getAttribute('aria-valuemax')).toBe('42');
    expect(screen.getAllByRole('link',{name:'backgroundJobs.review'}).map(x=>x.getAttribute('href'))).toEqual(
      ['/review/11','/review/12','/review/13','/review/14','/review/15']);
    expect(screen.queryByText('PRIVATE SHOULD NEVER APPEAR')).toBeNull();
    expect(screen.getAllByRole('button',{name:/Cancel game/})).toHaveLength(3);
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.get.mock.calls[0]![0]).toBe('/api/analyze/background');
    expect(mocks.get.mock.calls[0]![1]).toMatchObject({headers:{'X-Patzer-Account-Created-At':'account-first'},signal:expect.anything()});
  });

  it('never fabricates a successful empty state on a failed or corrupt read, and refresh retries only GET',async()=>{
    mocks.get.mockResolvedValueOnce({jobs:Array.from({length:41},(_,i)=>job(i+1)),active_count:41,has_more:true})
      .mockResolvedValueOnce(list([]));
    mount();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','backgroundJobs.loadError');
    expect(screen.queryByText('backgroundJobs.empty')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'backgroundJobs.refresh'}));
    expect(await screen.findByText('backgroundJobs.empty')).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('cancels only the exact displayed operation after a deliberate click; a successful read is never an enqueue',async()=>{
    const queued=job(12,'queued',uuid2),cancelling=job(12,'cancel_requested',uuid2);
    let acknowledge!:(response:unknown)=>void;
    let afterCancel=false;
    mocks.get.mockImplementation(()=>Promise.resolve(list([afterCancel?cancelling:queued])));
    mocks.post.mockImplementationOnce(()=>new Promise(resolve=>{acknowledge=resolve;}));
    mount();
    await screen.findByText('Saved game #12');
    const action=screen.getByRole('button',{name:'Cancel game #12'});
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(action);fireEvent.click(action);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith('/api/analyze/background/12/cancel',
      {operation_id:uuid2},{headers:{'X-Patzer-Account-Created-At':'account-first'},signal:expect.anything()});
    expect(action).toHaveProperty('disabled',true);
    afterCancel=true;
    await act(async()=>acknowledge(cancelling));
    await screen.findByText('backgroundAnalysis.cancel_requested');
    expect(screen.queryByRole('button',{name:'Cancel game #12'})).toBeNull();
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('retains exactly the old UUID for a user-initiated retry after uncertain cancellation, without background replay',async()=>{
    const queued=job(11,'running',uuid1);
    mocks.get.mockResolvedValue(list([queued]));
    mocks.post.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(job(11,'cancel_requested',uuid1));
    mount();
    await screen.findByText('Saved game #11');
    fireEvent.click(screen.getByRole('button',{name:'Cancel game #11'}));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','backgroundJobs.cancelUnconfirmed');
    expect(screen.getByRole('button',{name:'Cancel game #11'}).textContent).toBe('backgroundJobs.retryCancel');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Cancel game #11'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]![0]).toBe(mocks.post.mock.calls[0]![0]);
    expect(mocks.post.mock.calls[1]![1]).toEqual(mocks.post.mock.calls[0]![1]);
  });

  it('treats an operation conflict as a blocked cancellation until a read-only refresh',async()=>{
    mocks.get.mockResolvedValue(list([job(11)]));
    mocks.post.mockRejectedValueOnce(Object.assign(Error('analysis_intent_conflict'),{status:409}));
    mount();
    await screen.findByText('Saved game #11');
    fireEvent.click(screen.getByRole('button',{name:'Cancel game #11'}));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','backgroundJobs.cancelConflict');
    expect(screen.getByRole('button',{name:'Cancel game #11'})).toHaveProperty('disabled',true);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'backgroundJobs.refresh'}));
    await waitFor(()=>expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('does not carry an old operation conflict onto a new exact operation for that game',async()=>{
    mocks.get.mockResolvedValue(list([job(11,'queued',uuid1)]));
    mocks.post.mockRejectedValueOnce(Object.assign(Error('analysis_intent_conflict'),{status:409}))
      .mockResolvedValueOnce(job(11,'cancelled',uuid2));
    const page=mount();
    await screen.findByText('Saved game #11');
    fireEvent.click(screen.getByRole('button',{name:'Cancel game #11'}));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','backgroundJobs.cancelConflict');
    act(()=>page.client.setQueryData(['background-jobs',7,'account-first',0],list([job(11,'queued',uuid2)])));
    const updated=screen.getByRole('button',{name:'Cancel game #11'});
    await waitFor(()=>expect(updated).toHaveProperty('disabled',false));
    fireEvent.click(updated);
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]![1]).toEqual({operation_id:uuid2});
    expect(mocks.post.mock.calls[0]![1]).toEqual({operation_id:uuid1});
  });

  it('never shows the previous account incarnation’s status after a same-ID replacement and late response',async()=>{
    let resolveOld!:(data:unknown)=>void;
    mocks.get.mockImplementation(()=>mocks.incarnation==='account-first'
      ?new Promise(resolve=>{resolveOld=resolve;})
      :Promise.resolve(list([job(100,'queued',uuid2)])));
    const page=mount();
    expect(await screen.findByText('backgroundJobs.loading')).toBeTruthy();
    mocks.incarnation='replacement';mocks.epoch=1;
    act(()=>page.rerenderJobs());
    expect(await screen.findByText('Saved game #100')).toBeTruthy();
    await act(async()=>resolveOld(list([job(11,'queued',uuid1)])));
    expect(screen.queryByText('Saved game #11')).toBeNull();
    expect(screen.getByText('Saved game #100')).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(page.client.getQueryData(['background-jobs',7,'replacement',1])).toBeDefined();
  });

  it('aborts a pending cancellation on account replacement and never accepts the old acknowledgement as the new player',async()=>{
    let resolveCancel!:(data:unknown)=>void;
    mocks.get.mockImplementation(()=>Promise.resolve(list([job(mocks.incarnation==='account-first'?11:100)])));
    mocks.post.mockImplementation(()=>new Promise(resolve=>{resolveCancel=resolve;}));
    const page=mount();
    await screen.findByText('Saved game #11');
    fireEvent.click(screen.getByRole('button',{name:'Cancel game #11'}));
    mocks.incarnation='replacement';mocks.epoch=1;
    act(()=>page.rerenderJobs());
    expect(await screen.findByText('Saved game #100')).toBeTruthy();
    await act(async()=>resolveCancel(job(11,'cancel_requested')));
    expect(screen.queryByText('backgroundJobs.cancelAcknowledged')).toBeNull();
    expect(screen.queryByText('Saved game #11')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});
