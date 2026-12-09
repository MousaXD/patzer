// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider, useSearchParams } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), studyDay: '2026-11-12' }));
vi.mock('../api', () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock('../lib/openingTrainer', async (original) => ({
  ...await original<typeof import('../lib/openingTrainer')>(),
  localDay: () => mocks.studyDay,
}));
vi.mock('../state/auth', () => ({ useAuth: Object.assign(() => ({ user: { id: 17, profile: { board_theme: 'green' } } }),{getState:()=>({user:{id:17}})}) }));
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
  mocks.get.mockImplementation((url: string) => {
    if (url === '/api/tactics/stats') return Promise.resolve(stats);
    if (url.startsWith('/api/tactics/next')) return Promise.resolve({ puzzle });
    if (url.startsWith('/api/tactics/daily')) return Promise.resolve({ day: '2026-11-12', puzzle, done: null, streak: 0 });
    throw new Error(`Unexpected API GET: ${url}`);
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('Lichess tactic puzzle attempt persistence', () => {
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

  it('retains the first failed attempt for retry and unlocks the theme picker only after acknowledgment', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce((_url,body)=>Promise.resolve({rated:true,rating_before:1200,rating_after:1142,operation_id:body.operation_id,verification:'self_reported'}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.solution' }));
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('Your first puzzle attempt was not confirmed');
    expect(mocks.post).toHaveBeenCalledWith('/api/tactics/attempt', expect.objectContaining({ id: puzzle.id, solved: false,owner_id:17,operation_id:expect.any(String) }));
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
