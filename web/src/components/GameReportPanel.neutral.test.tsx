// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key:string, options?: {defaultValue?:string}) => options?.defaultValue ?? key }),
}));

import GameReportPanel from './GameReportPanel';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('unknown player color in Review', () => {
  it('offers only the source-bound local report and renders side-labelled facts without personal badges', async () => {
    const review = {
      version:11, generation_mode:'local', perspective:'neutral', language:'en', audience:'beginner',
      opening:null, summary:'White 91.0%; Black 73.0%.',
      skill_assessment:'No personal skill assessment is possible until a player side is identified.',
      phases:{opening:null,middlegame:null,endgame:null},
      key_moments:[{
        ply:1, side:'black', san:'e5', fen_before:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 12',
        classification:'mistake',cp_loss:200,win_pct_delta:0,best_san:'d5',
        title:'Black: e5',prose:'Recorded engine classification.',by_user:null,
      }],
    };
    const fetched=vi.fn().mockResolvedValue(new Response(`event: done\ndata: ${JSON.stringify({review})}\n\n`,{
      status:200,headers:{'content-type':'text/event-stream'},
    }));
    vi.stubGlobal('fetch',fetched);
    const onGenerated=vi.fn();
    render(<GameReportPanel gameId={77} initial={null} userColor={null}
      modelConfigured sourceReady onGenerated={onGenerated} />);
    expect(screen.getByText(/Player color is unknown/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:/Request model-assisted report/i})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Write local report'}));
    await waitFor(()=>expect(onGenerated).toHaveBeenCalledWith(expect.objectContaining({perspective:'neutral'})));
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls[0]![0]).toBe('/api/games/77/review');
    expect(screen.getByText('Black: e5')).toBeTruthy();
    expect(screen.getByText(/No personal skill assessment/)).toBeTruthy();
    expect(screen.queryByText('review.why.yourMove')).toBeNull();
    expect(screen.queryByText('review.why.opponentMove')).toBeNull();
  });

  it('instructs reanalysis when verified saved evidence becomes stale during report generation', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error:'analysis_source_stale', reason:'analysis_game_mismatch', action:'reanalyze_game',
    }), {status:409,headers:{'content-type':'application/json'}})));
    render(<GameReportPanel gameId={77} initial={null} userColor={null} sourceReady />);
    fireEvent.click(screen.getByRole('button',{name:'Write local report'}));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',
      expect.stringContaining('The game changed. Reanalyze it before generating a report.'));
  });
});
