// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth, type User } from '../state/auth';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key:string) => key }) }));
const tts = vi.hoisted(() => ({ speak:vi.fn(), cancel:vi.fn() }));
vi.mock('../lib/tts', () => tts);

import CoachPanel from './CoachPanel';

const mockFetch = vi.fn();
const checked = '/api/coach/saved-explain';
const request = () => ({ url:checked, body:{ game_id:17, ply:5, owner_id:1, source_revision:2, analysis_generation:3, analysis_epoch:3 } });
function show() {
  return render(<MemoryRouter><CoachPanel systemConfigured deterministicSaved request={request}
    autoPlay debounceMs={0} triggerKey="5:3" /></MemoryRouter>);
}
const successful = () => new Response(
  'data: Played: White g4.\r\n\r\nevent: done\r\ndata: \r\n\r\n',
  { status:200, headers:{ 'content-type':'text/event-stream' } },
);

beforeEach(() => {
  useAuth.getState().setUser({ id:1, profile:{ tts_enabled:0 } } as User);
  mockFetch.mockReset();
  tts.speak.mockClear();
  vi.stubGlobal('fetch', mockFetch);
  try { localStorage.removeItem('coach.mute'); } catch { /* ignore */ }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuth.getState().setUser(null);
});

describe('deterministic saved Review coaching', () => {
  it('explains a stale saved source and allows an explicit retry using only the same local endpoint', async () => {
    mockFetch.mockResolvedValueOnce(new Response('{"error":"analysis_source_stale"}', {status:409}))
      .mockResolvedValueOnce(successful());
    show();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('coach.savedStale'));
    fireEvent.click(screen.getByRole('button',{name:'coach.savedRetry'}));
    await waitFor(() => expect(screen.getByText('Played: White g4.')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls.every(([url])=>url===checked)).toBe(true);
    const lastBody=JSON.parse(mockFetch.mock.calls[1]![1].body);
    expect(lastBody).toEqual(request().body);
  });

  it('never displays unfinished saved explanation as verified coaching', async () => {
    mockFetch.mockResolvedValueOnce(new Response('data: incomplete tactical claim\n\n', {status:200}))
      .mockResolvedValueOnce(successful());
    show();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('coach.savedIncomplete'));
    expect(screen.queryByText('incomplete tactical claim')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'coach.savedRetry'}));
    await waitFor(() => expect(screen.getByText('Played: White g4.')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not speak a completed response after its Review source is unmounted', async () => {
    useAuth.getState().setUser({ id:1, profile:{ tts_enabled:1, tts_voice:null, tts_rate:1, tts_pitch:1, language:'en' } } as User);
    let finishRead!: () => void;
    const reader = {
      read:vi.fn().mockResolvedValueOnce({done:false,value:new TextEncoder().encode(
        'data: Source-bound explanation.\n\nevent: done\ndata: \n\n',
      )}).mockImplementationOnce(()=>new Promise(resolve=>{
        finishRead=()=>resolve({done:true,value:undefined});
      })),
      cancel:vi.fn().mockResolvedValue(undefined),
    };
    mockFetch.mockResolvedValue({ok:true,status:200,body:{getReader:()=>reader}});
    show();
    await waitFor(()=>expect(reader.read).toHaveBeenCalledTimes(2));
    cleanup();
    await act(async()=>finishRead());
    expect(tts.speak).not.toHaveBeenCalled();
  });
});
