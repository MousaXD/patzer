// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock('../api', () => ({ api: { get: mocks.get } }));
vi.mock('../state/auth', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string | number>) => {
      const template = String(options?.defaultValue ?? key);
      return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? `{{${name}}}`));
    },
    i18n: { language: 'en' },
  }),
}));

import Insights from './Insights';

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><Insights /></MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Insights data states', () => {
  it('shows only acknowledged study-day learning events with explicit excluded scopes',async()=>{
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}:{
      games_total:1,games_analyzed:0,personal_puzzle_positions:false,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},opening_repertoire:[],mistake_taxonomy:{},phase_accuracy:{opening:0,middlegame:0,endgame:0},accuracy_trend:[],
      retention:{scope:'recorded_practice',study_day:'2026-11-12',timezone:'UTC',
        personal:{counted:1,checked_lines:1,checked_alternatives:0},
        tactics:{scheduled:0,due:0,events:{counted:1,verified_solves:0}},
        openings:{scheduled:0,events:{counted:1,first_answer_correct:0,corrected_after_retry:0}},
        activity:{scope:'counted_study_day_receipts',since:'2026-10-16',through:'2026-11-12',window_days:28,
          days:[{day:'2026-11-12',personal:1,openings:2,tactics_daily:1,tactics_recall:0}]}}
    }));
    mount();
    const summary=await screen.findByText('Study-day activity (past 28 days)');
    fireEvent.click(summary);
    expect(screen.getByText(/Regular tactics without an assigned study day are excluded/)).toBeTruthy();
    const row=screen.getByText('2026-11-12').closest('tr');
    expect(row?.textContent).toContain('2026-11-121210');
  });
  it('measures an explicit provider-qualified UTC cohort on demand and clears obsolete results on edit',async()=>{
    const coverage={saved_total:5,no_recorded_custom_start:4,known_result:2,unknown_result:2,player_color_known:3,eco_recognized:2,identified_opponent:2,stored_analysis:2,current_analysis:1,measured_player_accuracy:1,evaluated_actor_moves:4,wins:1,draws:1,losses:0,unverified_analysis:1,missing_analysis:2};
    const selected={...coverage,saved_total:2,no_recorded_custom_start:2,known_result:0,unknown_result:2,wins:0,draws:0,stored_analysis:0,current_analysis:0,measured_player_accuracy:0,unverified_analysis:0,missing_analysis:2};
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}:url.startsWith('/api/insights/v2/cohort?')?{coverage:selected,score_pct_known_results:null,avg_accuracy:null}: {
      games_total:5,games_eligible:4,games_analyzed:1,coverage,score_pct_known_results:75,avg_accuracy:80,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},opening_repertoire:[],mistake_taxonomy:{},phase_accuracy:{opening:0,middlegame:0,endgame:0},accuracy_trend:[],
    }));
    mount();const source=await screen.findByLabelText('Game source');
    expect(mocks.get.mock.calls.some(([url])=>String(url).includes('/cohort?'))).toBe(false);
    expect(screen.getByText('Known-result score: 75% · Measured accuracy: 80%')).toBeTruthy();
    fireEvent.change(source,{target:{value:'lichess'}});
    fireEvent.change(screen.getByLabelText('Exact provider opponent username'),{target:{value:'Same'}});
    fireEvent.change(screen.getByLabelText('From UTC date (inclusive)'),{target:{value:'2026-01-01'}});
    fireEvent.change(screen.getByLabelText('Until UTC date (exclusive)'),{target:{value:'2026-02-01'}});
    fireEvent.click(screen.getByRole('button',{name:'Compare selected games'}));
    await screen.findByText('Known-result score: — · Measured accuracy: —');
    const call=mocks.get.mock.calls.find(([url])=>String(url).includes('/cohort?'));
    expect(Object.fromEntries(new URLSearchParams(String(call?.[0]).split('?')[1]))).toEqual({source:'lichess',opponent:'Same',from_utc:'2026-01-01',until_utc:'2026-02-01'});
    expect(screen.getByText('0 known results · 2 unknown · W/D/L 0/0/0')).toBeTruthy();
    fireEvent.change(source,{target:{value:'imported'}});
    await waitFor(()=>expect(screen.queryByText('Known-result score: — · Measured accuracy: —')).toBeNull());
    expect(screen.queryByLabelText('Exact provider opponent username')).toBeNull();
  });
  it('shows known-outcome scores and explicit sample counts, not false losses for unknown games',async()=>{
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}: {
      games_total:7,games_eligible:6,games_analyzed:0,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},
      opening_population:{scope:'legal_standard_start_main_line',legal_replay:6,excluded_no_custom_start:0,known_side:6,stored_eco:6,grouped:6,known_result:2},
      opening_eco_evidence:{curated_prefix_match:2,pgn_header_only:1,unverified_stored:3},
      opening_repertoire:[{eco:'C20',name:'Kings Pawn',color:'white',played:3,eco_evidence:{curated_prefix_match:2,pgn_header_only:1,unverified_stored:0},wins:1,draws:1,losses:0,analyzed_games:0,accuracy_games:0,avg_accuracy:null},
        {eco:'B00',name:'Other opening',color:'black',played:3,wins:0,draws:0,losses:0,analyzed_games:0,accuracy_games:0,avg_accuracy:null}],
      mistake_taxonomy:{},phase_accuracy:{opening:0,middlegame:0,endgame:0},accuracy_trend:[],
    }));
    mount();
    const known=(await screen.findByText('Kings Pawn')).closest('tr')!;
    const unknown=screen.getByText('Other opening').closest('tr')!;
    expect(known.textContent).toContain('75%');
    expect(known.textContent).toContain('2 curated prefix matches · 1 PGN header only · 0 unverified stored codes');
    expect(screen.getByText('2 curated prefix matches · 1 PGN header only · 3 unverified stored codes')).toBeTruthy();
    expect(known.textContent).toContain('2 known · 1 unknown');
    expect(unknown.textContent).toContain('0 known · 3 unknown');
    expect(unknown.textContent).not.toContain('0%');
    expect(unknown.textContent).toContain('0 measured / 0 analyzed');
    expect(screen.getByText('6 saved games without a recorded custom start.')).toBeTruthy();
    expect(screen.getByText('6 legal standard-start replays · 0 excluded among games without a recorded custom start')).toBeTruthy();
    expect(screen.getByText('6 with stored ECO and known side · ECO is not a verified variation')).toBeTruthy();
  });
  it('prefers nullable versioned phase measurements and renders a genuine measured zero',async()=>{
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}:{games_total:3,games_analyzed:3,personal_puzzle_positions:false,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},opening_repertoire:[],mistake_taxonomy:{},accuracy_trend:[],phase_accuracy:{opening:99,middlegame:99,endgame:99},phase_samples:{opening:3,middlegame:3,endgame:3},phase_measurements:{version:1,unit:'percent',denominator:'games_with_measured_player_phase',phases:{opening:{samples:1,accuracy:0},middlegame:{samples:0,accuracy:null},endgame:{samples:2,accuracy:72.4}}}}));
    mount();await screen.findByText('Phase accuracy');
    const section=screen.getByText('Phase accuracy').closest('section')!;
    expect(section.textContent).toContain('0.0%');expect(section.textContent).toContain('Not measured');expect(section.textContent).toContain('72.4%');expect(section.textContent).not.toContain('99.0%');
  });
  it('opens general tactics rather than promising personal puzzles when analyzed games have no playable mistakes', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 2, games_analyzed: 2, personal_puzzle_positions: false,
        activity_heatmap: [], rating_trajectory: {}, time_class_stats: {},
        opening_repertoire: [], accuracy_trend: [],
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        mistake_taxonomy: {
          hung_pieces: 1, one_move_blunders: 0, back_rank: 0, missed_mate: 0,
          opening_pitfalls: 0, endgame_drift: 0, promising_to_losing: 0,
        },
      });
    });
    mount();
    expect(await screen.findByText('Your next chess step')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Practice my positions' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Try tactical puzzles' }).getAttribute('href')).toBe('/train?tab=puzzles');
  });

  it('offers personal training only when a current analyzed position has a playable solution', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 1, games_analyzed: 1, personal_puzzle_positions: true,
        activity_heatmap: [], rating_trajectory: {}, time_class_stats: {},
        opening_repertoire: [], accuracy_trend: [],
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        mistake_taxonomy: {},
      });
    });
    mount();
    expect(await screen.findByText('Your next chess step')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Explore my positions' }).getAttribute('href')).toBe('/train');
    expect(screen.queryByRole('link', { name: 'Try tactical puzzles' })).toBeNull();
  });

  it('labels opening-phase mistakes without inventing a move-15 cutoff or a specific trap', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 1, games_analyzed: 1, activity_heatmap: [], rating_trajectory: {},
        time_class_stats: {}, opening_repertoire: [], accuracy_trend: [],
        phase_accuracy: { opening: 70, middlegame: 0, endgame: 0 },
        phase_samples: { opening: 1, middlegame: 0, endgame: 0 },
        mistake_taxonomy: {
          hung_pieces: 0, one_move_blunders: 0, back_rank: 0, missed_mate: 0,
          opening_pitfalls: 1, endgame_drift: 0, promising_to_losing: 0,
        },
      });
    });
    mount();
    expect(await screen.findByText('Your next chess step')).toBeTruthy();
    expect(screen.getAllByText('Opening mistakes')).toHaveLength(2);
    expect(screen.getByText('Mistakes in positions classified as the opening phase.')).toBeTruthy();
    expect(screen.queryByText('Opening pitfalls')).toBeNull();
    expect(screen.queryByText('Mistakes before move 15')).toBeNull();
  });

  it('describes centipawn evaluation losses without claiming a player hung material', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 1, games_analyzed: 1, activity_heatmap: [], rating_trajectory: {},
        time_class_stats: {}, opening_repertoire: [], accuracy_trend: [],
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        mistake_taxonomy: {
          hung_pieces: 1, one_move_blunders: 0, back_rank: 0, missed_mate: 0,
          opening_pitfalls: 0, endgame_drift: 0, promising_to_losing: 0,
        },
      });
    });
    mount();
    expect(await screen.findByText('Your next chess step')).toBeTruthy();
    expect(screen.getAllByText('High-cost mistakes')).toHaveLength(2);
    const explanation = screen.getByText('Moves losing ≥2 pawns of engine evaluation, not necessarily material.');
    expect(explanation.classList.contains('truncate')).toBe(false);
    expect(explanation.className).toContain('break-words');
    expect(screen.queryByText('Hung pieces')).toBeNull();
    expect(screen.queryByText(/material lost/i)).toBeNull();
  });

  it.each([1,3])('distinguishes one-game repetition from %i affected games and opens a stamped practice target only when supported',async(affected)=>{
    const example={game_id:12,ply:3,san:'g4',source_revision:2,analysis_generation:4,analysis_epoch:5,practice_available:true};
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}:{
      games_total:4,games_analyzed:4,personal_puzzle_positions:true,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},opening_repertoire:[],accuracy_trend:[],phase_accuracy:{opening:0,middlegame:0,endgame:0},
      mistake_taxonomy:{hung_pieces:6,one_move_blunders:0,back_rank:0,missed_mate:0,opening_pitfalls:0,endgame_drift:0,promising_to_losing:0},
      pattern_evidence:{version:1,categories:{hung_pieces:{affected_games:affected,eligible_games:4,tagged_moves:6,eligible_user_moves:50,examples:[example],practice_example:example}}}
    }));
    mount();expect(await screen.findByText(affected+' of 4 measured games · 6 of 50 measured player moves tagged.')).toBeTruthy();
    expect(screen.getByRole('link',{name:'Practice a saved example'}).getAttribute('href')).toBe('/train?game_id=12&ply=3&source_revision=2&analysis_generation=4&analysis_epoch=5');
    expect(screen.getByRole('link',{name:'Review supporting game'}).getAttribute('href')).toBe('/review/12?ply=3');
    expect(screen.getByText(affected+' / 4 measured games · 6 tagged moves')).toBeTruthy();
    const cta=screen.queryByRole('link',{name:'Practice a matching position'});
    if(affected===1){expect(cta).toBeNull();expect(screen.getByText(/not enough evidence/)).toBeTruthy();}
    else expect(cta?.getAttribute('href')).toBe('/train?game_id=12&ply=3&source_revision=2&analysis_generation=4&analysis_epoch=5');
  });

  it('distinguishes phase opportunities from the all-game denominator, including no endgame opportunities',async()=>{
    const pattern={affected_games:1,eligible_games:4,tagged_moves:2,eligible_user_moves:50,opportunity_games:2,opportunity_moves:8,examples:[],practice_example:null};
    mocks.get.mockImplementation((url:string)=>Promise.resolve(url==='/api/achievements'?{achievements:[]}:{
      games_total:4,games_analyzed:4,activity_heatmap:[],rating_trajectory:{},time_class_stats:{},opening_repertoire:[],accuracy_trend:[],phase_accuracy:{opening:0,middlegame:0,endgame:0},
      mistake_taxonomy:{hung_pieces:0,one_move_blunders:0,back_rank:0,missed_mate:0,opening_pitfalls:2,endgame_drift:0,promising_to_losing:0},
      pattern_evidence:{version:1,categories:{opening_pitfalls:pattern,endgame_drift:{...pattern,affected_games:0,tagged_moves:0,opportunity_games:0,opportunity_moves:0}}}
    }));
    mount();expect(await screen.findByText('1 of 4 measured games · 2 of 50 measured player moves tagged.')).toBeTruthy();
    expect(screen.getAllByText('2 games with 8 measured player moves in this phase.')).toHaveLength(2);
    expect(screen.getByText('0 games with 0 measured player moves in this phase.')).toBeTruthy();
  });

  it('does not disguise a failed statistics request as no games', async () => {
    let offline = true;
    mocks.get.mockImplementation((url: string) => {
      if (url.includes('/api/achievements')) return Promise.resolve({ achievements: [] });
      return offline
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ games_total: 0, games_analyzed: 0 });
    });
    mount();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Insights are temporarily unavailable');
    expect(screen.queryByText('No insights yet')).toBeNull();
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No insights yet')).toBeTruthy();
  });

  it('treats the achievements failure independently from a valid statistics report', async () => {
    let achievementsOffline = true;
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return achievementsOffline
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 2, games_analyzed: 0,
        activity_heatmap: [], rating_trajectory: {}, time_class_stats: {},
        opening_repertoire: [], mistake_taxonomy: {},
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 }, accuracy_trend: [],
      });
    });
    mount();
    expect(await screen.findByText('Achievements could not be loaded.')).toBeTruthy();
    expect(screen.queryByText('Play and analyze games to start earning badges.')).toBeNull();

    achievementsOffline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Play and analyze games to start earning badges.')).toBeTruthy();
  });

  it('grounds the suggested next step in observed move categories and distinguishes missing phase data', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 8, games_analyzed: 3, personal_puzzle_positions: true, activity_heatmap: [], rating_trajectory: {},
        time_class_stats: {}, opening_repertoire: [], accuracy_trend: [],
        phase_accuracy: { opening: 72.4, middlegame: 0, endgame: 80.2 },
        phase_samples: { opening: 3, middlegame: 0, endgame: 1 },
        mistake_taxonomy: {
          hung_pieces: 2, one_move_blunders: 0, back_rank: 0, missed_mate: 0,
          opening_pitfalls: 4, endgame_drift: 1, promising_to_losing: 0,
        },
      });
    });
    mount();
    expect(await screen.findByText('Your next chess step')).toBeTruthy();
    expect(screen.getAllByText('Opening mistakes').length).toBeGreaterThan(0);
    // The test translation mock returns default templates verbatim.
    expect(screen.getByText(/tagged moves across your analyzed games/)).toBeTruthy();
    expect(screen.getByText('Not measured')).toBeTruthy();
    expect(screen.queryByText('0.0%')).toBeNull();
    expect(screen.getByRole('link', { name: 'Explore my positions' }).getAttribute('href')).toBe('/train');
  });

  it('explains historical rating changes and does not invent a trend from one point', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 6, games_analyzed: 0, activity_heatmap: [], time_class_stats: {},
        opening_repertoire: [], mistake_taxonomy: {}, accuracy_trend: [],
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        rating_trajectory: {
          rapid: [
            { t: '2026-09-01T12:00:00Z', r: 1250 },
            { t: '2026-10-04T12:00:00Z', r: 1310 },
            { t: '2026-11-12T12:00:00Z', r: 1298 },
          ],
          blitz: [{ t: '2026-11-12T12:00:00Z', r: 1050 }],
        },
      });
    });
    mount();
    expect(await screen.findByText('Rating trajectory')).toBeTruthy();
    expect(screen.getByText('Local rated PvP history · dates in UTC')).toBeTruthy();
    expect(screen.getByText('+48 since first recorded rating')).toBeTruthy();
    expect(screen.getByText('3 recorded ratings', { exact: false })).toBeTruthy();
    expect(screen.getByText('One rating recorded — no trend to compare')).toBeTruthy();
    expect(screen.getByText('1 recorded rating')).toBeTruthy();
    expect(screen.getByText('Only recorded rating updates appear here. Changes compare the first and last recorded value in each time class.')).toBeTruthy();
  });

  it('uses exact lifetime rating count for an already condensed server series',async()=>{
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 4000, games_analyzed: 0, activity_heatmap: [], time_class_stats: {},
        opening_repertoire: [], mistake_taxonomy: {}, accuracy_trend: [],
        phase_accuracy: {opening:0,middlegame:0,endgame:0},
        rating_trajectory:{rapid:[{t:'2026-01-01T00:00:00Z',r:1000},{t:'2026-06-01T00:00:00Z',r:1400}]},
        rating_trajectory_counts:{rapid:4000},
      });
    });
    mount();
    expect(await screen.findByText('4000 recorded ratings',{exact:false})).toBeTruthy();
    expect(screen.getByText('+400 since first recorded rating')).toBeTruthy();
    expect(screen.getByText(/Long histories are condensed/)).toBeTruthy();
  });

  it('labels an accuracy history by analyzed-game count and recorded period', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 14, games_analyzed: 3, activity_heatmap: [], rating_trajectory: {},
        time_class_stats: {}, opening_repertoire: [], mistake_taxonomy: {},
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        accuracy_trend: [
          { t: '2026-10-01T12:00:00Z', acc: 52.5, result: 'loss' },
          { t: '2026-10-16T12:00:00Z', acc: 70.5, result: 'win' },
          { t: '2026-11-12T12:00:00Z', acc: 75, result: 'draw' },
        ],
      });
    });
    mount();
    expect(await screen.findByText('3 analyzed games')).toBeTruthy();
    expect(screen.getByText('avg 66.0%')).toBeTruthy();
    expect(screen.getByText('Each point is one of your latest analyzed games. The average covers only the games shown; changes between individual games do not automatically mean you are improving or declining.')).toBeTruthy();
    expect(screen.getByText('Draw / unknown')).toBeTruthy();
    expect(screen.getByText('Oct 1, 2026')).toBeTruthy();
    expect(screen.getByText('Nov 12, 2026')).toBeTruthy();
  });

  it('does not draw a misleading accuracy trend from a single analyzed game', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 1, games_analyzed: 1, activity_heatmap: [], rating_trajectory: {},
        time_class_stats: {}, opening_repertoire: [], mistake_taxonomy: {},
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        accuracy_trend: [{ t: '2026-11-12T12:00:00Z', acc: 72.4, result: 'win' }],
      });
    });
    mount();
    expect(await screen.findByText('1 analyzed game')).toBeTruthy();
    expect(screen.getByText('One analyzed game is not enough to show an accuracy trend.')).toBeTruthy();
    const chart = screen.getByRole('img', { name: 'Accuracy trend across analyzed games' });
    expect(chart.querySelectorAll('circle')).toHaveLength(1);
    expect(chart.querySelectorAll('path')).toHaveLength(0);
  });

  it('does not paint unclassified outcomes as losses or hide unknown time controls', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/api/achievements') return Promise.resolve({ achievements: [] });
      return Promise.resolve({
        games_total: 13, games_analyzed: 2, activity_heatmap: [], rating_trajectory: {},
        opening_repertoire: [], mistake_taxonomy: {}, accuracy_trend: [],
        phase_accuracy: { opening: 0, middlegame: 0, endgame: 0 },
        time_class_stats: {
          rapid: { games: 10, wins: 4, draws: 2, losses: 3, analyzed_games: 2, accuracy_games: 1, avg_accuracy: 76.4 },
          other: { games: 3, wins: 2, draws: 0, losses: 1, analyzed_games: 0, accuracy_games: 0, avg_accuracy: null },
        },
      });
    });
    mount();
    expect(await screen.findByText('Accuracy 76.4% · 1 measured game')).toBeTruthy();
    expect(screen.getByText('Other / unspecified')).toBeTruthy();
    expect(screen.getByText('1 other result')).toBeTruthy();
    expect(screen.getByText('Accuracy not measured')).toBeTruthy();
    const rapidBar = screen.getByRole('img', { name: '10 results: 4 wins, 2 draws, 3 losses, 1 other results' });
    const segments = rapidBar.querySelectorAll<HTMLElement>('div');
    expect(Array.from(segments).map((e) => e.style.width)).toEqual(['40%', '20%', '30%']);
    expect(screen.getByText('Includes saved games without a custom start, even if the result is missing. Accuracy uses measured player-side analysis; other outcomes are not losses.')).toBeTruthy();
  });
});
