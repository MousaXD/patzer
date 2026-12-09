import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { Chess } from 'chess.js';
import Database from 'better-sqlite3';
import { saveFixtureAnalysis } from './fixtures/admittedAnalysis.js';

// Real cookie sessions, local-only consented MCP grants and one disposable DB;
// no provider traffic, engine runs or learning writes. Total: 15 owned + 1 other.
const scratch = mkdtempSync(join(tmpdir(), 'patzer-opening-acceptance-'));
process.env.DB_PATH = join(scratch, 'acceptance.db');
process.env.HOST = '127.0.0.1';
process.env.TRUST_PROXY = 'false';
process.env.PUBLIC_BASE_URL = '';
process.env.PATZER_LOCAL_MCP_GRANTS = 'true';

const origin = 'http://127.0.0.1:8800';
const local = { incoming: { socket: { remoteAddress: '127.0.0.1', remoteFamily: 'IPv4' } } };
const app = new Hono();
let db: typeof import('../src/db.js')['db'];
let writer: Database.Database;
let ownerCookie: string;
let otherCookie: string;
let grant: { id: number; grant: string };

async function request(path: string, headers: Record<string, string> = {}, method = 'GET', body?: unknown) {
  return app.request(origin + path, {
    method,
    headers: { Host: '127.0.0.1:8800', 'X-Requested-With': 'patzer', ...headers,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, local);
}
async function read(path: string, headers: Record<string, string> = { Cookie: ownerCookie }): Promise<any> {
  const response = await request(path, headers);
  expect(response.status, path).toBe(200);
  return response.json();
}
const bearer = () => ({ Authorization: 'Bearer ' + grant.grant });
const cohortQuery = 'source=imported&eco=C20&player_color=white';
const unknownQuery = 'source=imported&eco=D00&player_color=white';

// Counts are calculated by hand from the explicit fixture, NOT from any
// application query. Exclusions 111/112/113 are malformed, empty and explicit
// setup; 114 is a recorded custom start. Invalid ECO 109 and unknown actor
// 107 remain legal tree exposure but do not form a grouped opening row.
const expectedPopulation = {
  scope: 'legal_standard_start_main_line',
  legal_replay: 11,
  excluded_no_custom_start: 3,
  known_side: 10,
  stored_eco: 10,
  grouped: 9,
  known_result: 6,
} as const;
const expectedC20White = {
  eco: 'C20', color: 'white', played: 3,
  wins: 1, losses: 1, draws: 0, results_known: 2, other_results: 1,
  score_pct_known_results: 50, analyzed_games: 1, accuracy_games: 1, avg_accuracy: 100,
} as const;
const expectedD00White = {
  eco: 'D00', color: 'white', played: 3,
  wins: 0, losses: 0, draws: 0, results_known: 0, other_results: 3,
  score_pct_known_results: null, analyzed_games: 1, accuracy_games: 0, avg_accuracy: null,
} as const;
const expectedRoot = {
  played: 11, wins: 3, losses: 2, draws: 1, results_known: 6,
  other_results: 5, unknown_side: 1, analyzed_games: 2, accuracy_games: 1,
  avg_accuracy: 100,
} as const;

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  const { grantRouteBoundary } = await import('../src/auth/middleware.js');
  const { legacyMcpBoundary } = await import('../src/mcp/legacyPolicy.js');
  app.use('*', grantRouteBoundary);
  app.use('*', legacyMcpBoundary);
  app.route('/api/mcp-grants', (await import('../src/routes/mcpGrants.js')).default);
  app.route('/api/mcp-read', (await import('../src/routes/mcpReads.js')).default);
  app.route('/api/insights/v2', (await import('../src/routes/insightsV2.js')).default);
  app.route('/api/openings', (await import('../src/routes/openings.js')).default);

  db.exec("INSERT INTO users(id,username,password_hash,role) VALUES(1,'opening-owner','x','user'),(2,'opening-other','x','user'); INSERT INTO profiles(user_id,display_name) VALUES(1,'Owner'),(2,'Other')");
  ownerCookie = SESSION_COOKIE_NAME + '=' + encodeURIComponent(createSession(1));
  otherCookie = SESSION_COOKIE_NAME + '=' + encodeURIComponent(createSession(2));
  const insert = db.prepare(`INSERT INTO games
    (id,user_id,source,pgn,white,black,result,user_color,eco,start_fen)
    VALUES(?,?,'imported',?,'Owner','Opponent',?,?,?,?)`);
  const add = (id: number, pgn: string, result: string | null, side: string | null, eco: string,
    start: string | null = null, owner = 1) => insert.run(id, owner, pgn, result, side, eco, start);
  const standard = new Chess().fen();
  db.transaction(() => {
    add(101, '1. e4 e5 *', 'win', 'white', 'C20');  // admitted, measured 100
    add(102, '1. e4 e5 *', 'loss', 'white', 'C20'); // stale analysis, still exposure
    add(103, '1. e4 e5 *', null, 'white', 'C20');   // unknown outcome, no analysis
    add(104, '1. d4 d5 *', null, 'white', 'D00');   // invalid analysis
    add(105, '1. d4 d5 *', null, 'white', 'D00');   // admitted all-book, unmeasured
    add(106, '1. d4 d5 *', null, 'white', 'D00');   // unknown, unanalyzed
    add(107, '1. Nf3 d5 *', 'win', null, 'A04');    // valid unknown actor
    add(108, '1. c4 e5 *', 'draw', 'black', 'A10');
    add(109, '1. e4 c5 *', 'win', 'white', 'X00');  // invalid ECO, valid tree game
    add(110, '1. e4 e5 *', null, 'black', 'C20');
    add(111, '1. e4 e5 2. e5 *', 'win', 'white', 'C20'); // illegal replay
    add(112, '*', 'win', 'white', 'C20');                  // empty replay
    add(113, `[SetUp "1"]\n[FEN "${standard}"]\n\n1. e4 *`, 'win', 'white', 'C20');
    add(114, '1. e4 *', 'loss', 'white', 'C20', standard); // custom start
    add(115, '1. d4 Nf6 *', 'loss', 'white', 'A40');
    add(116, '1. e4 e5 *', 'win', 'white', 'C20', null, 2); // other owner
  })();
  saveFixtureAnalysis(db, 101);
  saveFixtureAnalysis(db, 102);
  saveFixtureAnalysis(db, 104);
  saveFixtureAnalysis(db, 105, { book: [1, 2] });
  // These writes are fixture setup, not route read side effects. The analysis
  // for 102 has an obsolete source revision; 104 has malformed move evidence.
  db.prepare("UPDATE games SET pgn='1. e4 e5 {source revision changed} *' WHERE id=102").run();
  db.prepare("UPDATE analyses SET moves_json='[]' WHERE game_id=104").run();
  writer = new Database(db.name);
  const issued = await request('/api/mcp-grants', { Cookie: ownerCookie }, 'POST',
    { expires_in: 3600, include_learning: true });
  expect(issued.status).toBe(201);
  grant = await issued.json() as typeof grant;
});

afterAll(async () => {
  try {
    if (grant?.id && ownerCookie) await request('/api/mcp-grants/' + grant.id,
      { Cookie: ownerCookie }, 'DELETE');
  } finally {
    try { writer?.close(); } catch { /* best effort */ }
    try { db?.close(); } catch { /* best effort */ }
    rmSync(scratch, { recursive: true, force: true });
  }
});

describe('PZ-027/032: exact legal opening exposure and known/measured denominators', () => {
  it('reconciles hand-counted legal prefixes and separate result/accuracy counts in real authenticated REST', async () => {
    const lifetime = await read('/api/insights/v2');
    expect(lifetime).toMatchObject({
      games_total: 15, games_eligible: 14,
      coverage: { saved_total: 15, no_recorded_custom_start: 14,
        stored_analysis: 4, current_analysis: 2, unverified_analysis: 2,
        measured_player_accuracy: 1 },
      opening_population: expectedPopulation,
    });
    const group = (eco: string, color: string) =>
      (lifetime.opening_repertoire as Record<string, unknown>[]).find(row => row.eco === eco && row.color === color);
    expect(group('C20', 'white')).toMatchObject(expectedC20White);
    expect(group('D00', 'white')).toMatchObject(expectedD00White);
    expect(group('C20', 'black')).toMatchObject({
      played: 1, results_known: 0, other_results: 1, score_pct_known_results: null,
      accuracy_games: 0, avg_accuracy: null,
    });
    expect(lifetime.opening_repertoire).toHaveLength(5);

    const tree = await read('/api/openings/tree?view=branch&owner_id=1');
    expect(tree).toMatchObject({ total_games: 11, root: expectedRoot,
      branch: { moves: [], page: 0, total_branches: 4 } });
    expect(Object.fromEntries((tree.root.children as {san:string;played:number}[]).map(n=>[n.san,n.played])))
      .toEqual({ e4: 5, d4: 4, Nf3: 1, c4: 1 });
    expect(await read('/api/openings/tree?view=branch&moves=e4')).toMatchObject({
      total_games: 11, root: { san: 'e4', played: 5, wins: 2, losses: 1,
        results_known: 3, other_results: 2, analyzed_games: 1,
        children: [{ san: 'e5', played: 4 }, { san: 'c5', played: 1 }] },
    });
    const scopedTree = await read('/api/openings/tree?view=branch&' + cohortQuery);
    expect(scopedTree).toMatchObject({ total_games: 3, root: {
      played: 3, wins: 1, losses: 1, draws: 0, results_known: 2,
      other_results: 1, analyzed_games: 1, accuracy_games: 1,
      avg_accuracy: 100, unknown_side: 0, children: [{ san: 'e4', played: 3 }],
    } });
    const trainer = await read('/api/openings/trainer/repertoire?' + cohortQuery);
    expect(trainer).toMatchObject({ white: { exposure_games: 3, games: 1 },
      black: { exposure_games: 0, games: 0 } });
    const known = await read('/api/insights/v2/cohort?' + cohortQuery);
    // Cohort score intentionally uses saved eligible metadata, INCLUDING 111,
    // 112 and 113 (illegal/empty/explicit setup); 114 is saved but custom.
    // Legal opening rows independently include only 101/102/103. Never equate
    // saved-cohort 4W/1L score (80%) to legal opening 1W/1L score (50%).
    expect(known).toMatchObject({ coverage: { saved_total: 7,
      no_recorded_custom_start: 6, known_result: 5, unknown_result: 1,
      wins: 4, losses: 1, measured_player_accuracy: 1, current_analysis: 1 },
      opening_population: { legal_replay: 3, grouped: 3 },
      opening_repertoire: [expectedC20White], score_pct_known_results: 80,
      avg_accuracy: 100 });
    const unknown = await read('/api/insights/v2/cohort?' + unknownQuery);
    expect(unknown).toMatchObject({ coverage: { saved_total: 3, known_result: 0,
      unknown_result: 3, current_analysis: 1, measured_player_accuracy: 0 },
      opening_population: { legal_replay: 3, grouped: 3 },
      opening_repertoire: [expectedD00White], score_pct_known_results: null,
      avg_accuracy: null });
    expect(await read('/api/openings/tree?view=branch&' + unknownQuery))
      .toMatchObject({ total_games: 3, root: { played: 3, results_known: 0,
        other_results: 3, analyzed_games: 1, accuracy_games: 0, avg_accuracy: null } });
  });

  it('distinguishes curated prefix corroboration, header-only and unverified stored ECO without altering cohort membership', async()=>{
    // Use one previously unmeasured row: header evidence is not a
    // position match. Do not infer the original importer from a matching code.
    const before=writer.prepare('SELECT pgn,eco FROM games WHERE id=103').get() as {pgn:string;eco:string};
    try{
      writer.prepare("UPDATE games SET pgn=?,eco='D00' WHERE id=103").run('[ECO "D00"]\n\n1. e4 e5 *');
      const rest=await read('/api/insights/v2/cohort?source=imported&eco=D00&player_color=white');
      expect(rest.opening_population.grouped).toBe(4);
      expect(rest.opening_eco_evidence.pgn_header_only).toBe(1);
      const mcp=await read('/api/mcp-read/learning?cohort=1&source=imported&eco=D00&player_color=white',bearer());
      expect(mcp.opening_eco_evidence).toEqual(rest.opening_eco_evidence);
      expect(mcp.opening_repertoire[0].eco_evidence).toEqual(rest.opening_eco_evidence);
      writer.prepare('UPDATE games SET pgn=? WHERE id=103').run('1. e4 e5 {ECO "D00"} *');
      const unknown=await read('/api/insights/v2/cohort?source=imported&eco=D00&player_color=white');
      expect(unknown.opening_eco_evidence.pgn_header_only).toBe(0);
      expect(unknown.opening_eco_evidence.unverified_stored).toBe(rest.opening_eco_evidence.unverified_stored+1);
      const c20=await read('/api/insights/v2/cohort?'+cohortQuery);
      expect(c20.opening_eco_evidence).toEqual({curated_prefix_match:2,pgn_header_only:0,unverified_stored:0});
      expect(c20.opening_repertoire[0].eco_evidence).toEqual(c20.opening_eco_evidence);
    }finally{writer.prepare('UPDATE games SET pgn=?,eco=? WHERE id=103').run(before.pgn,before.eco);}
  });

  it('agrees with an explicitly consented local MCP projection without broadening the grant', async () => {
    const rest = await read('/api/insights/v2/cohort?' + cohortQuery);
    const mcp = await read('/api/mcp-read/learning?cohort=1&' + cohortQuery, bearer());
    expect({ ...mcp, as_of_utc: null }).toEqual({ ...rest, as_of_utc: null });
    expect(mcp.opening_repertoire).toEqual([expect.objectContaining(expectedC20White)]);
    const allUnknown = await read('/api/mcp-read/learning?cohort=1&' + unknownQuery, bearer());
    expect(allUnknown).toMatchObject({ opening_repertoire: [expectedD00White],
      score_pct_known_results: null, avg_accuracy: null });
    const life = await read('/api/insights/v2');
    const learning = await read('/api/mcp-read/learning', bearer());
    expect(learning.insights.opening_population).toEqual(expectedPopulation);
    expect(learning.insights.opening_repertoire).toEqual(
      life.opening_repertoire.map(({ name: _name, ...row }: Record<string,unknown>) => row));
    expect((await request('/api/mcp-read/learning?cohort=1&' + cohortQuery)).status).toBe(401);
    expect((await request('/api/openings/tree?view=branch&' + cohortQuery, bearer())).status).toBe(403);
    expect((await request('/api/insights/v2/cohort?' + cohortQuery, bearer())).status).toBe(403);
    expect((await request('/api/openings/tree?owner_id=2', { Cookie: ownerCookie })).status).toBe(409);
    expect(await read('/api/openings/tree?view=branch', { Cookie: otherCookie }))
      .toMatchObject({ total_games: 1, root: { played: 1, children: [{ san: 'e4', played: 1 }] } });
    expect(await read('/api/insights/v2', { Cookie: otherCookie }))
      .toMatchObject({ games_total: 1, opening_population: { legal_replay: 1 },
        opening_repertoire: [{ eco: 'C20', color: 'white', played: 1 }] });
  });

  it('keeps source-only exposure after source A-B-A while fencing stale/invalid accuracy, with no read-side writes', async () => {
    const snapshots = () => ({
      games: db.prepare('SELECT id,source_revision,analysis_epoch,pgn FROM games ORDER BY id').all(),
      analyses: db.prepare('SELECT game_id,analysis_generation,moves_json FROM analyses ORDER BY game_id').all(),
      signed: db.prepare('SELECT * FROM opening_source_prefixes ORDER BY game_id').all(),
    });
    const unchanged = snapshots();
    await read('/api/insights/v2');
    await read('/api/openings/tree?view=branch');
    await read('/api/openings/trainer/repertoire?' + cohortQuery);
    await read('/api/mcp-read/learning?cohort=1&' + cohortQuery, bearer());
    expect(snapshots()).toEqual(unchanged);

    const before = await read('/api/openings/tree?view=branch');
    try {
      writer.prepare("UPDATE games SET pgn='1. illegal *' WHERE id=101").run();
      const reduced = await read('/api/insights/v2');
      expect(reduced.opening_population).toMatchObject({
        legal_replay: 10, excluded_no_custom_start: 4,
      });
      const reducedGroups = reduced.opening_repertoire as {eco:string;color:string;played:number}[];
      expect(reducedGroups.find(row=>row.eco==='D00'&&row.color==='white')).toMatchObject({played:3});
      expect(reducedGroups.find(row=>row.eco==='C20'&&row.color==='white')).toMatchObject({played:2});
      expect((await request('/api/openings/tree?view=branch&page=1&snapshot=' +
        before.branch.snapshot, { Cookie: ownerCookie })).status).toBe(409);
      writer.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=101").run();
      const restored = await read('/api/openings/tree?view=branch');
      expect(restored).toMatchObject({ total_games: 11, root: {
        played: 11, analyzed_games: 1, accuracy_games: 0, avg_accuracy: null } });
      expect(await read('/api/insights/v2/cohort?' + cohortQuery)).toMatchObject({
        opening_repertoire: [{ ...expectedC20White,
          analyzed_games: 0, accuracy_games: 0, avg_accuracy: null }],
        avg_accuracy: null,
      });
      expect(await read('/api/mcp-read/learning?cohort=1&' + cohortQuery, bearer()))
        .toMatchObject({ opening_repertoire: [{ played: 3, analyzed_games: 0,
          accuracy_games: 0, avg_accuracy: null }] });
    } finally {
      writer.prepare("UPDATE games SET pgn='1. e4 e5 *' WHERE id=101 AND pgn<>'1. e4 e5 *'").run();
    }
  });
});
