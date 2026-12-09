// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ account: 1, get: vi.fn(), post: vi.fn(),background:null as unknown }));
vi.mock('../api', () => ({ api: {
  get:(url:string,...rest:unknown[])=>url==='/api/analyze/background'
    ?Promise.resolve(mocks.background??{jobs:[],active_count:0,has_more:false})
    :mocks.get(url,...rest),
  post: mocks.post,
} }));
vi.mock('../state/auth', () => {
  const state=()=>({user:{id:mocks.account,created_at:'incarnation-'+mocks.account,profile:{board_theme:'green'}},sessionEpoch:0});
  return {useAuth:Object.assign(state,{getState:state})};
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, args?: { defaultValue?: string }) => args?.defaultValue ?? key }),
}));

import Plan from './Plan';
import Train from './Train';

function mount(Component: typeof Plan | typeof Train) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter><Component /></MemoryRouter>
    </QueryClientProvider>
  );
  const mounted = render(view());
  return { ...mounted, rerenderPage: () => mounted.rerender(view()) };
}

afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.account = 1;mocks.background=null; });

describe('private practice and plan data states', () => {
  it('shows the same owner-scoped read-only job status in Training and Plan without submitting any analysis or credit',async()=>{
    mocks.background={jobs:[{
      game_id:91,requested_at:1765000000000,operation_id:'11111111-1111-4111-8111-111111111111',
      state:'running',failures:0,next_attempt_at:null,depth:14,can_request:false,
      progress_done:2,progress_total:30,
    }],active_count:1,has_more:false};
    mocks.get.mockImplementation((url:string)=>{
      if(url.startsWith('/api/train/next'))return Promise.resolve({puzzle:null,due:0,awaiting_analysis:1});
      if(url.startsWith('/api/train/stats'))return Promise.resolve({total:0,solved:0,failed:0,accuracy:0,due:0});
      if(url.startsWith('/api/plan'))return Promise.resolve({goals:[]});
      throw Error(url);
    });
    const training=mount(Train);
    expect(await screen.findByRole('region',{name:'backgroundJobs.heading'})).toBeTruthy();
    expect((await screen.findByRole('link',{name:'backgroundJobs.review'})).getAttribute('href')).toBe('/review/91');
    expect(await screen.findByText('Your games have more lessons to uncover')).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
    training.unmount();
    mount(Plan);
    expect(await screen.findByText(/No goals yet/)).toBeTruthy();
    expect(await screen.findByRole('region',{name:'backgroundJobs.heading'})).toBeTruthy();
    expect((await screen.findByRole('link',{name:'backgroundJobs.review'})).getAttribute('href')).toBe('/review/91');
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('distinguishes games awaiting analysis from completed training and labels old practice as history', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url.startsWith('/api/train/stats')) return Promise.resolve({
        total: 1, solved: 1, failed: 0, accuracy: 100, due: 0,
        current_total: 0, current_solved: 0, current_accuracy: null, outdated_attempts: 1,
      });
      if (url.startsWith('/api/train/next')) return Promise.resolve({ puzzle: null, due: 0, awaiting_analysis: 2 });
      throw new Error(`Unexpected request: ${url}`);
    });
    mount(Train);
    expect(await screen.findByText('Your games have more lessons to uncover')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Analyze your games' }).getAttribute('href')).toBe('/review');
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(screen.getByText('Current solves').parentElement?.textContent).toContain('0');
    expect(screen.getByText('Puzzle solve rate').parentElement?.textContent).toContain('—');
    expect(screen.queryByText('100%')).toBeNull();
    expect(screen.getByText(/previous practice attempts are kept in your history/)).toBeTruthy();
  });

  it('shows an explicit retry instead of pretending a failed personal puzzle load is complete', async () => {
    let offline = true;
    mocks.get.mockImplementation((url: string) => {
      if (url.startsWith('/api/train/stats')) return Promise.resolve({ total: 0 });
      if (url.startsWith('/api/train/next')) return offline ? Promise.reject(new Error('offline')) : Promise.resolve({ puzzle: null, due: 0 });
      throw new Error(`Unexpected request: ${url}`);
    });
    mount(Train);
    expect((await screen.findByRole('alert')).textContent).toContain('Your personal puzzles could not be loaded');
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/^No current eligible personal positions$/)).toBeTruthy();
  });

  it('does not reuse one account’s personal puzzle queue while another account is loading', async () => {
    let release!: (value: { puzzle: null; due: number }) => void;
    const pending = new Promise<{ puzzle: null; due: number }>((resolve) => { release = resolve; });
    mocks.get.mockImplementation((url: string) => {
      if (url.startsWith('/api/train/stats')) return Promise.resolve({ total: 0 });
      if (url.startsWith('/api/train/next')) return mocks.account === 1 ? Promise.resolve({ puzzle: null, due: 0 }) : pending;
      throw new Error(`Unexpected request: ${url}`);
    });
    const page = mount(Train);
    expect(await screen.findByText(/^No current eligible personal positions$/)).toBeTruthy();
    mocks.account = 2;
    page.rerenderPage();
    expect(screen.queryByText(/^No current eligible personal positions$/)).toBeNull();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    release({ puzzle: null, due: 0 });
    expect(await screen.findByText(/^No current eligible personal positions$/)).toBeTruthy();
  });

  it('separates an unavailable improvement plan from an empty plan and supports retry', async () => {
    let offline = true;
    mocks.get.mockImplementation(() => offline ? Promise.reject(new Error('offline')) : Promise.resolve({ goals: [] }));
    mount(Plan);
    expect((await screen.findByRole('alert')).textContent).toContain('Your improvement plan is unavailable');
    expect(screen.queryByText(/No goals yet/)).toBeNull();
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No goals yet/)).toBeTruthy();
  });

  it('does not show a prior account’s plan to a newly signed-in player', async () => {
    let release!: (value: { goals: never[] }) => void;
    const pending = new Promise<{ goals: never[] }>((resolve) => { release = resolve; });
    const privateGoal = {
      id: 12, kind: 'review_games', title: 'Private study goal', description: 'Review games', target: 2,
      progress: 0, status: 'active', icon: 'Target', created_at: '2026-11-01', completes_at: '2026-11-30', metadata: null,
    };
    mocks.get.mockImplementation(() => mocks.account === 1 ? Promise.resolve({ goals: [privateGoal] }) : pending);
    const page = mount(Plan);
    expect(await screen.findByText('Private study goal')).toBeTruthy();
    mocks.account = 2;
    page.rerenderPage();
    expect(screen.queryByText('Private study goal')).toBeNull();
    release({ goals: [] });
    expect(await screen.findByText(/No goals yet/)).toBeTruthy();
  });
});
