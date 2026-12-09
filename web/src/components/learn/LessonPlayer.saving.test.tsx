// @vitest-environment happy-dom
import { webcrypto, createHash } from 'node:crypto';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Link, RouterProvider, useNavigate } from 'react-router-dom';
import type { LessonRef } from '../../learn/content';

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), owner:17,epoch:0 }));
vi.mock('../../api', () => ({ api: { post: mocks.post,get:mocks.get } }));
vi.mock('../../state/auth', () => {const state=()=>({sessionEpoch:mocks.epoch,user:{id:mocks.owner,created_at:'fixture',profile:{audience:'beginner',tts_enabled:0}}});return {useAuth:Object.assign(state,{getState:state})};});
vi.mock('../../i18n', () => ({ default: { language: 'en', exists: () => true, hasResourceBundle: () => true } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));
vi.mock('../../lib/tts', () => ({ speak: vi.fn(), cancel: vi.fn() }));
vi.mock('../../lib/sounds', () => ({ playSound: vi.fn(), soundForMove: vi.fn() }));
vi.mock('../Logo', () => ({ LogoMark: () => null }));
vi.mock('./LessonBoard', () => ({ default: () => <div data-testid="lesson-board" /> }));
vi.mock('./LessonIcon', () => ({
  default: () => <span>Lesson</span>,
  PieceIcon: () => <span>Piece</span>,
}));
vi.mock('framer-motion', async () => {
  const React = await import('react');
  const motion = new Proxy({} as Record<string, unknown>, {
    get: (_target, tag: string) => ({
      children, initial, animate, exit, transition, ...props
    }: Record<string, unknown>) => {
      void initial; void animate; void exit; void transition;
      return React.createElement(tag, props, children as React.ReactNode);
    },
  });
  return {
    motion,
    AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    useReducedMotion: () => true,
  };
});

import LessonPlayer from './LessonPlayer';

const refInfo = {
  lesson: { id: 'board', icon: 'board', steps: [{ id: 'intro', type: 'info' }] },
  course: { id: 'pieces' }, level: { id: 'basics' }, order: 0,
} as unknown as LessonRef;
const nextRef = {
  lesson: { id: 'rook', icon: 'rook', steps: [{ id: 'intro', type: 'info' }] },
  course: { id: 'pieces' }, level: { id: 'basics' }, order: 1,
} as unknown as LessonRef;

function LessonHarness({ next, onExit, onOpenLesson }: {
  next: LessonRef | null;
  onExit: ReturnType<typeof vi.fn<() => void>>;
  onOpenLesson: ReturnType<typeof vi.fn<(id:string) => void>>;
}) {
  const navigate = useNavigate();
  return <>
    <Link to="/home">Global Home</Link>
    <LessonPlayer refInfo={refInfo} resume={{ step: 0, flawed: 0 }} bestStars={0} totalStars={0}
      next={next} onOpenLesson={(id) => { onOpenLesson(id); void navigate(`/learn?lesson=${id}`); }}
      onExit={() => { onExit(); void navigate('/learn?course=pieces'); }} />
  </>;
}

function mount(next: LessonRef | null = null, onExit = vi.fn(), onOpenLesson = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: '/learn', element: <LessonHarness next={next} onExit={onExit} onOpenLesson={onOpenLesson} /> },
    { path: '/home', element: <div>Home page</div> },
  ], { initialEntries: ['/learn?lesson=board'] });
  const page = render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  return { ...page, onExit, onOpenLesson, router };
}

function ack(body:{owner_id:number;operation_id:string;revision:number;stars?:number;step?:number;flawed?:number},gain=body.stars??0){
  return {owner_id:body.owner_id,operation_id:body.operation_id,verification:'self_reported',stars_gained:gain,progress:{lesson_id:'board',revision:body.revision+1,step:body.step??0,flawed:body.flawed??0,stars:body.stars??0,completed_at:body.stars?'2026-12-09 00:00:00':null,updated_at:'2026-12-09 00:00:00'}};
}
const accept=async(_url:string,body:Parameters<typeof ack>[0])=>ack(body);
const finishBody={owner_id:17,revision:0,operation_id:expect.any(String),stars:3};
afterEach(() => { cleanup();vi.unstubAllGlobals();sessionStorage.clear();localStorage.clear(); mocks.post.mockReset();mocks.get.mockReset();mocks.owner=17;mocks.epoch=0; });

describe('LessonPlayer saved progress', () => {
  it('shows committed history on a fresh browser only on explicit read, without granting stars or posting',async()=>{
    const receipt={operation_id:'72f55ee1-c95e-4d31-8cc7-1bde437c4c51',revision:4,step:0,flawed:0,best_stars:3,stars_gained:1,verification:'self_reported',recorded_at:'2026-12-09 10:11:12'};
    mocks.get.mockResolvedValueOnce({receipts:[receipt]});mount();
    expect(mocks.get).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button',{name:'Check saved lesson history (read only)'}));
    expect(await screen.findByText(/2026-12-09 10:11:12 UTC/)).toBeTruthy();
    expect(mocks.get.mock.calls[0]![0]).toBe('/api/learn/receipt-history?owner_id=17&account_created_at=fixture&lesson_id=board');
    expect(mocks.post).not.toHaveBeenCalled();expect(screen.queryByText('learn.starsGained')).toBeNull();
    expect(screen.getByRole('button',{name:'learn.finish'})).toBeTruthy();
  });
  it('ignores a delayed history read after account switch',async()=>{
    let respond!:(value:unknown)=>void;
    mocks.get.mockImplementationOnce(()=>new Promise(resolve=>{respond=resolve;}));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved lesson history (read only)'}));
    mocks.owner=18;respond({receipts:[{operation_id:'72f55ee1-c95e-4d31-8cc7-1bde437c4c51',revision:4,step:0,flawed:0,best_stars:3,stars_gained:1,verification:'self_reported',recorded_at:'2026-12-09 10:11:12'}]});
    await waitFor(()=>expect(screen.queryByText(/2026-12-09 10:11:12 UTC/)).toBeNull());
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('rejects a late history response from a previous login of the same account',async()=>{
    let respond!:(value:unknown)=>void;
    mocks.get.mockImplementationOnce(()=>new Promise(resolve=>{respond=resolve;}));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved lesson history (read only)'}));
    mocks.epoch=2;
    respond({receipts:[{operation_id:'72f55ee1-c95e-4d31-8cc7-1bde437c4c51',revision:4,step:0,flawed:0,best_stars:3,stars_gained:1,verification:'self_reported',recorded_at:'2026-12-09 10:11:12'}]});
    await waitFor(()=>expect(screen.queryByText(/2026-12-09 10:11:12 UTC/)).toBeNull());
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it.each(['2026-02-31 10:11:12','2026-13-01 00:00:00'])('rejects impossible receipt date %s without changing progress',async(recorded_at)=>{
    mocks.get.mockResolvedValueOnce({receipts:[{operation_id:'72f55ee1-c95e-4d31-8cc7-1bde437c4c51',revision:4,step:0,flawed:0,best_stars:3,stars_gained:1,verification:'self_reported',recorded_at}]});
    mount();fireEvent.click(await screen.findByRole('button',{name:'Check saved lesson history (read only)'}));
    expect(await screen.findByRole('alert')).toBeTruthy();expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.getByRole('button',{name:'learn.finish'})).toBeTruthy();
  });
  it('does not acknowledge a mismatched lesson receipt and retries the same owner-bound command', async()=>{
    mocks.post.mockResolvedValueOnce({operation_id:'other',owner_id:17,progress:{lesson_id:'board',revision:1,stars:3}});
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledTimes(1));
    const body=mocks.post.mock.calls[0]![1];
    expect(body).toMatchObject({owner_id:17,revision:0,operation_id:expect.any(String),stars:3});
    await screen.findByRole('alert');
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    mocks.post.mockResolvedValueOnce(ack(body));
    fireEvent.click(screen.getByRole('button',{name:'Retry saving'}));
    expect(await screen.findByText('learn.lessonDone')).toBeTruthy();
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  });
  it('recovers the exact dispatched command after remount without automatic submission, and reads current progress before editing',async()=>{
    mocks.post.mockRejectedValueOnce(Error('lost acknowledgement'));
    const original=mount();
    fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    await screen.findByRole('alert');
    const command=mocks.post.mock.calls[0]![1];
    original.unmount();
    // A genuinely new tab has no previous session storage.
    sessionStorage.clear();
    const recovered=mount();
    const retry=await screen.findByRole('button',{name:'Retry saving'});
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    mocks.post.mockResolvedValueOnce(ack(command));
    mocks.get.mockRejectedValueOnce(Error('offline current read'));
    fireEvent.click(retry);
    await waitFor(()=>expect(mocks.get).toHaveBeenCalledTimes(1));
    await waitFor(()=>expect(retry).toHaveProperty('disabled',false));
    expect(mocks.post.mock.calls[1]![1]).toEqual(command);
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    mocks.post.mockResolvedValueOnce(ack(command));
    mocks.get.mockResolvedValueOnce({lessons:[{...ack(command).progress,revision:3,stars:3}]});
    fireEvent.click(retry);
    await screen.findByText('Previous save confirmed. Current lesson progress loaded.');
    expect(mocks.post.mock.calls[2]![1]).toEqual(command);
    expect(screen.queryByText('learn.starsGained')).toBeNull();
    recovered.unmount();mount();
    expect(await screen.findByRole('button',{name:'learn.finish'})).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  });
  it('checks an exact committed receipt after closing a tab without repeating the POST',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    mocks.post.mockRejectedValueOnce(Error('lost acknowledgement'));
    const original=mount();fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    await screen.findByRole('alert');const command=mocks.post.mock.calls[0]![1];
    original.unmount();sessionStorage.clear();mount();
    mocks.get.mockImplementation(async(url:string)=>{
      if(url.startsWith('/api/learn/receipts?')){
        const query=new URLSearchParams(url.split('?')[1]);
        expect(query.get('request_hash')).toBe(createHash('sha256').update(JSON.stringify(['board',{owner_id:command.owner_id,revision:command.revision,operation_id:command.operation_id,stars:command.stars}])).digest('hex'));
        return ack(command);
      }
      return {lessons:[{...ack(command).progress,revision:3}]};
    });
    fireEvent.click(await screen.findByRole('button',{name:'Check original server receipt (read only)'}));
    await screen.findByText('Previous save confirmed. Current lesson progress loaded.');
    expect(mocks.post).toHaveBeenCalledTimes(1);expect(screen.queryByText('learn.starsGained')).toBeNull();
  });
  it('keeps a recovered command isolated from another owner and discards only after a successful current read',async()=>{
    mocks.post.mockRejectedValueOnce(Error('offline'));
    const original=mount();
    fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    await screen.findByRole('alert');original.unmount();
    mocks.owner=18;const other=mount();
    await screen.findByRole('button',{name:'learn.finish'});
    expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();other.unmount();
    mocks.owner=17;const recovered=mount();
    const discard=await screen.findByRole('button',{name:'Discard unsaved run and load saved progress'});
    mocks.get.mockRejectedValueOnce(Error('offline'));fireEvent.click(discard);
    await waitFor(()=>expect(discard).toHaveProperty('disabled',false));
    expect(screen.getByRole('button',{name:'Retry saving'})).toBeTruthy();
    mocks.get.mockResolvedValueOnce({lessons:[]});fireEvent.click(discard);
    await screen.findByRole('button',{name:'learn.finish'});
    expect(mocks.post).toHaveBeenCalledTimes(1);
    recovered.unmount();mount();
    await screen.findByRole('button',{name:'learn.finish'});
    expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
  });
  it('requires an explicit current read after conflict, keeps a failed reload retryable and uses the newer revision only for a new run',async()=>{
    mocks.post.mockRejectedValueOnce(Error('stale_lesson'));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    await screen.findByRole('alert');
    const reload=screen.getByRole('button',{name:'Discard unsaved run and load saved progress'});
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    expect(screen.queryByRole('button',{name:'Retry saving'})).toBeNull();
    mocks.get.mockRejectedValueOnce(Error('offline'));
    fireEvent.click(reload);
    await waitFor(()=>expect(reload).toHaveProperty('disabled',false));
    expect(mocks.post).toHaveBeenCalledTimes(1);
    mocks.get.mockResolvedValueOnce({lessons:[{lesson_id:'board',revision:7,step:0,flawed:0,stars:3,completed_at:'old',updated_at:'new'}]});
    fireEvent.click(reload);
    await screen.findByRole('button',{name:'learn.finish'});
    expect(mocks.get).toHaveBeenLastCalledWith('/api/learn?owner_id=17&account_created_at=fixture');
    mocks.post.mockImplementationOnce(async(_url,body)=>ack(body,0));
    fireEvent.click(screen.getByRole('button',{name:'learn.finish'}));
    await screen.findByText('learn.lessonDone');
    expect(mocks.post.mock.calls[1]![1]).toMatchObject({owner_id:17,revision:7,stars:3});
    expect(mocks.post.mock.calls[1]![1].operation_id).not.toBe(mocks.post.mock.calls[0]![1].operation_id);
    expect(screen.queryByText('learn.starsGained')).toBeNull();
  });
  it('does not acknowledge an old account command after owner changes while the response is pending',async()=>{
    let reply!:()=>void;
    mocks.post.mockImplementationOnce((_url,body)=>new Promise(resolve=>{reply=()=>resolve(ack(body));}));
    mount();
    fireEvent.click(await screen.findByRole('button',{name:'learn.finish'}));
    mocks.owner=18;reply();
    await waitFor(()=>expect(screen.queryByText('learn.lessonDone')).toBeNull());
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Lesson result awaiting save')).toBeTruthy();
  });
  it('does not treat Right Arrow inside another dialog or editable field as a lesson-finish command', async () => {
    mocks.post.mockImplementation(accept);
    mount();
    await screen.findByRole('button', { name: 'learn.finish' });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = 0;
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    dialog.appendChild(editor);
    document.body.appendChild(dialog);
    try {
      fireEvent.keyDown(dialog, { key: 'ArrowRight' });
      fireEvent.keyDown(editor, { key: 'Enter' });
      fireEvent.keyDown(document.body, { key: 'ArrowRight' }); // dialog still open, focus can be stale
      expect(mocks.post).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'learn.finish' })).toBeTruthy();

      dialog.remove();
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await waitFor(() => expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/api/learn/board', finishBody,{headers:{'X-Patzer-Account-Created-At':'fixture'}}));
    } finally {
      dialog.remove();
    }
  });

  it('respects a consumed keyboard event and modifier shortcuts instead of finishing the lesson', async () => {
    mocks.post.mockImplementation(accept);
    mount();
    await screen.findByRole('button', { name: 'learn.finish' });
    const consumed = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    consumed.preventDefault();
    window.dispatchEvent(consumed);
    fireEvent.keyDown(document.body, { key: 'ArrowRight', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'learn.finish' })).toBeTruthy();
  });

  it('shows a provisional score while saving or offline, and celebrates earned stars only after acknowledgment', async () => {
    let confirm!: () => void;
    mocks.post.mockImplementationOnce((_url,body) => new Promise(resolve => { confirm = ()=>resolve(ack(body)); }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    expect((await screen.findByText('Lesson result awaiting save')).textContent).toContain('awaiting save');
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    expect(screen.queryByText('learn.starsGained')).toBeNull();
    expect(screen.getByText('0 / 5 ★')).toBeTruthy();

    confirm();
    expect(await screen.findByText('learn.lessonDone')).toBeTruthy();
    expect(screen.getByText('3 / 5 ★')).toBeTruthy();
    expect(screen.getByText('learn.starsGained')).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/api/learn/board', finishBody,{headers:{'X-Patzer-Account-Created-At':'fixture'}});
  });

  it('never announces earned stars after a failed save and shows them when the player retries successfully', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(accept);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Lesson result awaiting save')).toBeTruthy();
    expect(screen.queryByText('learn.lessonDone')).toBeNull();
    expect(screen.queryByText('learn.starsGained')).toBeNull();
    expect(screen.getByText('0 / 5 ★')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    expect(await screen.findByText('learn.lessonDone')).toBeTruthy();
    expect(screen.getByText('3 / 5 ★')).toBeTruthy();
    expect(screen.getByText('learn.starsGained')).toBeTruthy();
  });

  it('still saves after StrictMode effect cleanup, and can retry a failed finish', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline')).mockImplementation(accept);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    expect((await screen.findByRole('alert')).textContent).toContain("Your latest lesson progress couldn't be saved.");
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith('/api/learn/board', finishBody,{headers:{'X-Patzer-Account-Created-At':'fixture'}});

    fireEvent.click(screen.getByRole('button', { name: 'Retry saving' }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('waits for an acknowledged final result before continuing to the next lesson', async () => {
    let saved!: () => void;
    mocks.post.mockImplementation((_url,body) => new Promise(resolve => { saved = ()=>resolve(ack(body)); }));
    const { onOpenLesson, router } = mount(nextRef);
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    expect(screen.getByRole('status').textContent).toContain('Saving your lesson result');
    fireEvent.click(screen.getByRole('button', { name: /learn.nextLesson/i }));
    expect(screen.getByRole('alertdialog', { name: 'Your progress is not saved yet' })).toBeTruthy();
    expect(router.state.location.search).toBe('?lesson=board');
    expect(onOpenLesson).toHaveBeenCalledExactlyOnceWith('rook'); // attempted, but blocked
    saved();
    await waitFor(() => {
      expect(router.state.location.search).toBe('?lesson=rook');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(onOpenLesson).toHaveBeenCalledTimes(1);
  });

  it('lets a player retry a failed result before leaving the course, or cancel with Escape', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline')).mockImplementation(accept);
    const { onExit, router } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'learn.toCourse' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Your progress is not saved yet' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(router.state.location.search).toBe('?lesson=board');
    fireEvent.click(screen.getByRole('button', { name: 'learn.toCourse' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry saving' }).at(-1)!);
    await waitFor(() => expect(router.state.location.search).toBe('?course=pieces'));
    expect(onExit).toHaveBeenCalledTimes(2); // each exit attempt is handled once
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it('requires an explicit choice to leave while a save has failed', async () => {
    mocks.post.mockRejectedValue(new Error('offline'));
    const { onExit, router } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'learn.toCourse' }));
    expect(router.state.location.search).toBe('?lesson=board');
    fireEvent.click(screen.getByRole('button', { name: 'Leave without saving' }));
    expect(onExit).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(router.state.location.search).toBe('?course=pieces'));
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it('blocks global navigation and resumes it after the pending save completes', async () => {
    let saved!: () => void;
    mocks.post.mockImplementation((_url,body) => new Promise(resolve => { saved = ()=>resolve(ack(body)); }));
    const { router } = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'learn.finish' }));
    fireEvent.click(screen.getByRole('link', { name: 'Global Home' }));
    expect(router.state.location.pathname).toBe('/learn');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    saved();
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
    expect(screen.getByText('Home page')).toBeTruthy();
  });
});
