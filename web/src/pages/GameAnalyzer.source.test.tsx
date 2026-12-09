// @vitest-environment happy-dom
import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { Chess } from 'chess.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth, type User } from '../state/auth';

const harness = vi.hoisted(() => ({
  get: vi.fn(), patch: vi.fn(), postAnalysis: vi.fn(),
  commits: [] as { fen: string | null; cp: number | null; summary: string | null; arrows: string | null; coach: string | null }[],
}));
vi.mock('../api', () => ({ api: { get: harness.get, patch: harness.patch } }));
vi.mock('../components/review/reviewAnalysisRequest', () => ({ postReviewAnalysis: harness.postAnalysis }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('../lib/sounds', () => ({ soundForMove: vi.fn(), inferMoveFlagsFromSan: vi.fn() }));
vi.mock('../components/ChessBoard', () => ({
  default: ({ fen, arrows }: { fen: string; arrows: unknown[] }) =>
    <div data-testid="board" data-fen={fen} data-arrows={JSON.stringify(arrows)} />,
}));
vi.mock('../components/EvalBar', () => ({
  default: ({ cp }: { cp: number | null }) => {
    useLayoutEffect(() => {
      harness.commits.push({
        fen: document.querySelector('[data-testid=board]')?.getAttribute('data-fen') ?? null,
        arrows: document.querySelector('[data-testid=board]')?.getAttribute('data-arrows') ?? null,
        cp,
        summary: document.querySelector('[data-testid=report]')?.textContent ?? null,
        coach: document.querySelector('[data-testid=coach]')?.textContent ?? null,
      });
    });
    return <output data-testid="score">{cp ?? 'unknown'}</output>;
  },
}));
vi.mock('../components/GameReportCard', () => ({
  default: ({ accuracyW }: { accuracyW: number }) => <output data-testid="report">{accuracyW}</output>,
}));
vi.mock('../components/MoveExplanation', () => ({
  default: ({ coachRequest }: { coachRequest?: () => unknown }) =>
    <output data-testid="coach">{JSON.stringify(coachRequest?.())}</output>,
}));
vi.mock('../components/ThreatPanel', () => ({ default: () => null }));
vi.mock('../components/ExplorerPanel', () => ({ default: () => null }));
vi.mock('../components/EvalGraph', () => ({ default: () => null }));
vi.mock('../components/CapturedPieces', () => ({ default: () => null }));

import GameAnalyzer from './GameAnalyzer';

const id = 7;
const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 ';
function detail(fullmove: number, revision: number, generation: number, cp: number, owner = 1) {
  const chess = new Chess(start + fullmove);
  const before = chess.fen();
  const first = chess.move('e4');
  const after = chess.fen();
  const second = chess.move('e5');
  const moves = [
    { ply: 1, san: first.san, uci: 'e2e4', fen_before: before, fen_after: after,
      eval_before_cp: 0, eval_after_cp: cp, classification: 'brilliant',
      best_move_uci: 'e2e4', best_move_san: 'e4', best_pv: ['e4'], centipawn_loss: 0 },
    { ply: 2, san: second.san, uci: 'e7e5', fen_before: after, fen_after: chess.fen(),
      eval_before_cp: cp, eval_after_cp: cp, classification: 'best',
      best_move_uci: 'e7e5', best_move_san: 'e5', best_pv: ['e5'], centipawn_loss: 0 },
  ];
  return {
    game: { id, user_id: owner, pgn: chess.pgn(), white: 'White ' + owner, black: 'Black ' + owner,
      result: '*', user_color: 'white', source_revision: revision, analysis_epoch:generation, notes: 'original notes', notes_revision: 0 as number | undefined },
    analysis: { source_revision: revision, analysis_generation: generation, source_hash: 'a'.repeat(64),
      scoring_version: 10, depth: 16, accuracy_white: cp, accuracy_black: 90, estimated_elo_white: null,
      estimated_elo_black: null, performance_white: null, performance_black: null,
      opening_eco: null, opening_name: null, moves_json: JSON.stringify(moves),
      key_moments_json: '[]', phase_split_json: null },
    analysis_stale: false,
  };
}
function account(owner: number, incarnation=`fixture-${owner}`) {
  useAuth.getState().setUser({ id: owner, created_at:incarnation, profile: { board_theme: 'green' } } as User);
}
function mount(initial: ReturnType<typeof detail>, initialUrl = `/review/${id}?ply=1`) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['game', id, initial.game.user_id, useAuth.getState().user?.created_at], initial);
  const router = createMemoryRouter([
    { path: '/review/:id', element: <GameAnalyzer /> },
    { path: '/review', element: <div>Library destination</div> },
  ], {
    initialEntries: [initialUrl],
  });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return client;
}

beforeEach(() => {
  sessionStorage.clear();
  account(1);
  harness.commits.length = 0;
  harness.get.mockImplementation((url: string) => url.endsWith('/review')
    ? Promise.resolve({ review: null }) : Promise.resolve({ configured: false }));
});
afterEach(() => { cleanup(); useAuth.getState().setUser(null); vi.clearAllMocks(); });

describe('render-bound saved review evidence', () => {
  it('moves keyboard focus to committed Review heading after opening it from the blind picker', async () => {
    mount(detail(1,0,1,83),`/review/${id}?practice=1`);
    expect(await screen.findByRole('heading',{name:'practice.pickerHeading'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'practice.openFull'}));
    await waitFor(()=>expect(document.activeElement?.id).toBe('full-game-review-heading'));
    expect(document.querySelector('[data-analysis-workspace]')).not.toBeNull();
    expect(document.querySelector('[data-practice-picker]')).toBeNull();
  });
  it('downloads byte-identical saved PGN using a connected link and a source-derived filename', async () => {
    const saved = detail(1, 0, 1, 83);
    let downloadedBlob: Blob | null = null;
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true, value: vi.fn((blob: Blob) => { downloadedBlob = blob; return 'blob:review-fixture'; }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const links: { name: string; connected: boolean }[] = [];
    const onClick = (event: MouseEvent) => {
      const anchor = event.target;
      if (anchor instanceof HTMLAnchorElement && anchor.download.endsWith('.pgn')) {
        links.push({ name: anchor.download, connected: anchor.isConnected });
        event.preventDefault();
      }
    };
    document.addEventListener('click', onClick);
    try {
      mount(saved);
      fireEvent.click(await screen.findByRole('button', { name: 'common.download' }));
      expect(links).toEqual([{ name: 'White_1_vs_Black_1.pgn', connected: true }]);
      expect(await downloadedBlob!.text()).toBe(saved.game.pgn);
    } finally {
      document.removeEventListener('click', onClick);
      if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('does not accept a delayed engine-line response after the same position gets new source evidence', async () => {
    const pending: { fen: string; settle: (response: unknown) => void }[] = [];
    harness.postAnalysis.mockImplementation((_url: string, payload: { fen: string }) =>
      new Promise(resolve => pending.push({ fen: payload.fen, settle: resolve })));
    const client = mount(detail(1, 0, 1, 83));
    fireEvent.click(await screen.findByRole('button', { name: 'Engine lines' }));
    await waitFor(() => expect(pending.length).toBe(1));
    act(() => { client.setQueryData(['game', id, 1, 'fixture-1'], detail(1, 0, 2, 91)); });
    await waitFor(() => expect(pending.length).toBe(2));
    expect(pending[1]?.fen).toBe(pending[0]?.fen);
    const result = (fen: string) => ({
      fen, depth: 18, lines: [{ uci: 'c7c5', san: 'c5', pv_san: ['c5'], cp: 42, mate: null, multipv: 1 }],
    });
    await act(async () => pending[0]!.settle(result(pending[0]!.fen)));
    expect(document.querySelector('[data-review-engine-line]')).toBeNull();
    expect(screen.getByTestId('board').getAttribute('data-arrows')).not.toContain('c5');
    await act(async () => pending[1]!.settle(result(pending[1]!.fen)));
    await waitFor(() => expect(document.querySelector('[data-review-engine-line]')).not.toBeNull());
    expect(screen.getByTestId('board').getAttribute('data-arrows')).toContain('c5');
  });

  it('never commits an old score, report, arrow or coach context on a changed source with identical UCI', async () => {
    const a = detail(1, 0, 1, 83);
    const b = detail(12, 1, 2, 91);
    const client = mount(a);
    expect((await screen.findByTestId('score')).textContent).toBe('83');
    expect(screen.getByTestId('report').textContent).toBe('83');
    expect(JSON.parse(screen.getByTestId('coach').textContent!)).toEqual({url:'/api/coach/saved-explain',body:{game_id:id,ply:1,owner_id:1,source_revision:0,analysis_generation:1,analysis_epoch:1}});
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    const notes = screen.getByPlaceholderText('Your private notes on this game…');
    fireEvent.change(notes, { target: { value: 'my unsaved draft' } });
    harness.commits.length = 0;
    // Same relative ply and SAN/UCI, different source revision and board.
    act(() => { client.setQueryData(['game', id, 1, 'fixture-1'], { ...b, analysis: null }); });
    await waitFor(() => expect(screen.getByTestId('score').textContent).toBe('unknown'));
    expect(harness.commits.length).toBeGreaterThan(0);
    expect(harness.commits.every(c => c.cp === null && c.summary === null && c.coach === null && c.arrows === '[]')).toBe(true);
    expect((screen.getByPlaceholderText('Your private notes on this game…') as HTMLTextAreaElement).value).toBe('my unsaved draft');
    // A new source-bound generation can now be rendered immediately.
    act(() => { client.setQueryData(['game', id, 1, 'fixture-1'], b); });
    await waitFor(() => expect(screen.getByTestId('score').textContent).toBe('91'));
    expect(screen.getByTestId('report').textContent).toBe('91');
    expect(JSON.parse(screen.getByTestId('coach').textContent!).body).toMatchObject({source_revision:1,analysis_generation:2,analysis_epoch:2});
    harness.commits.length = 0;
    act(() => { client.setQueryData(['game', id, 1, 'fixture-1'], detail(12, 1, 3, 97)); });
    await waitFor(() => expect(screen.getByTestId('score').textContent).toBe('97'));
    expect(harness.commits.every(c => c.cp === 97 && c.summary === '97')).toBe(true);
    expect((notes as HTMLTextAreaElement).value).toBe('my unsaved draft');
    expect(harness.postAnalysis).not.toHaveBeenCalled();
  });

  it('scopes detail and notes to the account even when the game ID stays the same', async () => {
    const client = mount(detail(1, 0, 1, 83));
    expect((await screen.findByTestId('score')).textContent).toBe('83');
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    fireEvent.change(screen.getByPlaceholderText('Your private notes on this game…'), { target: { value: 'account 1 secret' } });
    let settle!: (value: unknown) => void;
    harness.get.mockImplementation((url: string) => url === `/api/games/${id}`
      ? new Promise(resolve => { settle = resolve; })
      : Promise.resolve({ review: null, configured: false }));
    act(() => account(2));
    await waitFor(() => expect(settle).toBeTypeOf('function'));
    expect(screen.queryByTestId('score')).toBeNull();
    expect(screen.queryByDisplayValue('account 1 secret')).toBeNull();
    await act(async () => settle(detail(12, 0, 1, 91, 2)));
    await waitFor(() => expect(screen.getByTestId('score').textContent).toBe('91'));
    expect(client.getQueryData(['game', id, 1, 'fixture-1'])).toEqual(detail(1, 0, 1, 83));
    expect(harness.patch).not.toHaveBeenCalled();
  });
});

describe('versioned private notes in Review', () => {
  function snapshot(notes: string, notes_revision: number) {
    const value = detail(1, 0, 1, 83);
    return { ...value, game: { ...value.game, notes, notes_revision } };
  }
  const editor = () => screen.getByPlaceholderText('Your private notes on this game…') as HTMLTextAreaElement;
  async function open() {
    fireEvent.click(await screen.findByRole('button', { name: 'Notes' }));
    return editor();
  }

  it('recovers a dirty draft after a same-account reload without silently writing it', async () => {
    let saved = snapshot('first saved note', 4);
    harness.get.mockImplementation((url:string) => Promise.resolve(url===`/api/games/${id}`?saved:{review:null,configured:false}));
    harness.patch.mockImplementation((_url:string, body:{notes:string;expected_revision:number}) => {
      saved=snapshot(body.notes,body.expected_revision+1);
      return Promise.resolve({ok:true,notes_revision:body.expected_revision+1});
    });
    mount(saved);
    fireEvent.change(await open(),{target:{value:'draft saved through reload'}});
    cleanup(); // The React component is gone, as on a document reload.

    mount(saved);
    expect(editor().value).toBe('draft saved through reload');
    expect(screen.getByText('review.notesRecovered')).toBeTruthy();
    expect(harness.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'review.notesRetrySave'}));
    await waitFor(()=>expect(harness.patch).toHaveBeenCalledWith(`/api/games/${id}/notes`,{
      notes:'draft saved through reload',expected_revision:4,owner_id:1,account_created_at:"fixture-1",
    }));
    await waitFor(()=>expect(screen.queryByText('review.notesRecovered')).toBeNull());
    expect(sessionStorage.getItem(`review:notes-draft:v2:${JSON.stringify([1,"fixture-1",id])}`)).toBeNull();
  });

  it('survives repeated reload with a conflicting server revision until the player chooses', async () => {
    const old=snapshot('saved before editing',2);
    mount(old);
    fireEvent.change(await open(),{target:{value:'my recovered note'}});
    cleanup();

    const newest=snapshot('other tab saved this',3);
    harness.get.mockImplementation((url:string)=>Promise.resolve(url===`/api/games/${id}`?newest:{review:null,configured:false}));
    mount(newest);
    expect(editor().value).toBe('my recovered note');
    expect(screen.getByText('review.notesConflict')).toBeTruthy();
    expect(screen.getByText('other tab saved this')).toBeTruthy();
    expect(harness.patch).not.toHaveBeenCalled();
    cleanup();

    mount(newest);
    expect(editor().value).toBe('my recovered note');
    expect(screen.getByText('review.notesConflict')).toBeTruthy();
    harness.patch.mockResolvedValue({ok:true,notes_revision:4});
    fireEvent.click(screen.getByRole('button',{name:'review.notesKeepMine'}));
    await waitFor(()=>expect(harness.patch).toHaveBeenCalledWith(`/api/games/${id}/notes`,{
      notes:'my recovered note',expected_revision:3,owner_id:1,account_created_at:"fixture-1",
    }));
    await waitFor(()=>expect(screen.queryByText('review.notesConflict')).toBeNull());
    expect(sessionStorage.getItem(`review:notes-draft:v2:${JSON.stringify([1,"fixture-1",id])}`)).toBeNull();
  });

  it('keeps a recovered note private to its account and discards a save already acknowledged before reload', async () => {
    const original=snapshot('saved before editing',1);
    mount(original);
    fireEvent.change(await open(),{target:{value:'account one draft'}});
    cleanup();

    account(2);
    const second=detail(1,0,1,83,2);
    mount(second);
    await open();
    expect(editor().value).toBe(second.game.notes);
    expect(screen.queryByText('account one draft')).toBeNull();
    expect(harness.patch).not.toHaveBeenCalled();
    cleanup();

    account(1);
    const acknowledged=snapshot('account one draft',2);
    mount(acknowledged);
    await open();
    expect(editor().value).toBe('account one draft');
    expect(screen.queryByText('review.notesRecovered')).toBeNull();
    expect(sessionStorage.getItem(`review:notes-draft:v2:${JSON.stringify([1,"fixture-1",id])}`)).toBeNull();
  });

  it('does not recover a private draft under a recycled numeric account id',async()=>{
    const saved=snapshot('old saved text',2);mount(saved);
    fireEvent.change(await open(),{target:{value:'private previous incarnation'}});
    cleanup();account(1,'replacement-incarnation');mount(snapshot('replacement saved',0));
    expect((await open()).value).toBe('replacement saved');
    expect(screen.queryByText('private previous incarnation')).toBeNull();
    expect(harness.patch).not.toHaveBeenCalled();
  });
  it('clears the recoverable copy when leaving a failed note via explicit discard', async () => {
    const current=snapshot('original notes',2);
    harness.patch.mockRejectedValue(new Error('network failed'));
    mount(current);
    const input=await open();
    fireEvent.change(input,{target:{value:'draft to discard'}});
    fireEvent.blur(input);
    await screen.findByText('review.notesSaveFailed');
    fireEvent.click(screen.getByRole('link',{name:'common.back'}));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'settings.discardChanges'}));
    expect(await screen.findByText('Library destination')).toBeTruthy();
    expect(sessionStorage.getItem(`review:notes-draft:v2:${JSON.stringify([1,"fixture-1",id])}`)).toBeNull();
    cleanup();
    mount(current);
    expect((await open()).value).toBe('original notes');
  });

  it('keeps both drafts on refetch and only writes after explicit conflict resolution', async () => {
    let saved = snapshot('original notes', 2);
    harness.get.mockImplementation((url: string) => Promise.resolve(url === `/api/games/${id}` ? saved : { review:null, configured:false }));
    harness.patch.mockImplementation((_url: string, body: { notes:string;expected_revision:number }) => {
      saved = snapshot(body.notes, body.expected_revision + 1);
      return Promise.resolve({ok:true,notes_revision:body.expected_revision + 1});
    });
    const client = mount(saved);
    const input=await open();
    fireEvent.change(input,{target:{value:'local draft'}});
    saved=snapshot('other device',3);
    act(()=>client.setQueryData(['game',id,1,'fixture-1'],saved));
    await screen.findByText('review.notesConflict');
    expect(editor().value).toBe('local draft');
    expect(screen.getByText('other device')).toBeTruthy();
    fireEvent.blur(input);
    expect(harness.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'review.notesKeepMine'}));
    await waitFor(()=>expect(harness.patch).toHaveBeenCalledWith(`/api/games/${id}/notes`,{notes:'local draft',expected_revision:3,owner_id:1,account_created_at:'fixture-1'}));
    await waitFor(()=>expect(screen.queryByText('review.notesConflict')).toBeNull());
    expect(editor().value).toBe('local draft');
    expect(screen.getByTestId('score').textContent).toBe('83');
  });

  it('orders queued writes by acknowledged revision, rejects stale overwrite, and accepts saved version', async () => {
    let saved=snapshot('original notes',2);
    const pending: {body: { notes:string;expected_revision:number };resolve:(v:unknown)=>void;reject:(v:unknown)=>void}[]=[];
    harness.get.mockImplementation((url: string) => Promise.resolve(url === `/api/games/${id}` ? saved : { review:null, configured:false }));
    harness.patch.mockImplementation((_url: string, body: { notes:string;expected_revision:number })=>new Promise((resolve,reject)=>pending.push({body,resolve,reject})));
    const client=mount(saved);
    const input=await open();
    fireEvent.change(input,{target:{value:'first draft'}});fireEvent.blur(input);
    await waitFor(()=>expect(pending.length).toBe(1));
    expect(pending[0]?.body.expected_revision).toBe(2);
    fireEvent.change(input,{target:{value:'newer draft'}});fireEvent.blur(input);
    expect(pending.length).toBe(1);
    saved=snapshot('first draft',3);
    await act(async()=>pending[0]!.resolve({ok:true,notes_revision:3}));
    await waitFor(()=>expect(pending.length).toBe(2));
    expect(pending[1]?.body).toMatchObject({notes:'newer draft',expected_revision:3});
    saved=snapshot('remote saved',4);
    await act(async()=>pending[1]!.reject(Object.assign(new Error('notes_conflict'),{status:409,data:{error:'notes_conflict',notes:'remote saved',notes_revision:4}})));
    await screen.findByText('review.notesConflict');
    expect(editor().value).toBe('newer draft');
    expect(screen.getByText('remote saved')).toBeTruthy();
    act(()=>client.setQueryData(['game',id,1,'fixture-1'],snapshot('stale read',2)));
    expect(editor().value).toBe('newer draft');
    fireEvent.click(screen.getByRole('button',{name:'review.notesUseSaved'}));
    await waitFor(()=>expect(editor().value).toBe('remote saved'));
    expect(screen.queryByText('review.notesConflict')).toBeNull();
    expect(pending.length).toBe(2);
  });

  it('does not issue a versionless write from an incomplete detail snapshot', async () => {
    const initial=detail(1,0,1,83);
    initial.game.notes_revision=undefined;
    mount(initial);
    const input=await open();
    fireEvent.change(input,{target:{value:'keep this local'}});fireEvent.blur(input);
    await screen.findByText('review.notesSaveFailed');
    expect(editor().value).toBe('keep this local');
    expect(harness.patch).not.toHaveBeenCalled();
  });

  it('does not send a queued old-account draft after an account switch', async () => {
    const original=snapshot('original notes',2);
    const other=detail(12,0,1,91,2);
    const pending:{resolve:(value:unknown)=>void}[]=[];
    harness.get.mockImplementation((url:string)=>Promise.resolve(url===`/api/games/${id}`?other:{review:null,configured:false}));
    harness.patch.mockImplementation(()=>new Promise(resolve=>pending.push({resolve})));
    mount(original);
    const input=await open();
    fireEvent.change(input,{target:{value:'first account draft'}});fireEvent.blur(input);
    await waitFor(()=>expect(pending.length).toBe(1));
    fireEvent.change(input,{target:{value:'queued first account secret'}});fireEvent.blur(input);
    act(()=>account(2));
    await waitFor(()=>expect(screen.getByTestId('score').textContent).toBe('91'));
    await act(async()=>pending[0]!.resolve({ok:true,notes_revision:3}));
    expect(harness.patch).toHaveBeenCalledTimes(1);
    expect(screen.queryByDisplayValue('queued first account secret')).toBeNull();
    await open();
    expect(editor().value).toBe(other.game.notes);
  });
});
