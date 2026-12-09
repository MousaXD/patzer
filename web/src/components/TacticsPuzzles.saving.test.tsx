// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider, useSearchParams } from 'react-router-dom';
import {createHash,webcrypto} from 'node:crypto';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), studyDay: '2026-11-12', owner: 17, incarnation: 'fixture-created-at', epoch:0,
}));
vi.mock('../api', () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock('../lib/openingTrainer', async (original) => ({
  ...await original<typeof import('../lib/openingTrainer')>(),
  localDay: () => mocks.studyDay,
}));
vi.mock('../state/auth', () => {
  const state = () => ({ sessionEpoch:mocks.epoch,user: { id: mocks.owner, created_at: mocks.incarnation,
    profile: { board_theme: 'green' } } });
  return { useAuth: Object.assign(state, { getState: state }) };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }) }));
vi.mock('../lib/sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));
vi.mock('./ChessBoard', () => ({ default: ({ onMove }: { onMove: (uci: string) => void }) => (
  <button type="button" onClick={() => onMove('e2g2')}>Play solution</button>
) }));

import TacticsPuzzles from './TacticsPuzzles';

// A legal two-ply position shipped in Patzer's Lichess CC0 puzzle collection.
const puzzle = {
  id: 'l2IPm', fen: 'rkr5/pbpQ1R2/1p6/3PpB2/8/2P3Pp/P3q2P/3R3K w - - 4 28',
  moves: ['f5g4', 'e2g2'], rating: 1181, themes: ['mate', 'mateIn1'],
};
const stats = { rating: 1200, provisional: false, best: 1200, played: 0, solved: 0, recent: [], total: 3000 };

function Harness() {
  const [params, setParams] = useSearchParams();
  return <>
    <Link to="/">Global Home</Link>
    <Link to="/train?tab=puzzles&daily=1">Daily shortcut</Link>
    <TacticsPuzzles daily={params.get('daily') === '1'} onLeaveDaily={() => setParams({ tab: 'puzzles' })} />
  </>;
}

let currentClient: QueryClient;
function mount(daily = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  currentClient = client;
  const router = createMemoryRouter([
    { path: '/train', element: <Harness /> },
    { path: '/', element: <div>Home reached</div> },
  ], { initialEntries: [daily ? '/train?tab=puzzles&daily=1' : '/train?tab=puzzles'] });
  render(<StrictMode><QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
  return router;
}

beforeEach(() => {
  mocks.studyDay = '2026-11-12';
  mocks.owner = 17;
  mocks.incarnation = 'fixture-created-at';mocks.epoch=0;
  mocks.get.mockImplementation((url: string) => {
    if (url === '/api/tactics/stats') return Promise.resolve(stats);
    if (url.startsWith('/api/tactics/next')) return Promise.resolve({ puzzle });
    if (url.startsWith('/api/tactics/daily')) return Promise.resolve({ day: '2026-11-12', puzzle, done: null, streak: 0 });
    throw new Error(`Unexpected API GET: ${url}`);
  });
});
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('Lichess tactic puzzle attempt persistence', () => {
  it('reads committed historical receipts from another device without a local command or any POST',async()=>{
    const op='00000000-0000-4000-8000-000000000999';
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.startsWith('/api/tactics/next'))return Promise.resolve({puzzle});
      if(url.startsWith('/api/tactics/receipts'))return Promise.resolve({limit:20,receipts:[{
        operation_id:op,puzzle_id:puzzle.id,mode:'daily',study_day:'2026-11-12',
        reported_solved:false,verification:'self_reported',rated:false,daily_counted:true,
        recall_counted:null,recorded_at:'2026-11-12 09:00:00',
      }]});
      throw Error(`Unexpected request ${url}`);
    });
    mount();
    expect(screen.queryByRole('region',{name:'Committed tactic receipts'})).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Check saved attempts (read only)'}));
    expect(await screen.findByRole('region',{name:'Committed tactic receipts'})).toBeTruthy();
    expect(screen.getByText(/reported missed/)).toBeTruthy();
    expect(screen.getByText(/daily result recorded/)).toBeTruthy();
    const readUrl=mocks.get.mock.calls.find(([url])=>typeof url==='string'&&url.startsWith('/api/tactics/receipts'))?.[0] as string;
    expect(readUrl).toContain('owner_id=17');
    expect(readUrl).toContain('account_created_at=fixture-created-at');
    expect(readUrl).not.toContain('operation_id'); // no request body on another device
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('does not accept a previous session history reply after same-account session replacement',async()=>{
    let resolve!:(value:unknown)=>void;
    const pending=new Promise(r=>{resolve=r;});
    const fallback=mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((url:string)=>url.startsWith('/api/tactics/receipts?')?pending:fallback(url));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved attempts (read only)'}));
    await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>url.startsWith('/api/tactics/receipts?'))).toBe(true));
    mocks.epoch++;
    await act(async()=>{resolve({limit:20,receipts:[{operation_id:'00000000-0000-4000-8000-000000000999',puzzle_id:puzzle.id,mode:'daily',study_day:'2026-11-12',reported_solved:false,verification:'self_reported',rated:false,daily_counted:true,recall_counted:null,recorded_at:'2026-11-12 09:00:00'}]});await pending;});
    expect(screen.queryByRole('region',{name:'Committed tactic receipts'})).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('checks a durable pending operation by exact SHA-256 before clearing it, with no retry or new credit',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    let firstBody:Record<string,unknown>|null=null;
    mocks.post.mockImplementationOnce((_url,body)=>{
      firstBody=body;return Promise.reject(new Error('offline'));
    });
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.startsWith('/api/tactics/next'))return Promise.resolve({puzzle});
      if(url.startsWith('/api/tactics/receipts')){
        const params=new URL(url,'https://fixture.test').searchParams;
        const command=firstBody!;
        const expectedHash=createHash('sha256').update(JSON.stringify({
          id:command.id,solved:command.solved,owner_id:command.owner_id,operation_id:command.operation_id,
        })).digest('hex');
        expect(params.get('operation_id')).toBe(command.operation_id);
        expect(params.get('request_hash')).toBe(expectedHash);
        expect(params.get('owner_id')).toBe('17');
        expect(params.get('account_created_at')).toBe('fixture-created-at');
        return Promise.resolve({state:'confirmed',receipt:{
          operation_id:command.operation_id,puzzle_id:command.id,mode:'regular',study_day:null,
          reported_solved:command.solved,verification:'self_reported',rated:true,daily_counted:null,
          recall_counted:null,recorded_at:'2026-11-12 12:00:00',
        }});
      }
      throw Error(`Unexpected request ${url}`);
    });
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    await screen.findByRole('alert');
    expect(localStorage.length).toBe(1);
    cleanup();sessionStorage.clear();
    mount();
    expect(await screen.findByRole('region',{name:'Previous tactic save'})).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Check original server receipt (read only)'}));
    expect(await screen.findByText(/Previous save confirmed/)).toBeTruthy();
    expect(localStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('-58')).toBeNull();
  });

  it('preserves pending commands after missing or conflicting read-only lookups without replaying unknown requests',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    let response=404;
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.startsWith('/api/tactics/next'))return Promise.resolve({puzzle});
      if(url.startsWith('/api/tactics/receipts'))return Promise.reject(Object.assign(new Error(response===404?'not_found':'payload_mismatch'),{status:response}));
      throw Error(url);
    });
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    await screen.findByRole('alert');
    cleanup();sessionStorage.clear();mount();
    fireEvent.click(screen.getByRole('button',{name:'Check original server receipt (read only)'}));
    expect(await screen.findByText(/No committed receipt exists/)).toBeTruthy();
    expect(localStorage.length).toBe(1);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    response=409;
    fireEvent.click(screen.getByRole('button',{name:'Check original server receipt (read only)'}));
    expect(await screen.findByText(/request hash differs/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Retry previous save'})).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(1);
    fireEvent.click(screen.getByRole('button',{name:'Continue without confirmation'}));
    expect(localStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('offers manual same-tab reload recovery for the exact dispatched operation, never auto-submits or awards replay mastery', async () => {
    mocks.post.mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce((_url, body) => Promise.resolve({
        rated: true, rating_before: 1200, rating_after: 1142,
        operation_id: body.operation_id, verification: 'self_reported',
      }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    const dispatched = mocks.post.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(dispatched).toMatchObject({ owner_id: 17, solved: false, operation_id: expect.any(String) });
    expect(sessionStorage.length).toBe(1);

    cleanup(); // browser reload inside the same tab; storage survives
    mount();
    expect(await screen.findByRole('region', { name: 'Previous tactic save' })).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1); // never automatically resend
    expect(screen.queryByRole('button', { name: 'train.puzzles.solution' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry previous save' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(await screen.findByText(/Previous save confirmed/)).toBeTruthy();
    expect(screen.queryByText('-58')).toBeNull(); // old receipt is not new mastery
    expect(sessionStorage.length).toBe(0);
  });

  it('restores a daily command in a new tab with empty session storage and never rebases yesterday’s result', async()=>{
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>Promise.resolve({rated:true,rating_before:1200,rating_after:1200,
        operation_id:body.operation_id,verification:'self_reported',day:body.daily,daily_counted:false}));
    mount(true);
    expect(localStorage.length).toBe(0);
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    await screen.findByRole('alert');
    const sent=mocks.post.mock.calls[0];
    expect(sent[1]).toMatchObject({daily:'2026-11-12',owner_id:17});
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(localStorage.key(0)!)).not.toContain(puzzle.fen);
    cleanup();
    sessionStorage.clear(); // simulate a closed tab, not just a same-tab reload
    mocks.studyDay='2026-11-13';
    mount(true);
    expect(await screen.findByText(/Original study day:/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Retry previous save'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(sent);
    expect(await screen.findByText(/Previous save confirmed/)).toBeTruthy();
    expect(localStorage.length).toBe(0);
    expect(screen.queryByText('-58')).toBeNull();
  });

  it('blocks global navigation during a deliberate recovered retry, then releases it after the receipt', async () => {
    let accept!: (body: unknown) => void;
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url, body) => new Promise(resolve => {
        accept = data => resolve({ ...data as object, operation_id: body.operation_id,
          verification: 'self_reported' });
      }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    cleanup();
    const router = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry previous save' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect((screen.getByRole('button', { name: 'Continue without confirmation' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    expect(router.state.location.pathname).toBe('/train');
    expect(screen.getByRole('alertdialog', { name: 'Previous attempt still saving' })).toBeTruthy();
    accept({ rated: true, rating_before: 1200, rating_after: 1142 });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(sessionStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('ignores a late recovered receipt after unmount and account-incarnation change', async () => {
    let accept!: (body: unknown) => void;
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url, body) => new Promise(resolve => {
        accept = data => resolve({ ...data as object, operation_id: body.operation_id,
          verification: 'self_reported' });
      }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    cleanup();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry previous save' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    cleanup();
    mocks.incarnation = 'recreated-account-same-id';
    accept({ rated: true, rating_before: 1200, rating_after: 1142 });
    mount();
    expect(await screen.findByRole('button', { name: 'train.puzzles.solution' })).toBeTruthy();
    expect(screen.queryByText(/Previous save confirmed/)).toBeNull();
    expect(sessionStorage.length).toBe(1); // older incarnation retains its retry
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('isolates recovery by account incarnation even when a new account reuses the numeric id', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    expect(sessionStorage.length).toBe(1);
    cleanup();
    mocks.incarnation = 'recreated-account-same-id';
    mount();
    expect(screen.queryByRole('region', { name: 'Previous tactic save' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'train.puzzles.solution' })).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(1); // do not erase old history
    cleanup();
    mocks.incarnation = 'fixture-created-at';mocks.epoch=0;
    mount();
    expect(await screen.findByRole('region', { name: 'Previous tactic save' })).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('retains the original recall day and signed offer through reload and a definitive stale rejection', async () => {
    const first = { day: '2026-11-12', cutoff_utc: '2026-11-12 00:00:00',
      digest: 'a'.repeat(64), offer: 'b'.repeat(64) };
    const following = { ...first, day: '2026-11-13',
      cutoff_utc: '2026-11-13 00:00:00', offer: 'c'.repeat(64) };
    let offer = first;
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/tactics/stats') return Promise.resolve(stats);
      return Promise.resolve({ puzzle, recall: url.includes('recall=1') ? offer : null, recall_enabled: true });
    });
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(Object.assign(new Error('recall_stale'), { status: 409 }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Unrated recall' }));
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    const sent = mocks.post.mock.calls[0]?.[1];
    expect(sent).toMatchObject({ recall: first });
    cleanup();
    mocks.studyDay = '2026-11-13';
    offer = following;
    mount();
    expect(await screen.findByText(/Original recall day:/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry previous save' }));
    await screen.findByRole('alert');
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(screen.queryByText(/Previous save confirmed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry previous save' })).toBeNull();
    expect(sessionStorage.length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue without confirmation' }));
    expect(await screen.findByRole('button', { name: 'train.puzzles.solution' })).toBeTruthy();
    expect(sessionStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('retries a previous-day daily assignment without replacing its saved operation or day', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url, body) => Promise.resolve({
        rated: true, rating_before: 1200, rating_after: 1200,
        operation_id: body.operation_id, verification: 'self_reported',
        day: '2026-11-12', daily_counted: false,
      }));
    mount(true);
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    const first = mocks.post.mock.calls[0]?.[1];
    expect(first).toMatchObject({ daily: '2026-11-12', owner_id: 17 });
    cleanup();
    mocks.studyDay = '2026-11-13';
    mount(true);
    expect(await screen.findByText(/Original study day:/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry previous save' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(await screen.findByText(/Previous save confirmed/)).toBeTruthy();
    expect(sessionStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('pins a server recall offer across midnight and a same-puzzle refetch, including an exact failed-save retry', async () => {
    const oldOffer = { day: '2026-11-12', digest: 'a'.repeat(64), offer: 'b'.repeat(64), cutoff_utc: '2026-11-12 00:00:00' };
    const newOffer = { ...oldOffer, day: '2026-11-13', offer: 'c'.repeat(64), cutoff_utc: '2026-11-13 00:00:00' };
    let reads = 0;
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/tactics/stats') return Promise.resolve(stats);
      if (url.includes('recall=1')) {
        reads++;
        return Promise.resolve({ puzzle, recall: reads === 1 ? oldOffer : newOffer, recall_enabled: true });
      }
      return Promise.resolve({ puzzle });
    });
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url, body) => Promise.resolve({ rated: false, rating_before: 1200,
        rating_after: 1200, verification: 'self_reported', operation_id: body.operation_id,
        recall_day: oldOffer.day, recall_counted: true, due_on: '2026-11-14' }));

    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Unrated recall' }));
    await waitFor(() => expect(reads).toBe(1));
    mocks.studyDay = '2026-11-13';
    await currentClient.invalidateQueries({ queryKey: ['tactics-next'] });
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ owner_id: 17, recall: oldOffer });
    await currentClient.invalidateQueries({ queryKey: ['tactics-next'] });
    await waitFor(() => expect(reads).toBe(3));
    expect(mocks.post).toHaveBeenCalledTimes(1); // refetch never auto-submits
    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByText(/Unrated recall saved/)).toBeTruthy();
  });

  it('keeps a daily assignment and in-flight acknowledgment pinned across a midnight refetch, then fetches a fresh day on return', async () => {
    let dailyReads = 0;
    let acknowledge!: (data: unknown) => void;
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/tactics/stats') return Promise.resolve(stats);
      if (url.startsWith('/api/tactics/daily')) {
        dailyReads++;
        const day = dailyReads === 1 ? '2026-11-12' : '2026-11-13';
        return Promise.resolve({ day, puzzle, done: null, streak: 0, timezone: 'UTC' });
      }
      return Promise.resolve({ puzzle });
    });
    mocks.post.mockImplementation((_url, body) => new Promise(resolve => {
      acknowledge = data => resolve({ ...data as object, operation_id: body.operation_id,
        verification: 'self_reported' });
    }));

    mount(true);
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ daily: '2026-11-12' });
    mocks.studyDay = '2026-11-13';
    await currentClient.invalidateQueries({ queryKey: ['tactics-daily-play'] });
    await waitFor(() => expect(dailyReads).toBe(2));
    expect(mocks.post).toHaveBeenCalledTimes(1);

    acknowledge({ rated: true, rating_before: 1200, rating_after: 1142,
      day: '2026-11-12', daily_counted: false });
    expect(await screen.findByText(/This study day already has a recorded result/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'train.puzzles.daily.more' })[0]!);
    fireEvent.click(screen.getByRole('link', { name: 'Daily shortcut' }));
    await waitFor(() => expect(mocks.get.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('/api/tactics/daily?today=2026-11-13'))).toBe(true));
  });

  it('fetches current daily state on same-day reentry without automatically saving',async()=>{
    let dailyReads=0;
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.startsWith('/api/tactics/daily')){
        dailyReads++;
        return Promise.resolve({day:'2026-11-12',puzzle,done:dailyReads>1?{solved:true}:null,streak:dailyReads>1?1:0});
      }
      return Promise.resolve({puzzle});
    });
    mount(true);
    await screen.findByRole('button',{name:'train.puzzles.solution'});
    expect(dailyReads).toBe(1);
    fireEvent.click(screen.getAllByRole('button',{name:'train.puzzles.daily.more'})[0]!);
    await screen.findByRole('button',{name:'Unrated recall'});
    fireEvent.click(screen.getByRole('link',{name:'Daily shortcut'}));
    await screen.findByText('train.puzzles.daily.already');
    expect(dailyReads).toBe(2);
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('loads a fresh recall assignment after a definitive stale rejection rather than resending the old offer',async()=>{
    const offer={day:'2026-12-09',digest:'a'.repeat(64),offer:'b'.repeat(64),cutoff_utc:'2026-12-09 00:00:00'};
    let recallReads=0;
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.includes('recall=1')){recallReads++;return Promise.resolve({puzzle,recall:{...offer,offer:(recallReads===1?'b':'c').repeat(64)},recall_enabled:true});}
      return Promise.resolve({puzzle});
    });
    mocks.post.mockRejectedValueOnce(Object.assign(new Error('recall_stale'),{status:409}));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Unrated recall'}));
    await waitFor(()=>expect(recallReads).toBeGreaterThan(0));
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    const warning=await screen.findByRole('alert');expect(warning.textContent).toContain('This attempt was not recorded');
    expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({recall:offer});
    fireEvent.click(screen.getByRole('button',{name:'Load current assignment'}));
    await waitFor(()=>expect(recallReads).toBeGreaterThan(1));
    await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('continues after an unsaved regular puzzle without recording a rating or replaying the same puzzle', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/tactics/stats') return Promise.resolve(stats);
      if (url.startsWith('/api/tactics/next')) return Promise.resolve({ puzzle: url.includes('skip=l2IPm') ? null : puzzle });
      if (url.startsWith('/api/tactics/daily')) return Promise.resolve({ day: '2026-11-12', puzzle, done: null, streak: 0 });
      throw new Error(`Unexpected API GET: ${url}`);
    });
    mocks.post.mockRejectedValue(new Error('offline'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    await screen.findByText('train.puzzles.shownDone');
    fireEvent.click(screen.getByRole('button', { name: 'Continue without saving (result may not count)' }));
    expect(await screen.findByText('No more unskipped puzzles in this session')).toBeTruthy();
    expect(screen.queryByText('train.puzzles.allDone')).toBeNull();
    expect(mocks.get.mock.calls.some(([url]) => typeof url === 'string' && url.includes('skip=l2IPm'))).toBe(true);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry skipped puzzles' }));
    expect(await screen.findByRole('button', { name: 'train.puzzles.solution' })).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('does not inherit a previous incarnation’s skipped puzzles under a recycled numeric account ID',async()=>{
    mocks.get.mockImplementation((url:string)=>{
      if(url==='/api/tactics/stats')return Promise.resolve(stats);
      if(url.startsWith('/api/tactics/next'))return Promise.resolve({puzzle:url.includes('skip=l2IPm')?null:puzzle});
      if(url.startsWith('/api/tactics/daily'))return Promise.resolve({day:mocks.studyDay,puzzle,done:null,streak:0});
      throw Error('unexpected request '+url);
    });
    mocks.post.mockRejectedValue(new Error('offline'));
    const router=mount();
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    await screen.findByRole('alert');
    await screen.findByText('train.puzzles.shownDone');
    fireEvent.click(screen.getByRole('button',{name:'Continue without saving (result may not count)'}));
    await screen.findByText('No more unskipped puzzles in this session');
    mocks.incarnation='recreated-account';mocks.epoch=1;
    await act(async()=>{await router.navigate('/train?tab=puzzles&changed-session=1');});
    expect(await screen.findByRole('button',{name:'train.puzzles.solution'})).toBeTruthy();
    expect(mocks.get.mock.calls.some(([url])=>String(url).startsWith('/api/tactics/next?skip=l2IPm'))).toBe(true);
    const scoped=Array.from(currentClient.getQueryCache().getAll()).filter(q=>q.queryKey[0]==='tactics-next'&&
      q.queryKey.includes('recreated-account'));
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every(q=>!String(q.queryKey[4]).includes('l2IPm'))).toBe(true);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('retains the first failed attempt for retry and unlocks the theme picker only after acknowledgment', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce((_url,body)=>Promise.resolve({rated:true,rating_before:1200,rating_after:1142,operation_id:body.operation_id,verification:'self_reported'}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('Your first puzzle attempt was not confirmed');
    expect(mocks.post).toHaveBeenCalledWith('/api/tactics/attempt', expect.objectContaining({ id: puzzle.id, solved: false,owner_id:17,operation_id:expect.any(String) }),{headers:{'X-Patzer-Account-Created-At':mocks.incarnation}});
    expect((screen.getByRole('button', { name: 'train.puzzles.themes.fork' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('train.puzzles.notRated')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]?.[1]).toEqual(mocks.post.mock.calls[0]?.[1]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect((screen.getByRole('button', { name: 'train.puzzles.themes.fork' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('suspends global navigation during a pending save until the server acknowledges the first result', async () => {
    let accept!: (result: unknown) => void;
    mocks.post.mockImplementation((_url,body) => new Promise((resolve) => { accept = result=>resolve({...result as object,operation_id:body.operation_id,verification:'self_reported'}); }));
    const router = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.hint' }));
    expect(await screen.findByRole('status')).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    expect(router.state.location.pathname).toBe('/train');
    expect(screen.getByRole('alertdialog', { name: 'Your puzzle attempt is not saved yet' })).toBeTruthy();

    accept({ rated: true, rating_before: 1200, rating_after: 1142 });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('preserves a daily attempt during failed navigation and permits explicitly leaving unconfirmed', async () => {
    mocks.post.mockRejectedValue(new Error('offline'));
    const router = mount(true);
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    await screen.findByRole('alert');
    await screen.findByText('train.puzzles.shownDone');
    const more = screen.getAllByRole('button', { name: 'train.puzzles.daily.more' });
    expect((more.at(-1) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ id: puzzle.id, solved: false, daily: '2026-11-12',owner_id:17,operation_id:expect.any(String) });
    fireEvent.click(more[0]!);
    const dialog = screen.getByRole('alertdialog', { name: 'Your puzzle attempt is not saved yet' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(router.state.location.search).toContain('daily=1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue without saving (result may not count)' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=puzzles'));
    await waitFor(() => expect(mocks.get.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes(`/api/tactics/next?skip=${puzzle.id}`))).toBe(true));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});
