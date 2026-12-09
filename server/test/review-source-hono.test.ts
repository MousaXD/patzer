import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chess } from 'chess.js';
import Database from 'better-sqlite3';
import type { AnalyzedMove } from '../src/types.js';
import { SCORING_VERSION, normalizeEval } from '../src/chess/classifier.js';
import { recalculateAnalysisFromMoves } from '../src/chess/accuracyBackfill.js';
import { analysisSourceHash, loadAnalysisGameSource } from '../src/chess/analysisSource.js';

// The actual authenticated Hono route and actual SQLite persistence run with
// entirely synthetic games, no engine binary, no hosted model or live data.
const model = vi.hoisted(() => ({
  enabled: false,
  entered: null as (() => void) | null,
  aborted: false,
}));
vi.mock('../src/coach/llm.js', () => ({
  llmConfigured: () => model.enabled,
  chatJsonRetry: vi.fn(async (_messages: unknown, opts: { signal?: AbortSignal }) => {
    model.entered?.();
    await new Promise<never>((_resolve, reject) => {
      if (opts.signal?.aborted) {
        model.aborted = true;
        reject(new Error('llm_aborted'));
        return;
      }
      opts.signal?.addEventListener('abort', () => {
        model.aborted = true;
        reject(new Error('llm_aborted'));
      }, { once: true });
    });
  }),
}));

const dir = mkdtempSync(join(tmpdir(), 'patzer-review-source-hono-'));
process.env.DB_PATH = join(dir, 'fixture.db');

const fool = '[Event "Synthetic"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
const scholar = '[Event "Synthetic"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0';

function evidence(pgn: string): AnalyzedMove[] {
  const chess = new Chess();
  chess.loadPgn(pgn);
  return chess.history({ verbose: true }).map((m, index) => ({
    ply: index + 1, san: m.san, uci: `${m.from}${m.to}${m.promotion ?? ''}`,
    fen_before: m.before, fen_after: m.after,
    eval_before_cp: 0, eval_after_cp: new Chess(m.after).isCheckmate()
      ? normalizeEval(null, 0, new Chess(m.after).turn()) : 0,
    mate_before: null, mate_after: new Chess(m.after).isCheckmate() ? 0 : null,
    best_move_uci: null, best_move_san: null, best_pv: [],
    centipawn_loss: 0, classification: new Chess(m.before).moves().length === 1 ? 'forced' : 'excellent',
  }));
}

let db: typeof import('../src/db.js')['db'];
let route: (path: string, init?: RequestInit) => Response | Promise<Response>;
let ownerCookie = '';
let otherCookie = '';

async function get(id = 1, cookie = ownerCookie) {
  const response = await route(`/${id}/review`, { headers: { cookie } });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

async function generate(id = 1, cookie = ownerCookie, mode: 'local'|'model'='local') {
  const response = await route(`/${id}/review?mode=${mode}`, { method: 'POST', headers: { cookie } });
  const body = await response.text();
  return { status: response.status, body };
}

function analysisRow(gameId = 1) {
  return db.prepare('SELECT * FROM analyses WHERE game_id = ?').get(gameId) as
    | (Record<string, unknown> & { prose_json: string | null }) | undefined;
}

function seed(pgn: string = fool, owner = 1, id = 1) {
  db.prepare(`INSERT INTO games (id,user_id,source,pgn,user_color,result)
    VALUES (?, ?, 'imported', ?, 'white', ?)`)
    .run(id, owner, pgn, pgn === fool ? 'loss' : 'win');
  const source = loadAnalysisGameSource(db, id);
  const hash = source && analysisSourceHash(source);
  if (!source || !hash) throw new Error('Synthetic source identity could not be established');
  const moves = evidence(pgn);
  const summary = recalculateAnalysisFromMoves(moves, {
    userColor: source.user_color, result: source.result, opponentRating: source.opponent_rating_before,
  }, null);
  db.prepare(`INSERT INTO analyses
    (game_id, depth, moves_json, key_moments_json, scoring_version, accuracy_white, accuracy_black,
     source_hash, source_revision, analysis_generation)
    VALUES (?, 8, ?, '[]', ?, ?, ?, ?, ?, 1)`)
    .run(id, JSON.stringify(moves), SCORING_VERSION, summary.accuracyWhite, summary.accuracyBlack, hash, source.source_revision);
}

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  route = (await import('../src/routes/review.js')).default.request.bind((await import('../src/routes/review.js')).default);
  for (const [id, name] of [[1, 'owner'], [2, 'other']] as const) {
    db.prepare('INSERT INTO users (id,username,password_hash,role) VALUES (?, ?, ?, ?)').run(id, name, 'x', 'user');
    db.prepare('INSERT INTO profiles (user_id,display_name,language,audience) VALUES (?, ?, ?, ?)')
      .run(id, name, 'en', 'beginner');
  }
  ownerCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(1))}`;
  otherCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(2))}`;
});

beforeEach(() => {
  model.enabled = false;
  model.entered = null;
  model.aborted = false;
  db.exec('DELETE FROM analyses; DELETE FROM games;');
  db.prepare(`UPDATE profiles SET language = 'en', audience = 'beginner'`).run();
  seed();
});

afterAll(() => {
  try { db?.close(); } catch { /* no connection */ }
  rmSync(dir, { force: true, recursive: true });
});

describe('authenticated Review source consistency (actual Hono + SQLite)', () => {
  it('defaults to local report even with a configured model and records requested mode', async () => {
    model.enabled=true;
    let entered=false;
    model.entered=()=>{entered=true;};
    const result=await generate();
    expect(result.body).toContain('event: done');
    expect(entered).toBe(false);
    expect((await get()).body.review).toMatchObject({generation_mode:'local'});
    model.enabled=false;
    expect((await generate(1,ownerCookie,'model')).status).toBe(409);
  });

  it('caches only authenticated current prose, and retains it after harmless metadata edits', async () => {
    const result = await generate();
    expect(result.status).toBe(200);
    expect(result.body).toContain('event: done');
    const initial = await get();
    expect(initial.status).toBe(200);
    expect(initial.body.review).toBeTruthy();
    expect(analysisRow()?.prose_json).toContain('source_integrity');
    db.prepare(`UPDATE games SET notes = 'harmless', bookmarked = 1 WHERE id = 1`).run();
    expect((await get()).body.review).toEqual(initial.body.review);
  });

  it('rejects cached and in-flight prose across exact-payload ABA from another connection', async () => {
    expect((await generate()).body).toContain('event: done');
    const original = analysisRow()!;
    const writer = new Database(join(dir, 'fixture.db'));
    const aba = () => {
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run('[]');
      writer.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(original.moves_json);
    };
    try {
      aba();
      expect((await get()).body).toMatchObject({review:null, stale:true, reason:'unverifiable_or_changed_source'});
      expect(analysisRow()?.prose_json).toBe(original.prose_json);
      expect((await generate()).body).toContain('event: done');
      const refreshed = analysisRow()?.prose_json;
      model.enabled = true;
      const entered = new Promise<void>(resolve => { model.entered = resolve; });
      const pending = generate(1,ownerCookie,'model');
      await entered;
      aba();
      const outcome = await pending;
      expect(model.aborted).toBe(true);
      expect(outcome.body).toContain('review_source_changed');
      expect(outcome.body).not.toContain('event: done');
      expect(analysisRow()?.prose_json).toBe(refreshed);
    } finally { writer.close(); }
  });

  it('generates a source-attested local neutral report for unknown player color without invoking a model', async () => {
    expect((await generate()).body).toContain('event: done');
    db.prepare('UPDATE games SET user_color=NULL WHERE id=1').run();
    expect((await get()).body).toMatchObject({review:null,stale:true});
    expect((await generate()).status).toBe(409);
    // A newly verified analysis may now be written for the changed source.
    // It must never reuse prose generated under the old personal identity.
    const source=loadAnalysisGameSource(db,1)!;
    db.prepare(`UPDATE analyses SET source_hash=?,source_revision=?,prose_json=NULL,
      prose_version=0,prose_lang=NULL,prose_audience=NULL WHERE game_id=1`)
      .run(analysisSourceHash(source),source.source_revision);
    model.enabled=true;
    let entered=false;
    model.entered=()=>{entered=true;};
    const result=await generate();
    expect(result.status).toBe(200);
    expect(result.body).toContain('event: done');
    expect(entered).toBe(false);
    const cached=(await get()).body.review as Record<string,unknown>;
    expect(cached).toMatchObject({generation_mode:'local',perspective:'neutral'});
    expect(cached.summary).toContain('Player side is not identified');
    expect(cached.summary).toContain('White:');
    expect(cached.summary).toContain('Black:');
    expect(cached.summary).not.toMatch(/\b(your|you|opponent)\b/i);
    const before=analysisRow()!.prose_json;
    expect(await generate(1,ownerCookie,'model')).toMatchObject({
      status:409,body:expect.stringContaining('player_color_unknown'),
    });
    expect(analysisRow()!.prose_json).toBe(before);
    expect(entered).toBe(false);
    expect((await get(1,otherCookie)).status).toBe(404);
  });

  it('does not generate a report with incomplete score coverage', async () => {
    const moves=evidence(fool);
    moves[0]!.eval_before_cp=null;
    db.prepare('UPDATE analyses SET moves_json=? WHERE game_id=1').run(JSON.stringify(moves));
    expect((await get()).body).toMatchObject({review:null,reason:'incomplete_score_coverage'});
    expect(await generate()).toMatchObject({status:409,body:expect.stringContaining('incomplete_score_coverage')});
    expect(analysisRow()?.prose_json).toBeNull();
  });

  it('never admits Fool analysis for Scholar PGN, including changes made before generation', async () => {
    db.prepare('UPDATE games SET pgn = ?, result = ? WHERE id = 1').run(scholar, 'win');
    const result = await generate();
    expect(result.status).toBe(409);
    expect(result.body).toContain('analysis_source_stale');
    expect(analysisRow()?.prose_json).toBeNull();
  });

  it('rejects replay-correct corrupt evidence and malformed summaries before report generation', async () => {
    const row = analysisRow()!;
    const moves = JSON.parse(row.moves_json as string);
    moves[0].classification = 'brilliant';
    db.prepare('UPDATE analyses SET moves_json = ? WHERE game_id = 1').run(JSON.stringify(moves));
    expect((await get()).body).toMatchObject({ review: null, stale: true, reason: 'analysis_malformed' });
    expect((await generate()).status).toBe(409);
    db.prepare('UPDATE analyses SET moves_json = ?, key_moments_json = ? WHERE game_id = 1').run(row.moves_json, '{');
    expect((await generate()).status).toBe(409);
    expect(analysisRow()?.prose_json).toBeNull();
  });

  it('never resurrects cached prose across A-B-A; fresh reanalysis restores a valid report', async () => {
    expect((await generate()).body).toContain('event: done');
    const fresh = (await get()).body.review;
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(scholar);
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run(fool);
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    expect((await generate()).status).toBe(409);
    const restoredSource = loadAnalysisGameSource(db, 1)!;
    db.prepare(`UPDATE analyses SET source_revision = ?, source_hash = ?,
      analysis_generation = analysis_generation + 1,
      prose_json = NULL, prose_version = 0, prose_lang = NULL, prose_audience = NULL
      WHERE game_id = 1`).run(restoredSource.source_revision, analysisSourceHash(restoredSource));
    expect((await generate()).body).toContain('event: done');
    const regenerated = (await get()).body.review;
    expect(regenerated).toBeTruthy();
    expect(regenerated).not.toEqual(fresh);
    db.prepare(`UPDATE games SET user_color = 'black' WHERE id = 1`).run();
    expect((await get()).body).toMatchObject({ review: null, stale: true });
  });

  it('binds report provenance bytes and distinguishes SQL NULL from JSON null', async () => {
    expect((await generate()).body).toContain('event: done');
    const original = (await get()).body.review;
    expect(original).toBeTruthy();
    const update = db.prepare('UPDATE analyses SET engine_provenance_json = ? WHERE game_id = 1');
    const descriptor = { version: 1, configured_backend: 'local', actual_backend: 'unknown', local: null,
      score_perspective: 'white', requested_depth: 8, requested_multipv: 3,
      positions: Array.from({ length: 5 }, (_, i) => i === 4
        ? { kind: 'terminal', depth: 0, candidate_count: 0 }
        : { kind: 'search', depth: 8, candidate_count: 1 }) };
    update.run(JSON.stringify(descriptor));
    expect((await get()).body).toMatchObject({ review: null, stale: true, reason: 'unverifiable_or_changed_source' });
    expect((await generate()).body).toContain('event: done');
    expect((await get()).body.review).toBeTruthy();
    update.run('null');
    expect((await get()).body).toMatchObject({ review: null, stale: true, reason: 'analysis_malformed' });
    expect((await generate()).status).toBe(409);
  });

  it('rejects changed engine evidence, equal-ply PGNs, scoring and settings', async () => {
    expect((await generate()).body).toContain('event: done');
    db.prepare('UPDATE analyses SET accuracy_white = 90 WHERE game_id = 1').run();
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    db.prepare('UPDATE profiles SET language = ? WHERE user_id = 1').run('de');
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    db.prepare('UPDATE profiles SET language = ?, audience = ? WHERE user_id = 1').run('en', 'advanced');
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    db.prepare('UPDATE profiles SET audience = ? WHERE user_id = 1').run('beginner');
    db.prepare('UPDATE analyses SET scoring_version = ? WHERE game_id = 1').run(SCORING_VERSION - 1);
    expect((await get()).body).toMatchObject({ review: null, stale: true });

    db.prepare('UPDATE analyses SET scoring_version = ?, prose_json = NULL WHERE game_id = 1').run(SCORING_VERSION);
    db.prepare('UPDATE games SET pgn = ? WHERE id = 1').run('1. e4 e5 2. Nf3 Nc6 *');
    db.prepare('UPDATE analyses SET moves_json = ? WHERE game_id = 1').run(JSON.stringify(evidence('1. d4 d5 2. c4 e6 *')));
    expect((await generate()).status).toBe(409);
  });

  it('treats unmarked legacy prose and malformed JSON as unsafe', async () => {
    db.prepare('UPDATE analyses SET prose_json = ? WHERE game_id = 1').run('{"summary":"old unsupported prose"}');
    expect((await get()).body).toMatchObject({ review: null, stale: true });
    db.prepare('UPDATE analyses SET prose_json = ? WHERE game_id = 1').run('{not-json');
    expect((await get()).body.review).toBeNull();
  });

  it('requires ownership for both GET and POST, even with a cached report', async () => {
    expect((await generate()).body).toContain('event: done');
    expect((await get(1, otherCookie)).status).toBe(404);
    expect((await generate(1, otherCookie)).status).toBe(404);
    expect((await get(1, '')).status).toBe(401);
    expect((await generate(1, '')).status).toBe(401);
  });

  it('aborts obsolete model work after PGN changes during an SSE report, with no persisted prose', async () => {
    model.enabled = true;
    const entered = new Promise<void>((resolve) => { model.entered = resolve; });
    const request = generate(1,ownerCookie,'model');
    await entered;
    // The model hangs indefinitely until the server aborts it. This proves
    // the watchdog, not merely the final compare-and-swap, ends obsolete work.
    db.prepare('UPDATE games SET pgn = ?, result = ? WHERE id = 1').run(scholar, 'win');
    const outcome = await Promise.race([
      request,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('watchdog_timeout')), 3_000)),
    ]);
    expect(model.aborted).toBe(true);
    expect(outcome.body).toContain('review_source_changed');
    expect(outcome.body).not.toContain('event: done');
    expect(analysisRow()?.prose_json).toBeNull();
  });
});
