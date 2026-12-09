import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

// Log sink controls only: no real native admission, scheduler, process,
// provider, account, or storage is exercised by these injected errors.
const mocks=vi.hoisted(()=>({
  claim:vi.fn(),run:vi.fn(),failAuto:vi.fn(),failFinished:vi.fn(),
  defer:vi.fn(),analyze:vi.fn(),review:vi.fn(),settle:vi.fn(),
}));
vi.mock('../src/db.js',()=>({db:{name:'synthetic-log-control'}}));
vi.mock('../src/routes/analyze.js',()=>({analyzePgnFull:mocks.analyze}));
vi.mock('../src/chess/engineProcessBudget.js',()=>({runOwnerAnalysis:mocks.run}));
vi.mock('../src/chess/durableAnalysisJobs.js',()=>({claimDurableAnalysis:mocks.claim}));
vi.mock('../src/chess/autoAnalysisJobs.js',()=>({renewAutoAnalysis:vi.fn(),completeAutoAnalysis:vi.fn(),failAutoAnalysis:mocks.failAuto,settleObsoleteRequestedAnalysis:mocks.settle,recordRequestedProgress:vi.fn()}));
vi.mock('../src/chess/finishedAnalysisJobs.js',()=>({renewFinishedAnalysis:vi.fn(),completeFinishedAnalysis:vi.fn(),failFinishedAnalysis:mocks.failFinished}));
vi.mock('../src/chess/durableAnalysisSchedule.js',()=>({deferDurableAnalysis:mocks.defer}));
vi.mock('../src/autoReview.js',()=>({kickAutoReview:mocks.review}));
import {kickFinishedAnalysis} from '../src/finishedAnalysisWorker.js';

const fixture={id:9,source:{user_id:1,pgn:'1. e4 *',user_color:'white',opponent_rating_before:null}};
beforeEach(()=>vi.resetAllMocks());
afterEach(()=>vi.restoreAllMocks());
describe('durable analysis diagnostic privacy',()=>{
  it('records a fixed job diagnostic and keeps failure accounting without raw error payloads',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    mocks.claim.mockReturnValueOnce({kind:'auto',job:fixture}).mockReturnValue(null);
    mocks.run.mockRejectedValueOnce(Error('synthetic-private-pgn-and-provider-message'));
    expect(await kickFinishedAnalysis()).toEqual(new Set());
    expect(mocks.failAuto).toHaveBeenCalledWith({name:'synthetic-log-control'},fixture);
    expect(mocks.failFinished).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['[durable-analysis] job_failed kind=auto reason=analysis_failed']]);
  });
  it('retains an exact requested claim if native cleanup is unconfirmed',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    mocks.claim.mockReturnValueOnce({kind:'auto',job:{...fixture,requestId:'explicit-fixture'}}).mockReturnValue(null);
    mocks.run.mockRejectedValueOnce(Error('analysis_cleanup_unconfirmed'));
    expect(await kickFinishedAnalysis()).toEqual(new Set());
    expect(mocks.failAuto).not.toHaveBeenCalled();
    expect(mocks.defer).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['[durable-analysis] job_failed kind=auto reason=cleanup_unconfirmed']]);
  });
  it('does not dump a rejected sweep exception object',async()=>{
    const error=vi.spyOn(console,'error').mockImplementation(()=>{});
    mocks.claim.mockImplementationOnce(()=>{throw Error('synthetic-private-database-path');});
    expect(await kickFinishedAnalysis()).toEqual(new Set());
    expect(error.mock.calls).toEqual([['[durable-analysis] sweep_failed']]);
  });
});
