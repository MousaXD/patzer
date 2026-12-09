// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { Chess } from 'chess.js';
import { createHash, webcrypto } from 'node:crypto';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), day:"2026-12-08",owner:17,incarnation:'fixture-account-created',epoch:0 }));
vi.mock('../api', () => ({ api: {
  get:(url:string,...args:unknown[])=>url==='/api/analyze/background'
    ?Promise.resolve({jobs:[],active_count:0,has_more:false})
    :mocks.get(url,...args),
  post: mocks.post,
} }));
vi.mock('../state/auth', () => {
  const state=()=>({sessionEpoch:mocks.epoch,user:{id:mocks.owner,created_at:mocks.incarnation,profile:{board_theme:'green'}}});
  return {useAuth:Object.assign(state,{getState:state})};
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }) }));
vi.mock('../lib/sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));
vi.mock('../components/BetaBadge', () => ({ default: () => null }));
vi.mock('../components/TacticsPuzzles', () => ({ default: () => null }));
vi.mock('../components/CoachPanel', () => ({ default: () => null }));
vi.mock('../components/ChessBoard', () => ({ default: ({ onMove, fen, movable }: { onMove: (uci: string) => void; fen: string; movable: boolean }) => (
  <>
    <output data-testid="board-fen">{fen}</output>
    <button type="button" disabled={!movable} onClick={() => onMove('e2e4')}>Play e4</button>
    <button type="button" disabled={!movable} onClick={() => onMove('g1f3')}>Play Nf3</button>
  </>
) }));

vi.mock('../lib/openingTrainer',async importOriginal=>({...await importOriginal<typeof import('../lib/openingTrainer')>(),localDay:()=>mocks.day}));
import Train from './Train';
let lastClient:QueryClient;

const puzzle = {
  game_id: 101, ply: 1, source_revision: 0, analysis_generation: 1, analysis_epoch:1,
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  side_to_move: 'white', played_san: 'd4', played_uci: 'd2d4',
  best_san: 'e4', best_uci: 'e2e4', best_pv: ['e4'],
  line: ['e2e4'], line_san: ['e4'],
  classification: 'miss', centipawn_loss: 300,
  eval_before_cp: null, eval_after_cp: null,
  end_time: '2026-11-01', white: 'QA', black: 'Bot', review: true,
};
const afterNf3=(()=>{const board=new Chess(puzzle.fen);board.move('Nf3');return board.fen();})();

function mount(path = '/train') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  lastClient=qc;
  const router = createMemoryRouter([
    { path: '/train', element: <><Link to="/">Global Home</Link><Train /></> },
    { path: '/', element: <div>Home reached</div> },
  ], { initialEntries: [path] });
  render(<StrictMode><QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider></StrictMode>);
  return router;
}

beforeEach(() => {
  mocks.day='2026-12-08';
  mocks.owner=17;
  mocks.incarnation='fixture-account-created';mocks.epoch=0;
  mocks.get.mockImplementation((url: string) => {
    if (url.startsWith('/api/train/next')) return Promise.resolve({ puzzle, due: 0 });
    if (url.startsWith('/api/train/stats')) return Promise.resolve({ total: 1, solved: 0, failed: 0, accuracy: 0, due: 0 });
    if (url === '/api/coach/status') return Promise.resolve({ configured: false });
    throw new Error(`Unexpected request: ${url}`);
  });
});

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('personal puzzle attempt persistence', () => {
  it('reports only verified exhausted coverage, without claiming that practice guarantees future performance',async()=>{
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve({puzzle:null,due:0,scan_incomplete:false,scan_cursor:null,awaiting_analysis:0});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:0,solved:0,failed:0,accuracy:0,due:0});
      throw Error(url);
    });
    mount();
    await screen.findByText('No current eligible personal positions');
    expect(screen.getByText(/No current eligible personal positions were found/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('a pattern you stop repeating in real games');
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('never calls a bounded unfinished scan caught up and advances only by an explicit continuation click',async()=>{
    const reads:string[]=[];
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next')){
        reads.push(url);
        return Promise.resolve(url.includes('scan_cursor=signed-batch-2')?{puzzle,due:0}:
          {puzzle:null,due:0,scan_incomplete:true,scan_cursor:'signed-batch-2',scanned_games:128});
      }
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:0,solved:0,failed:0,accuracy:0,due:0});
      if(url==='/api/coach/status')return Promise.resolve({configured:false});
      throw Error('unexpected '+url);
    });
    mount();
    expect(await screen.findByText('More saved games remain to be checked for practice.')).toBeTruthy();
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(screen.queryByText(/Your games have more lessons to uncover/)).toBeNull();
    await act(async()=>{await Promise.resolve();});
    expect(reads).toHaveLength(1);
    expect(mocks.post).not.toHaveBeenCalled();
    const continueButton=screen.getByRole('button',{name:'Continue checking saved games'});
    expect(continueButton.className).toContain('min-h-11');
    fireEvent.click(continueButton);
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    expect(reads).toHaveLength(2);
    expect(new URL(reads[1]!,'https://example.test').searchParams.get('scan_cursor')).toBe('signed-batch-2');
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('shows an awaiting-analysis state only once a complete bounded continuation establishes it',async()=>{
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve(url.includes('scan_cursor=page2')
        ?{puzzle:null,due:0,scan_incomplete:false,scan_cursor:null,awaiting_analysis:4}
        :{puzzle:null,due:0,scan_incomplete:true,scan_cursor:'page2',scanned_games:128,awaiting_analysis:999});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:0,solved:0,failed:0,accuracy:0,due:0});
      throw Error(url);
    });
    mount();
    await screen.findByText('More saved games remain to be checked for practice.');
    expect(screen.queryByText('Your games have more lessons to uncover')).toBeNull();
    expect(screen.queryByText('No current eligible personal positions')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Continue checking saved games'}));
    expect(await screen.findByText('Your games have more lessons to uncover')).toBeTruthy();
    expect(screen.getByText(/saved games still need a current analysis/)).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('does not forward malformed continuation tokens or call a partial search complete',async()=>{
    let reads=0;
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next')){reads++;return Promise.resolve({puzzle:null,due:0,scan_incomplete:true,scan_cursor:null,scanned_games:128});}
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:0,solved:0,failed:0,accuracy:0,due:0});
      throw Error(url);
    });
    mount();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('The next scan page is unavailable'));
    expect(screen.queryByRole('button',{name:'Continue checking saved games'})).toBeNull();
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(reads).toBe(1);
    fireEvent.click(screen.getByRole('button',{name:'Check again from the beginning'}));
    await waitFor(()=>expect(reads).toBe(2));
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('discards a late scan page from an older incarnation even when the numeric owner ID is reused',async()=>{
    let resolveOldPage!:(response:unknown)=>void;
    const pendingPage=new Promise(resolve=>{resolveOldPage=resolve;});
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next')){
        if(mocks.incarnation==='recreated-same-id')return Promise.resolve({puzzle,due:0});
        if(url.includes('scan_cursor=old-token'))return pendingPage;
        return Promise.resolve({puzzle:null,due:0,scan_incomplete:true,scan_cursor:'old-token',scanned_games:128});
      }
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:1,solved:0,failed:0,accuracy:0,due:0});
      if(url==='/api/coach/status')return Promise.resolve({configured:false});
      throw Error(url);
    });
    const router=mount();
    await screen.findByText('More saved games remain to be checked for practice.');
    fireEvent.click(screen.getByRole('button',{name:'Continue checking saved games'}));
    await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>String(url).includes('scan_cursor=old-token'))).toBe(true));
    mocks.incarnation='recreated-same-id';mocks.epoch=1;
    await act(async()=>{await router.navigate('/train?new-session=1');});
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    await act(async()=>resolveOldPage({puzzle:null,due:0,scan_incomplete:false,scan_cursor:null,awaiting_analysis:0}));
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(screen.getByRole('button',{name:'Play e4'})).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('confirms an exact closed-tab command by hash without posting a second attempt',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    mocks.post.mockRejectedValueOnce(Error('lost acknowledgement'));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    const c=mocks.post.mock.calls[0]![1];
    cleanup();sessionStorage.clear();mocks.day='2026-12-09';
    const fallback=mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((url:string)=>{
      if(!url.startsWith('/api/train/receipts?'))return fallback(url);
      const q=new URL(url,'https://fixture.test').searchParams;
      expect(q.get('owner_id')).toBe('17');expect(q.get('account_created_at')).toBe(mocks.incarnation);
      expect(q.get('operation_id')).toBe(c.operation_id);
      expect(q.get('request_hash')).toBe(createHash('sha256').update(JSON.stringify({game_id:c.game_id,ply:c.ply,source_revision:c.source_revision,analysis_generation:c.analysis_generation,analysis_epoch:c.analysis_epoch,solved:c.solved,attempted_uci:c.attempted_uci,today:c.today,owner_id:c.owner_id,operation_id:c.operation_id,played_line:c.played_line})).digest('hex'));
      return Promise.resolve({state:'confirmed',receipt:{operation_id:c.operation_id,game_id:c.game_id,ply:c.ply,study_day:c.today,reported_solved:true,verification:'canonical_line',counted:true,done:true,recorded_at:'2026-12-08 10:00:00'}});
    });
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
    expect(await screen.findByText(/Previous practice save confirmed/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);expect(localStorage.length).toBe(0);
  });
  it('shows committed history on request on a fresh browser, not a new solve',async()=>{
    const fallback=mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((url:string)=>url.startsWith('/api/train/receipts?')?Promise.resolve({receipts:[{operation_id:'00000000-0000-4000-8000-000000000999',game_id:101,ply:1,study_day:'2026-12-08',reported_solved:true,verification:'verified_alternative',counted:false,done:true,recorded_at:'2026-12-08 10:00:00'}],limit:20}):fallback(url));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved attempts (read only)'}));
    expect(await screen.findByText(/Checked alternative position/)).toBeTruthy();
    expect(screen.getByText(/Not counted/)).toBeTruthy();expect(mocks.post).not.toHaveBeenCalled();
  });
  it('does not publish old-session history after a same-account session replacement',async()=>{
    let resolve!:(value:unknown)=>void;
    const pending=new Promise(r=>{resolve=r;});
    const fallback=mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((url:string)=>url.startsWith('/api/train/receipts?')?pending:fallback(url));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved attempts (read only)'}));
    await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>url.startsWith('/api/train/receipts?'))).toBe(true));
    mocks.epoch++;
    await act(async()=>{resolve({receipts:[{operation_id:'00000000-0000-4000-8000-000000000999',game_id:101,ply:1,study_day:'2026-12-08',reported_solved:true,verification:'verified_alternative',counted:false,done:true,recorded_at:'2026-12-08 10:00:00'}],limit:20});await pending;});
    expect(screen.queryByText(/Checked alternative position/)).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('sends a keyboard-entered legal SAN as the same canonical practice line as dragging',async()=>{
    mocks.post.mockImplementation((_url,body)=>Promise.resolve({counted:true,done:true,due_on:null,
      operation_id:body.operation_id,verification:'canonical_line',completion_scope:'canonical_line_completed'}));
    mount();
    const input=await screen.findByRole('textbox',{name:'Play a move with your keyboard'});
    fireEvent.change(input,{target:{value:'e4'}});
    fireEvent.click(screen.getByRole('button',{name:'Play move'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
    expect(mocks.post.mock.calls[0]).toEqual(['/api/train/attempt',expect.objectContaining({
      solved:true,attempted_uci:'e2e4',played_line:['e2e4'],
    }),{headers:{'X-Patzer-Account-Created-At':mocks.incarnation}}]);
  });
  it('does not grade or save an invalid keyboard move',async()=>{
    mount();
    const input=await screen.findByRole('textbox',{name:'Play a move with your keyboard'});
    fireEvent.change(input,{target:{value:'Na9'}});
    fireEvent.click(screen.getByRole('button',{name:'Play move'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Enter a legal move');
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('recovers only an actually dispatched exact operation after same-tab reload, without auto-submit or fresh mastery',async()=>{
    let pending!:(result:unknown)=>void;
    mocks.post.mockImplementationOnce(()=>new Promise(resolve=>{pending=resolve;}))
      .mockImplementationOnce((_url,body)=>Promise.resolve({
        operation_id:body.operation_id,counted:true,done:true,due_on:null,verification:'canonical_line',
      }));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
    const first=mocks.post.mock.calls[0]![1] as Record<string,unknown>;
    expect(first).toMatchObject({owner_id:17,game_id:101,ply:1,source_revision:0,analysis_generation:1,
      analysis_epoch:1,today:'2026-12-08',played_line:['e2e4'],operation_id:expect.any(String)});
    expect(sessionStorage.length).toBe(1);
    cleanup(); // simulate same-tab reload; the first network result is unknown
    mocks.day='2026-12-09';
    mount();
    expect(await screen.findByRole('region',{name:'Previous personal practice save'})).toBeTruthy();
    expect(screen.getByText(/Original position:/)).toBeTruthy();
    expect(screen.getByText(/Original study day:/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('train.mine.learned')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Retry previous save'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(await screen.findByText(/Previous practice save confirmed/)).toBeTruthy();
    expect(screen.queryByText('train.mine.learned')).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(2);
    void pending; // retained request deliberately never completes
  });

  it('restores the exact dispatched personal attempt after a tab is closed, preserving the original study day',async()=>{
    mocks.post.mockImplementationOnce(()=>new Promise(()=>{}))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:true,due_on:null,
        operation_id:body.operation_id,verification:'canonical_line'}));
    mount();
    expect(localStorage.length).toBe(0); // an offer is not a dispatched save
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
    const sent=mocks.post.mock.calls[0];
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(localStorage.key(0)!)).not.toContain(puzzle.fen);
    cleanup();
    sessionStorage.clear(); // a newly opened tab cannot read its predecessor's sessionStorage
    mocks.day='2026-12-09';
    mount();
    expect(await screen.findByRole('region',{name:'Previous personal practice save'})).toBeTruthy();
    expect(screen.getByText(/Original study day:/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Retry previous save'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(sent);
    expect(await screen.findByText(/Previous practice save confirmed/)).toBeTruthy();
    expect(localStorage.length).toBe(0);
    expect(screen.queryByText('train.mine.learned')).toBeNull();
  });

  it('preserves original signed target, evidence, operation and day even when current selection differs',async()=>{
    const offered={...puzzle,evidence_digest:'a'.repeat(64),study_day:'2026-12-08',study_offer:'b'.repeat(64)};
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve({puzzle:offered,due:0});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:1,solved:0,failed:0,accuracy:0,due:0});
      if(url==='/api/coach/status')return Promise.resolve({configured:false});
      throw Error(url);
    });
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>Promise.resolve({
        operation_id:body.operation_id,counted:true,done:true,due_on:null,verification:'canonical_line',
      }));
    mount('/train?game_id=101&ply=1&source_revision=0&analysis_generation=1&analysis_epoch=1');
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    const first=mocks.post.mock.calls[0]![1];
    expect(first).toMatchObject({game_id:101,ply:1,source_revision:0,analysis_generation:1,analysis_epoch:1,
      evidence_digest:'a'.repeat(64),study_day:'2026-12-08',study_offer:'b'.repeat(64),today:'2026-12-08'});
    cleanup();
    mocks.day='2026-12-09';
    mount('/train'); // the recovered command is NOT rebased onto this queue
    expect(await screen.findByRole('region',{name:'Previous personal practice save'})).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Retry previous save'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(sessionStorage.length).toBe(0);
  });

  it('fences a reused owner id by account incarnation without touching the older retry',async()=>{
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    expect(sessionStorage.length).toBe(1);
    cleanup();
    mocks.incarnation='recreated-account';
    mount();
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    expect(screen.queryByRole('region',{name:'Previous personal practice save'})).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(1);
    cleanup();
    mocks.incarnation='fixture-account-created';mocks.epoch=0;
    mount();
    expect(await screen.findByRole('region',{name:'Previous personal practice save'})).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('retains an exact rejected source/day command until explicitly discarded, never silently rebases',async()=>{
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(Object.assign(new Error('study_day_stale'),{status:409}));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    cleanup();
    mocks.day='2026-12-09';
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Retry previous save'}));
    const alert=await screen.findByRole('alert');
    expect(alert.textContent).toContain('The server rejected the original attempt');
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(screen.queryByRole('button',{name:'Retry previous save'})).toBeNull();
    expect(sessionStorage.length).toBe(1);
    fireEvent.click(screen.getByRole('button',{name:'Continue without confirmation'}));
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    expect(sessionStorage.length).toBe(0);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('blocks navigation for a pending recovered retry and accepts no late mutation after account switch',async()=>{
    let accept!:(result:unknown)=>void;
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>new Promise(resolve=>{
        accept=(result)=>resolve({...result as object,operation_id:body.operation_id});
      }));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    cleanup();
    const router=mount();
    fireEvent.click(await screen.findByRole('button',{name:'Retry previous save'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('link',{name:'Global Home'}));
    expect(router.state.location.pathname).toBe('/train');
    expect(screen.getByRole('alertdialog',{name:'Previous practice attempt still saving'})).toBeTruthy();
    cleanup();
    mocks.incarnation='recreated-account';
    accept({counted:true,done:true,due_on:null,verification:'canonical_line'});
    mount();
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    expect(screen.queryByText(/Previous practice save confirmed/)).toBeNull();
    expect(sessionStorage.length).toBe(1);
  });

  it('keeps the offered day and exact pending receipt through midnight and advances day only on explicit next',async()=>{
    let acknowledge!:(r:unknown)=>void;
    mocks.post.mockImplementationOnce(()=>new Promise(resolve=>{acknowledge=resolve;}));
    mount();
    const solve=await screen.findByRole('button',{name:'Play e4'});
    await waitFor(()=>expect(lastClient.getQueryData(['train-stats',17,mocks.incarnation,'2026-12-08',mocks.epoch])).toBeTruthy());
    mocks.day='2026-12-09';
    fireEvent.click(solve);
    await screen.findByText('Saving your practice result…');
    const body=mocks.post.mock.calls[0]![1];
    expect(body.today).toBe('2026-12-08');
    // A stats refetch triggers a parent render while the save is pending.
    act(()=>{lastClient.setQueryData(['train-stats',17,mocks.incarnation,'2026-12-08',mocks.epoch],{total:2,solved:0,failed:0,accuracy:0,due:0});});
    await screen.findByText('Saving your practice result…');
    expect(mocks.get.mock.calls.filter(([url])=>url.startsWith('/api/train/next')).every(([url])=>url.includes('today=2026-12-08'))).toBe(true);
    acknowledge({operation_id:body.operation_id,counted:true,done:true,due_on:null,verification:'canonical_line'});
    await screen.findByText('train.mine.learned');
    fireEvent.click(screen.getByRole('button',{name:/Next puzzle/}));
    await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>url.startsWith('/api/train/next?today=2026-12-09'))).toBe(true));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('shows a stale selected position rather than silently substituting a queue puzzle',async()=>{
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve(url.includes('game_id=101')?{puzzle:null,due:0,target_status:'stale'}:{puzzle,due:0});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:1,solved:0,failed:0,accuracy:0,due:0});
      if(url==='/api/coach/status')return Promise.resolve({configured:false});
      throw new Error(url);
    });
    mount('/train?game_id=101&ply=1&source_revision=0&analysis_generation=1&analysis_epoch=1');
    await screen.findByText(/This reviewed position has changed/);
    expect(screen.queryByTestId('board-fen')).toBeNull();
    expect(mocks.get.mock.calls.some(([url])=>url.includes('owner_id=17')&&url.includes('analysis_epoch=1'))).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Return to personal practice queue'}));
    await screen.findByRole('button',{name:'Play e4'});
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('keeps a successful-looking response without the matching receipt retryable', async()=>{
    mocks.post.mockResolvedValueOnce({counted:true,done:true,due_on:null,operation_id:'wrong',verification:'canonical_line'});
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    expect(screen.queryByText('train.mine.learned')).toBeNull();
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({owner_id:17,played_line:['e2e4'],operation_id:expect.any(String)});
    mocks.post.mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:true,due_on:null,operation_id:body.operation_id,verification:'canonical_line'}));
    fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
    await screen.findByText('train.mine.learned');
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  });
  it('continues past an unsaved attempt without relabeling the session as completed, and lets the player retry it', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url.startsWith('/api/train/next')) {
        return Promise.resolve({ puzzle: url.includes('skip=101%3A1') ? null : puzzle, due: 0 });
      }
      if (url.startsWith('/api/train/stats')) return Promise.resolve({ total: 0, solved: 0, failed: 0, accuracy: 0, due: 0 });
      if (url === '/api/coach/status') return Promise.resolve({ configured: false });
      throw new Error(`Unexpected request: ${url}`);
    });
    mocks.post.mockRejectedValue(new Error('offline'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play e4' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Continue without saving (this puzzle may repeat)' }));
    expect(await screen.findByText('No more unskipped puzzles in this session')).toBeTruthy();
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(mocks.get.mock.calls.some(([url]) => typeof url === 'string' && url.includes('skip=101%3A1'))).toBe(true);
    expect(mocks.post).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry skipped puzzles' }));
    expect(await screen.findByRole('button', { name: 'Play e4' })).toBeTruthy();
    expect(screen.queryByText('No more unskipped puzzles in this session')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('starts fresh day and skip session when a newly created account reuses the numeric owner ID',async()=>{
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve({
        puzzle:url.includes('skip=101%3A1')?null:puzzle,due:0});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:1,solved:0,failed:0,accuracy:0,due:0});
      if(url==='/api/coach/status')return Promise.resolve({configured:false});
      throw Error('unexpected '+url);
    });
    mocks.post.mockRejectedValue(new Error('offline'));
    const router=mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button',{name:'Continue without saving (this puzzle may repeat)'}));
    await screen.findByText('No more unskipped puzzles in this session');
    expect(mocks.get.mock.calls.some(([url])=>String(url).includes('skip=101%3A1'))).toBe(true);
    // Retain the mounted /train route; a recreated account must not inherit
    // the old session's skip filter or pre-midnight day.
    mocks.incarnation='new-account-same-id';mocks.epoch=1;mocks.day='2026-12-09';
    await act(async()=>{await router.navigate('/train?changed-session=1');});
    expect(await screen.findByRole('button',{name:'Play e4'})).toBeTruthy();
    await waitFor(()=>expect(mocks.get.mock.calls.some(([url])=>
      String(url).startsWith('/api/train/next?today=2026-12-09')&&!String(url).includes('skip='))).toBe(true));
    expect(lastClient.getQueryData(['train-stats',17,'new-account-same-id','2026-12-09',1])).toBeDefined();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('does not save an old-tab solve to a newly analyzed game and reloads the updated position', async () => {
    let updated = false;
    mocks.get.mockImplementation((url: string) => {
      if (url.startsWith('/api/train/next')) return Promise.resolve({
        puzzle: updated ? { ...puzzle, played_san: 'Nf3', classification: 'blunder', source_revision: 2, analysis_generation: 3 } : puzzle,
        due: 0,
      });
      if (url.startsWith('/api/train/stats')) return Promise.resolve({ total: 0, solved: 0, failed: 0, accuracy: 0, due: 0 });
      if (url === '/api/coach/status') return Promise.resolve({ configured: false });
      throw new Error(`Unexpected request: ${url}`);
    });
    mocks.post.mockRejectedValue(Object.assign(new Error('stale_puzzle'), { status: 409 }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play e4' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your attempt was not recorded for the new position');
    expect(screen.queryByRole('button', { name: 'Retry saving' })).toBeNull();
    expect((screen.getByRole('button', { name: /Next puzzle/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ source_revision: 0, analysis_generation: 1, solved: true });
    updated = true;
    fireEvent.click(screen.getByRole('button', { name: 'Load updated puzzle' }));
    expect(await screen.findByText('blunder')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('does not mark an obsolete alternative move wrong or submit an attempt', async () => {
    mocks.post.mockRejectedValue(Object.assign(new Error('stale_puzzle'), { status: 409 }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play Nf3' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your attempt was not recorded for the new position');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0]?.[0]).toBe('/api/train/check');
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ source_revision: 0, analysis_generation: 1, step: 0, uci: 'g1f3' });
    expect(screen.queryByText('train.puzzles.wrong')).toBeNull();
    expect(screen.queryByRole('button', { name: 'train.puzzles.hint' })).toBeNull();
  });

  it.each([
    { label: 'null verdict', response: { ok: null, engine: false }, error: undefined },
    { label: 'legacy engine failure', response: { ok: false, engine: false }, error: undefined },
    { label: 'contradictory engine failure', response: { ok: true, engine: false }, error: undefined },
    { label: 'malformed verdict', response: {}, error: undefined },
    { label: 'network failure', response: undefined, error: new Error('offline') },
    { label: 'busy engine', response: undefined, error: Object.assign(new Error('already_analyzing'), { status: 429 }) },
  ])('keeps the first attempt clean and retryable after $label', async ({ response, error }) => {
    if (error) mocks.post.mockRejectedValueOnce(error);
    else mocks.post.mockResolvedValueOnce(response);
    mocks.post.mockImplementationOnce((_url,body)=>Promise.resolve({ok:true,operation_id:body.operation_id,alternative_receipt:'fixture-receipt',alternative_kind:'engine_estimate',completion_scope:'position_solved',result_fen:afterNf3}))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:true,due_on:null,operation_id:body.operation_id,verification:body.alternative_receipt?'verified_alternative':body.played_line?'canonical_line':'self_reported',...(body.alternative_receipt?{alternative_kind:'engine_estimate'}:{})}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play Nf3' }));
    await screen.findByText(/Move check unavailable/);
    expect(screen.getByTestId('board-fen').textContent).toBe(puzzle.fen);
    expect((screen.getByRole('button', { name: 'Play Nf3' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('train.puzzles.wrong')).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0]?.[0]).toBe('/api/train/check');

    fireEvent.click(screen.getByRole('button', { name: 'Play Nf3' }));
    await screen.findByText('train.mine.learned');
    expect(screen.queryByText(/Move check unavailable/)).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(3);
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    expect(mocks.post.mock.calls[2]).toEqual(['/api/train/attempt', expect.objectContaining({
      game_id: 101, ply: 1, solved: true, attempted_uci: 'g1f3',played_line:['g1f3'],alternative_receipt:'fixture-receipt',
      source_revision: 0, analysis_generation: 1,
    }),{headers:{'X-Patzer-Account-Created-At':mocks.incarnation}}]);
  });

  it('retries the receipt for an accepted alternative with the actual attempted move', async () => {
    mocks.post.mockImplementationOnce((_url,body)=>Promise.resolve({ok:true,operation_id:body.operation_id,alternative_receipt:'fixture-receipt',alternative_kind:'engine_estimate',completion_scope:'position_solved',result_fen:afterNf3}))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:true,due_on:null,operation_id:body.operation_id,verification:body.alternative_receipt?'verified_alternative':body.played_line?'canonical_line':'self_reported',...(body.alternative_receipt?{alternative_kind:'engine_estimate'}:{})}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play Nf3' }));
    await screen.findByRole('alert');
    expect(sessionStorage.length).toBe(1); // signed receipt includes private board FEN
    expect(localStorage.length).toBe(0); // never retain the signed board token across closed tabs
    expect(mocks.post.mock.calls[1]).toEqual(['/api/train/attempt', expect.objectContaining({
      solved: true, attempted_uci: 'g1f3',played_line:['g1f3'],alternative_receipt:'fixture-receipt',
    }),{headers:{'X-Patzer-Account-Created-At':mocks.incarnation}}]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await screen.findByText('train.mine.learned');
    expect(mocks.post.mock.calls[2]).toEqual(mocks.post.mock.calls[1]);
  });

  it('records an explicitly inferior alternative once, even after a later correct move', async () => {
    mocks.post.mockResolvedValueOnce({ ok: false })
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:false,due_on:'2026-11-13',operation_id:body.operation_id,verification:'self_reported',first_failure:{...body.first_failure,...(body.first_failure?.kind==='move'?{move_legal:true}:{})}}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play Nf3' }));
    await screen.findByText('train.puzzles.wrong');
    await screen.findByText('train.mine.comesBack');
    expect(mocks.post.mock.calls[1]).toEqual(['/api/train/attempt', expect.objectContaining({
      solved: false, attempted_uci: 'g1f3',
    }),{headers:{'X-Patzer-Account-Created-At':mocks.incarnation}}]);
    fireEvent.click(screen.getByRole('button', { name: 'Play e4' }));
    await screen.findByText('Correct!');
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('retries the same failed first attempt instead of changing its outcome', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:false,due_on:'2026-11-13',operation_id:body.operation_id,verification:'self_reported',first_failure:{...body.first_failure,...(body.first_failure?.kind==='move'?{move_legal:true}:{})}}));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'train.puzzles.hint' }));
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('Your first attempt was not saved');
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ game_id: 101, ply: 1, solved: false });
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({first_failure:{kind:'hint',step:0,prefix:[]}});
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({ source_revision: 0, analysis_generation: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]?.[1]).toEqual(mocks.post.mock.calls[0]?.[1]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('retains the later rejected move, its canonical prefix, and the exact retry command', async()=>{
    const original=mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation((url:string)=>url.startsWith('/api/train/next')
      ?Promise.resolve({puzzle:{...puzzle,line:['e2e4','e7e5','d1h5'],line_san:['e4','e5','Qh5']},due:0})
      :original(url));
    mocks.post.mockResolvedValueOnce({ok:false}).mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:false,due_on:'2026-11-13',operation_id:body.operation_id,verification:'self_reported',first_failure:{...body.first_failure,move_legal:true}}));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'Play e4'}));
    await waitFor(()=>expect((screen.getByRole('button',{name:'Play Nf3'}) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button',{name:'Play Nf3'}));
    await screen.findByRole('alert');
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({step:2,uci:'g1f3'});
    expect(mocks.post.mock.calls[1]?.[1]).toMatchObject({solved:false,attempted_uci:'g1f3',first_failure:{kind:'move',step:2,prefix:['e2e4','e7e5']}});
    fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
    await screen.findByText('train.mine.comesBack');
    expect(mocks.post.mock.calls[2]).toEqual(mocks.post.mock.calls[1]);
  });

  it('distinguishes a reveal from a hint and requires acknowledgement of the reported context',async()=>{
    mocks.post.mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:false,due_on:'2026-11-13',operation_id:body.operation_id,verification:'self_reported'}))
      .mockImplementationOnce((_url,body)=>Promise.resolve({counted:true,done:false,due_on:'2026-11-13',operation_id:body.operation_id,verification:'self_reported',first_failure:body.first_failure}));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'train.puzzles.solution'}));
    expect(mocks.post.mock.calls[0]?.[1]).toMatchObject({solved:false,first_failure:{kind:'reveal',step:0,prefix:[]}});
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
    await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  });

  it('blocks navigation while saving and does not promise a learned lesson before acknowledgment', async () => {
    let acknowledge!: (result: { counted: boolean; done: boolean; due_on: string | null }) => void;
    mocks.post.mockImplementation(() => new Promise((resolve) => { acknowledge = result=>resolve({...result,operation_id:mocks.post.mock.calls.at(-1)?.[1].operation_id,verification:'canonical_line'}); }));
    const router = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play e4' }));
    expect(await screen.findByText('Saving your practice result…')).toBeTruthy();
    expect(screen.queryByText('train.mine.learned')).toBeNull();
    expect((screen.getByRole('button', { name: /Next puzzle/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    expect(router.state.location.pathname).toBe('/train');
    expect(screen.getByRole('alertdialog', { name: 'Your practice attempt is not saved yet' })).toBeTruthy();

    acknowledge({ counted: true, done: true, due_on: null });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('requires a deliberate choice to leave when saving failed', async () => {
    mocks.post.mockRejectedValue(new Error('offline'));
    const router = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Play e4' }));
    await screen.findByRole('alert');
    expect((screen.getByRole('button', { name: /Next puzzle/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Continue without saving/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Your practice attempt is not saved yet' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/train');
    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});
