// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Link, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuth, type Profile } from '../state/auth';

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  changeLanguage: vi.fn(),
}));

vi.mock('../api', () => ({
  api: { patch: mocks.patch, get: mocks.get, post: mocks.post },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? ({
      'settings.displayName': 'Display name',
      'settings.saved': 'Saved',
      'settings.unsaved': 'Unsaved changes',
      'settings.noChanges': 'No changes',
      'common.save': 'Save',
    } as Record<string, string>)[key] ?? key,
    i18n: { changeLanguage: mocks.changeLanguage, getFixedT: () => () => '' },
  }),
}));
vi.mock('../lib/tts', () => ({
  getVoices: () => [],
  onVoicesReady: () => () => {},
  speak: () => null,
}));
vi.mock('../lib/audioPreferences', () => ({
  isAudioThemeExplicit: () => false,
}));
vi.mock('../lib/sounds', () => ({
  getAudioTheme: () => 'natural',
  getAudioVolume: () => 0.65,
  getAudioLoadState: () => 'ready',
  previewAudio: () => Promise.resolve(true),
  setAudioTheme: () => {},
  setAudioVolume: () => {},
  setSoundEnabled: () => {},
}));

import Settings from './Settings';

const initialProfile: Profile = {
  user_id: 7,
  display_name: 'Initial',
  avatar_emoji: '♟',
  language: 'en',
  audience: 'beginner',
  chesscom_username: null,
  lichess_username: null,
  coach_behavior: 'on_demand',
  tts_enabled: 0,
  tts_voice: null,
  tts_rate: 1,
  tts_pitch: 1,
  board_theme: 'wood',
  piece_set: 'cburnett',
  site_theme: 'light',
  blunder_warning: 1,
  sound_enabled: 1,
  sound_set: 'classic',
  move_sound_set: 'classic',
  kid_piece_emotions: 0,
};

function nameInput() {
  return screen.getByRole('textbox', { name: 'Display name' }) as HTMLInputElement;
}

function mountSettings(initialEntries = ['/settings']) {
  const router = createMemoryRouter([
    { path: '/settings', element: <><Link to="/review">Review destination</Link><Settings /></> },
    { path: '/review', element: <div>Review destination page</div> },
  ], { initialEntries });
  const getBlocker = vi.spyOn(router, 'getBlocker');
  const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
  return { router, getBlocker, qc, ...render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>) };
}

beforeEach(() => {
  sessionStorage.clear();
  mocks.patch.mockReset();
  mocks.get.mockReset();
  mocks.post.mockReset();
  mocks.changeLanguage.mockReset();
  mocks.changeLanguage.mockResolvedValue(undefined);
  useAuth.setState({
    user: {
      id: 7,
      username: 'tester',
      role: 'user',
      created_at: '2026-01-01T00:00:00.000Z',
      profile: { ...initialProfile },
    },
    loading: false,
    setupRequired: false,
  });
});
afterEach(() => { cleanup(); });

describe('Settings persistence', () => {
  it('exposes each coach mode as one accessible pressed choice and saves the explicit selection',async()=>{
    mocks.patch.mockImplementation(async(_url,body:Profile)=>({profile:{...initialProfile,...body}}));
    mountSettings();
    const group=screen.getByRole('group',{name:'settings.coachBehavior'});
    const buttons=Array.from(group.querySelectorAll('button'));
    expect(buttons).toHaveLength(3);
    expect(buttons.map(b=>b.getAttribute('aria-pressed'))).toEqual(['false','true','false']);
    expect(buttons.every(b=>b.className.includes('min-h-11')&&b.className.includes('focus-visible:ring-2'))).toBe(true);
    expect(group.textContent).toContain('settings.behaviorDesc.on_demand');
    fireEvent.click(buttons[2]!);
    expect(buttons.map(b=>b.getAttribute('aria-pressed'))).toEqual(['false','false','true']);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Save'}));
    await waitFor(()=>expect(useAuth.getState().user?.profile.coach_behavior).toBe('always_on_pedagogical'));
    expect(mocks.patch.mock.calls[0]![1]).toMatchObject({coach_behavior:'always_on_pedagogical'});
    expect(buttons.map(b=>b.getAttribute('aria-pressed'))).toEqual(['false','false','true']);
  });

  it('discards a replaced account incarnation draft and ignores the former same-ID save reply',async()=>{
    let acknowledge!:(result:{profile:Profile})=>void;
    mocks.patch.mockImplementationOnce(()=>new Promise(resolve=>{acknowledge=resolve;}))
      .mockImplementationOnce(async(_url,body:Profile)=>({profile:{...initialProfile,...body,display_name:'New incarnation'}}));
    mountSettings();
    const coach=screen.getByRole('group',{name:'settings.coachBehavior'});
    fireEvent.click(coach.querySelectorAll('button')[0]!); // old incarnation wants silent
    fireEvent.click(screen.getByRole('button',{name:'Save'}));
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    const original=useAuth.getState().user!;
    act(()=>useAuth.setState({user:{...original,created_at:'2026-12-09T00:00:00.000Z',
      profile:{...initialProfile,display_name:'New incarnation'}}}));
    expect(nameInput().value).toBe('New incarnation');
    expect(screen.getByRole('group',{name:'settings.coachBehavior'}).querySelectorAll('button')[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    fireEvent.click(screen.getByRole('group',{name:'settings.coachBehavior'}).querySelectorAll('button')[2]!);
    fireEvent.click(screen.getByRole('button',{name:'Save'}));
    await waitFor(()=>expect(useAuth.getState().user?.profile.coach_behavior).toBe('always_on_pedagogical'));
    await act(async()=>acknowledge({profile:{...initialProfile,coach_behavior:'silent'}}));
    expect(useAuth.getState().user?.created_at).toBe('2026-12-09T00:00:00.000Z');
    expect(useAuth.getState().user?.profile.coach_behavior).toBe('always_on_pedagogical');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.patch).toHaveBeenCalledTimes(2);
  });
  it('refreshes owner learning summaries only after the matching calendar receipt',async()=>{
    const calendar={timezone:'UTC',day:'2026-12-09',revision:1,recall_enabled:false,pending:null};
    mocks.get.mockResolvedValue({calendar});
    mocks.post.mockImplementationOnce(async()=>({calendar:{...calendar,revision:2,recall_enabled:true},operation_id:'wrong'}));
    const {qc}=mountSettings();
    for(const owner of [7,8])for(const key of ['insights-v2','train-stats','plan-home','train-next','tactics-daily-play'])qc.setQueryData([key,owner],{owner});
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    fireEvent.click(await screen.findByRole('checkbox',{name:/Enable spaced recall/}));
    fireEvent.click(screen.getByRole('button',{name:'Save study settings'}));
    await screen.findByRole('button',{name:'Retry study settings save'});
    expect(qc.getQueryState(['insights-v2',7])?.isInvalidated).toBe(false);
    mocks.post.mockImplementationOnce(async(_url,body)=>{const saved={...calendar,revision:2,recall_enabled:true};mocks.get.mockResolvedValue({calendar:saved});return {calendar:saved,operation_id:body.operation_id};});
    fireEvent.click(screen.getByRole('button',{name:'Retry study settings save'}));
    await screen.findByText('Study settings saved.');
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
    for(const key of ['insights-v2','train-stats','plan-home'])expect(qc.getQueryState([key,7])?.isInvalidated).toBe(true);
    for(const key of ['train-next','tactics-daily-play'])expect(qc.getQueryState([key,7])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(['insights-v2',8])?.isInvalidated).toBe(false);
  });
  it('retains the exact unacknowledged study settings command through remount and refreshes current state after replay',async()=>{
    const calendar={timezone:'UTC',day:'2026-12-09',revision:1,recall_enabled:false,pending:null};
    const oldReceipt={...calendar,revision:2,recall_enabled:true};
    const latest={...calendar,revision:3,recall_enabled:false};
    mocks.get.mockResolvedValue({calendar});
    mocks.post.mockRejectedValueOnce(new Error('lost acknowledgement'));
    const first=mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    fireEvent.click(await screen.findByRole('checkbox',{name:/Enable spaced recall/}));
    fireEvent.click(screen.getByRole('button',{name:'Save study settings'}));
    await screen.findByRole('alert');
    const command=mocks.post.mock.calls[0]![1];
    first.unmount();
    mocks.get.mockResolvedValue({calendar:latest});
    const second=mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    const retry=await screen.findByRole('button',{name:'Retry study settings save'});
    expect(screen.getByRole('checkbox',{name:/Enable spaced recall/})).toHaveProperty('checked',true);
    expect(screen.getByRole('checkbox',{name:/Enable spaced recall/})).toHaveProperty('disabled',true);
    mocks.post.mockImplementationOnce(async()=>({calendar:oldReceipt,operation_id:command.operation_id}));
    fireEvent.click(retry);
    await screen.findByText('Study settings saved.');
    expect(mocks.post.mock.calls[1]![1]).toEqual(command);
    const current=await screen.findByRole('checkbox',{name:/Enable spaced recall/});
    expect(current).toHaveProperty('checked',false);
    expect(current).toHaveProperty('disabled',false);
    expect(await screen.findByText('The earlier save was acknowledged; these are the newer current settings.')).toBeTruthy();
    expect(mocks.get.mock.calls.filter(([url])=>url==='/api/tactics/calendar?owner_id=7')).toHaveLength(3);
    second.unmount();
    mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    await screen.findByRole('button',{name:'Save study settings'});
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });
  it('never presents a replayed or lower revision as current, even when the refresh endpoint is stale',async()=>{
    const calendar={timezone:'UTC',day:'2026-12-09',revision:1,recall_enabled:false,pending:null};
    const oldReceipt={...calendar,revision:2,recall_enabled:true};
    const latest={...calendar,revision:3,recall_enabled:false};
    mocks.get.mockResolvedValue({calendar});
    mocks.post.mockRejectedValueOnce(new Error('lost acknowledgement'));
    const first=mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    fireEvent.click(await screen.findByRole('checkbox',{name:/Enable spaced recall/}));
    fireEvent.click(screen.getByRole('button',{name:'Save study settings'}));
    await screen.findByText('Study settings could not be confirmed. Retry the same save or reload the current account settings.');
    const command=mocks.post.mock.calls[0]![1];first.unmount();
    mocks.get.mockResolvedValue({calendar:latest});
    mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    const retry=await screen.findByRole('button',{name:'Retry study settings save'});
    mocks.post.mockImplementationOnce(async()=>{mocks.get.mockResolvedValue({calendar:oldReceipt});return {calendar:oldReceipt,operation_id:command.operation_id};});
    fireEvent.click(retry);
    await screen.findByText('The save was acknowledged, but current settings could not be confirmed. Reload before editing again.');
    expect(screen.queryByRole('checkbox',{name:/Enable spaced recall/})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    await waitFor(()=>expect(mocks.get.mock.calls.filter(([url])=>url==='/api/tactics/calendar?owner_id=7')).toHaveLength(4));
    expect(screen.queryByRole('button',{name:'Save study settings'})).toBeNull();
    mocks.get.mockResolvedValue({calendar:latest});
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    expect(await screen.findByRole('checkbox',{name:/Enable spaced recall/})).toHaveProperty('checked',false);
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });
  it('does not expose or auto-submit a retained calendar command under another owner or incarnation',async()=>{
    const calendar={timezone:'UTC',day:'2026-12-09',revision:1,recall_enabled:false,pending:null};
    mocks.get.mockResolvedValue({calendar});
    mocks.post.mockRejectedValueOnce(new Error('lost acknowledgement'));
    const original=useAuth.getState().user!;
    mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    fireEvent.click(await screen.findByRole('checkbox',{name:/Enable spaced recall/}));
    fireEvent.click(screen.getByRole('button',{name:'Save study settings'}));
    await screen.findByRole('button',{name:'Retry study settings save'});
    const command=mocks.post.mock.calls[0]![1];
    for(const user of [{...original,id:8,profile:{...original.profile,user_id:8}},{...original,created_at:'2026-02-01T00:00:00.000Z'}]){
      await act(async()=>{useAuth.setState({user});});
      fireEvent.click(await screen.findByRole('button',{name:'Edit study calendar'}));
      await screen.findByRole('button',{name:'Save study settings'});
      expect(screen.queryByRole('button',{name:'Retry study settings save'})).toBeNull();
      expect(screen.getByRole('checkbox',{name:/Enable spaced recall/})).toHaveProperty('checked',false);
      expect(mocks.post).toHaveBeenCalledTimes(1);
    }
    await act(async()=>{useAuth.setState({user:original});});
    fireEvent.click(await screen.findByRole('button',{name:'Edit study calendar'}));
    await screen.findByRole('button',{name:'Retry study settings save'});
    expect(screen.getByRole('checkbox',{name:/Enable spaced recall/})).toHaveProperty('checked',true);
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem('patzer.study-calendar.pending.v1:7')!).command).toEqual(command);
  });
  it('discards a pending calendar command only after explicit reload succeeds',async()=>{
    const calendar={timezone:'UTC',day:'2026-12-09',revision:1,recall_enabled:false,pending:null};
    mocks.get.mockResolvedValue({calendar});
    mocks.post.mockRejectedValueOnce(new Error('lost acknowledgement'));
    const first=mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    fireEvent.click(await screen.findByRole('checkbox',{name:/Enable spaced recall/}));
    fireEvent.click(screen.getByRole('button',{name:'Save study settings'}));
    await screen.findByRole('button',{name:'Retry study settings save'});
    const retained=sessionStorage.getItem('patzer.study-calendar.pending.v1:7');
    expect(retained).not.toBeNull();
    mocks.get.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button',{name:'Discard retry and reload current settings'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'Discard retry and reload current settings'})).toHaveProperty('disabled',false));
    expect(sessionStorage.getItem('patzer.study-calendar.pending.v1:7')).toBe(retained);
    mocks.get.mockResolvedValue({calendar:{...calendar,revision:2}});
    fireEvent.click(screen.getByRole('button',{name:'Discard retry and reload current settings'}));
    await screen.findByRole('button',{name:'Save study settings'});
    expect(sessionStorage.getItem('patzer.study-calendar.pending.v1:7')).toBeNull();
    first.unmount();mountSettings();
    fireEvent.click(screen.getByRole('button',{name:'Edit study calendar'}));
    await screen.findByRole('button',{name:'Save study settings'});
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
  it('keeps new edits and Save available when an older PATCH finishes', async () => {
    let finish!: (value: { profile: Profile }) => void;
    mocks.patch.mockReturnValueOnce(new Promise<{ profile: Profile }>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ profile: { ...initialProfile, display_name: 'Newer draft' } });
    mountSettings();

    fireEvent.change(nameInput(), { target: { value: 'First draft' } });
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    fireEvent.click(save);
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    expect(mocks.patch.mock.calls[0]?.[1]).toMatchObject({ display_name: 'First draft' });
    fireEvent.change(nameInput(), { target: { value: 'Newer draft' } });
    fireEvent.click(save);
    expect(mocks.patch).toHaveBeenCalledTimes(1);

    await act(async () => { finish({ profile: { ...initialProfile, display_name: 'First draft' } }); });
    expect(nameInput().value).toBe('Newer draft');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(useAuth.getState().user?.profile.display_name).toBe('First draft');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(mocks.patch).toHaveBeenCalledTimes(2);
    expect(mocks.patch.mock.calls[1]?.[1]).toMatchObject({ display_name: 'Newer draft' });
    expect(useAuth.getState().user?.profile.display_name).toBe('Newer draft');
  });

  it('leaves the draft intact after a failed PATCH and saves it on retry', async () => {
    mocks.patch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      profile: { ...initialProfile, display_name: 'Retried' },
    });
    mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Retried' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(nameInput().value).toBe('Retried');
    expect(useAuth.getState().user?.profile.display_name).toBe('Initial');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(useAuth.getState().user?.profile.display_name).toBe('Retried');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not misreport a persisted save when applying the language fails', async () => {
    mocks.patch.mockResolvedValue({ profile: { ...initialProfile, display_name: 'Updated' } });
    mocks.changeLanguage.mockRejectedValueOnce(new Error('browser i18n unavailable'));
    mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(useAuth.getState().user?.profile.display_name).toBe('Updated');
  });

  it('does not overwrite an unsaved draft when auth refreshes for the same user', () => {
    mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Local draft' } });
    act(() => {
      const previous = useAuth.getState().user!;
      useAuth.setState({ user: { ...previous, profile: { ...previous.profile, display_name: 'External update' } } });
    });
    expect(nameInput().value).toBe('Local draft');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  it('ignores an old account save failure after switching accounts and allows the new account to save', async () => {
    let rejectOld!: (reason: Error) => void;
    mocks.patch.mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject; }))
      .mockResolvedValueOnce({ profile: { ...initialProfile, user_id: 8, display_name: 'Second saved' } });
    mountSettings();

    fireEvent.change(nameInput(), { target: { value: 'First pending' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mocks.patch).toHaveBeenCalledTimes(1);

    act(() => {
      useAuth.setState({
        user: {
          id: 8, username: 'second', role: 'user', created_at: '2026-01-02T00:00:00.000Z',
          profile: { ...initialProfile, user_id: 8, display_name: 'Second account' },
        },
      });
    });
    expect(nameInput().value).toBe('Second account');
    fireEvent.change(nameInput(), { target: { value: 'Second saved' } });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(useAuth.getState().user?.profile.display_name).toBe('Second saved'));

    await act(async () => { rejectOld(new Error('offline')); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(nameInput().value).toBe('Second saved');
    expect(useAuth.getState().user?.id).toBe(8);
    expect(mocks.patch).toHaveBeenCalledTimes(2);
  });

  it('keeps the newer Saved confirmation when the previous save timeout expires', async () => {
    const confirmations: Array<() => void> = [];
    const originalSetTimeout = window.setTimeout.bind(window);
    const timer = vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 1800 && typeof handler === 'function') {
        confirmations.push(handler as () => void);
        return confirmations.length;
      }
      return originalSetTimeout(handler, delay, ...args);
    }) as typeof window.setTimeout);
    try {
      mocks.patch.mockImplementation(async (_url: string, payload: Profile) => ({
        profile: { ...initialProfile, display_name: payload.display_name },
      }));
      mountSettings();

      fireEvent.change(nameInput(), { target: { value: 'First saved' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
      expect(confirmations).toHaveLength(1);

      fireEvent.change(nameInput(), { target: { value: 'Second saved' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(useAuth.getState().user?.profile.display_name).toBe('Second saved'));
      expect(confirmations).toHaveLength(2);

      act(() => { confirmations[0]!(); });
      expect(screen.getByText('Saved')).toBeTruthy();
      act(() => { confirmations[1]!(); });
      expect(screen.queryByText('Saved')).toBeNull();
    } finally {
      timer.mockRestore();
    }
  });

  it('protects unsaved edits during in-app navigation, with Keep editing and Discard changes', async () => {
    mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Unsaved player name' } });
    fireEvent.click(screen.getByRole('link', { name: 'Review destination' }));

    const warning = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    expect(warning.getAttribute('aria-modal')).toBe('true');
    expect(nameInput().value).toBe('Unsaved player name');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep editing' })));

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(nameInput().value).toBe('Unsaved player name');

    fireEvent.click(screen.getByRole('link', { name: 'Review destination' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Review destination page')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Display name' })).toBeNull();
  });

  it('blocks browser-back navigation and Escape keeps the editable draft', async () => {
    const { router } = mountSettings(['/review', '/settings']);
    fireEvent.change(nameInput(), { target: { value: 'Unsubmitted draft' } });
    await act(async () => { void router.navigate(-1); });

    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(nameInput().value).toBe('Unsubmitted draft');
    expect(router.state.location.pathname).toBe('/settings');
  });

  it('updates the already-registered navigation guard at the save acknowledgement boundary', async () => {
    mocks.patch.mockResolvedValueOnce({ profile: { ...initialProfile, display_name: 'Saved player' } });
    const { router, getBlocker } = mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Saved player' } });
    const guard = getBlocker.mock.calls.at(-1)?.[1];
    expect(guard).toBeDefined();
    const navigation = {
      currentLocation: router.state.location,
      nextLocation: { ...router.state.location, pathname: '/review' },
      historyAction: router.state.historyAction,
    };
    expect(guard!(navigation)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    // The router may still hold the prior predicate before effects execute.
    expect(guard!(navigation)).toBe(false);

    fireEvent.change(nameInput(), { target: { value: 'New draft' } });
    expect(guard!(navigation)).toBe(true);
  });

  it('navigates immediately after a successful save without a discard prompt', async () => {
    mocks.patch.mockResolvedValueOnce({ profile: { ...initialProfile, display_name: 'Saved player' } });
    mountSettings();
    fireEvent.change(nameInput(), { target: { value: 'Saved player' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');

    fireEvent.click(screen.getByRole('link', { name: 'Review destination' }));
    expect(await screen.findByText('Review destination page')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
