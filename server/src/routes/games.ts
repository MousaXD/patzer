import { Hono } from 'hono';
import { parseGameId, parseGameListQuery } from './platformQueries.js';
import { decodeGameListCursor, encodeGameListCursor } from './gameListCursor.js';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { sessionBelongsTo } from '../auth/sessions.js';
import { browserWorkGuard } from '../auth/browserWorkGuard.js';
import { captureImportLink,enqueueRecentImport,claimRecentImport,cancelRecentImport,providerImportPermit,sameImportLink,type ImportLink,type ProviderWaiterAuthority } from '../chess/providerImportJobs.js';
import type { Context } from 'hono';
import { readGrantUser } from '../mcp/grants.js';
import { mcpImportPermit } from '../mcp/importPolicy.js';
import { getPlayer } from '../chess/chesscom.js';
import { importChessComGames } from '../chess/chesscomImport.js';
import { importRecentLichessGames } from '../chess/lichessImport.js';
import { importPgnArchive, MAX_PGN_ARCHIVE_BYTES, PgnImportError } from '../chess/pgnImport.js';
import { getHistoryStatus, startHistoryImport, kickHistoryImports, alternateBackgroundReady } from '../chess/historyImportJobs.js';
import { SCORING_VERSION } from '../chess/classifier.js';
import { admitStoredAnalysis, loadAnalysisSnapshot } from '../chess/analysisSource.js';
import { USER_ANALYSIS_COLUMNS, CURRENT_USER_EVIDENCE_SQL, type UserAnalysisRow } from '../chess/currentUserAnalysis.js';
import { personalAnalysisSummary } from '../chess/personalAnalysisSummary.js';
import { Chess } from 'chess.js';
import { clearLiveBotGame, loadLiveBotGame, resumableSummary } from '../chess/liveBotGames.js';

const router = new Hono();
router.use('*', requireAuth);

// SQLite's built-in LOWER() only folds ASCII. A chess username or PGN player
// may be written as JOSÉ, БОРИС, or in decomposed Unicode. Keep the Library's
// substring search literal (not LIKE wildcards), while matching canonical
// Unicode equivalents and upper/lower case on the authenticated user's rows.
const searchFold = (value: string) => value.normalize('NFC').toLowerCase();
db.function('patzer_unicode_search_fold', {deterministic:true},
  (value: unknown) => searchFold(String(value ?? '')));

router.get('/', (c) => db.transaction(() => {
  const user = c.get('user');
  const query = parseGameListQuery(new URL(c.req.url).searchParams);
  if (!query) return c.json({ error: 'invalid_input' }, 400);
  const anchor = query.cursor ? decodeGameListCursor(user.id,query) : null;
  if (query.cursor && !anchor) return c.json({error:'invalid_cursor'},400);

  // Both queries enforce user ownership. The analysis filter is a cheap
  // stamped-candidate filter; only exact admitted page rows expose scores.
  const filters: string[] = ['g.user_id = ?'];
  const params: (string | number)[] = [user.id];
  // Candidate-only filter/count avoids scanning and replaying an entire
  // library on every page. Numeric projection below independently admits
  // each bounded visible row in this same SQLite read snapshot.
  const usableAnalysisSql = `a.game_id IS NOT NULL AND a.scoring_version >= ?
    AND a.source_hash IS NOT NULL AND a.source_revision = g.source_revision
    AND a.analysis_generation > 0`;
  if (query.bookmarked) filters.push('g.bookmarked = 1');
  if (query.source !== null) { filters.push('g.source = ?'); params.push(query.source); }
  if (query.timeClass !== null) { filters.push('g.time_class = ?'); params.push(query.timeClass); }
  if (query.result !== null) { filters.push('g.result = ?'); params.push(query.result); }
  if (query.opening !== null) {
    // Exact opening selection; a text query could accidentally find a player
    // or note with the same name. Always restrict to this user's saved games.
    filters.push('g.opening_name = ?'); params.push(query.opening);
  }
  if (query.opponent !== null) {
    // A username is only evidence of an opponent in a provider-scoped game
    // where the linked account's color is known. The paired source predicate
    // is required by the parser to avoid Chess.com/Lichess name collisions.
    filters.push("g.user_color IN ('white','black')");
    filters.push(`LOWER(TRIM(CASE WHEN g.user_color = 'white' THEN g.black ELSE g.white END)) = ?`);
    params.push(query.opponent.trim().toLowerCase());
  }
  // end_time is a UTC ISO-like string. Comparing against a calendar-day
  // boundary preserves its index and includes the entire selected final day.
  if (query.fromDate !== null) { filters.push('g.end_time >= ?'); params.push(query.fromDate); }
  if (query.toDate !== null) { filters.push("g.end_time < date(?, '+1 day')"); params.push(query.toDate); }
  if (query.analyzed !== null) {
    // Keep the positive predicates visible to SQLite's join planner. Wrapping
    // both cases in COALESCE forces a full games-side LEFT JOIN for the count.
    filters.push(query.analyzed ? `(${usableAnalysisSql})` : `COALESCE((${usableAnalysisSql}), 0) = 0`);
    params.push(SCORING_VERSION);
  }
  if (query.q) {
    // Literal substring search: percent and underscore are not wildcards.
    // The registered deterministic SQLite function does Unicode-aware case
    // normalization without materializing the user's entire library in JS.
    filters.push(`(
      instr(patzer_unicode_search_fold(COALESCE(g.white, '')), ?) > 0 OR
      instr(patzer_unicode_search_fold(COALESCE(g.black, '')), ?) > 0 OR
      instr(patzer_unicode_search_fold(COALESCE(g.opening_name, '')), ?) > 0 OR
      instr(patzer_unicode_search_fold(COALESCE(g.notes, '')), ?) > 0
    )`);
    const needle = searchFold(query.q);
    params.push(needle, needle, needle, needle);
  }
  const joined = 'FROM games g LEFT JOIN analyses a ON a.game_id = g.id';
  // Freeze the upper auto-increment ID at the first request. Later imports do
  // not alter the remaining pages of an in-progress browsing session.
  const snapshotWhere = `WHERE ${[...filters, ...(anchor ? ['g.id <= ?'] : [])].join(' AND ')}`;
  const snapshotParams = [...params, ...(anchor ? [anchor.maxId] : [])];
  // The common unfiltered-by-analysis count needs only the user_id index;
  // avoid an unnecessary analyses lookup for every saved game.
  const countFrom = query.analyzed === null ? 'FROM games g' : joined;
  const total = db.prepare(`SELECT COUNT(*) AS n, MAX(g.id) AS max_id ${countFrom} ${snapshotWhere}`)
    .get(...snapshotParams) as {n:number;max_id:number|null};
  const maxId = anchor?.maxId ?? total.max_id ?? 0;
  const pageFilters = [...filters];
  const pageParams: (string|number)[] = [...params];
  if (anchor) {
    pageFilters.push('g.id <= ?');
    pageParams.push(anchor.maxId);
    const idComparator = query.sort === 'newest' ? '<' : '>';
    if (anchor.endTime === null) {
      pageFilters.push(`(g.end_time IS NULL AND g.id ${idComparator} ?)`);
      pageParams.push(anchor.id);
    } else {
      const timeComparator = query.sort === 'newest' ? '<' : '>';
      pageFilters.push(`(g.end_time IS NULL OR g.end_time ${timeComparator} ?
        OR (g.end_time = ? AND g.id ${idComparator} ?))`);
      pageParams.push(anchor.endTime,anchor.endTime,anchor.id);
    }
  }
  const where = `WHERE ${pageFilters.join(' AND ')}`;
  // Never interpolate raw query parameters into ORDER BY.
  const order = query.sort === 'oldest'
    ? 'g.end_time ASC NULLS LAST, g.id ASC'
    : 'g.end_time DESC NULLS LAST, g.id DESC';
  const rows = db.prepare(`
    SELECT g.id, g.source, g.external_id, g.white, g.black, g.result, g.time_control, g.time_class,
           g.eco, g.opening_name, g.end_time, g.user_color, g.rated,
           g.user_rating_after, g.opponent_rating_after,
           g.bookmarked, g.notes, g.start_fen IS NOT NULL AS from_position,
           CASE WHEN (${usableAnalysisSql}) THEN 1 ELSE 0 END as analyzed,
           CASE WHEN (${usableAnalysisSql}) THEN a.accuracy_white ELSE NULL END as accuracy_white,
           CASE WHEN (${usableAnalysisSql}) THEN a.accuracy_black ELSE NULL END as accuracy_black,
           CASE WHEN (${usableAnalysisSql}) THEN a.performance_white ELSE NULL END as performance_white,
           CASE WHEN (${usableAnalysisSql}) THEN a.performance_black ELSE NULL END as performance_black
    ${joined} ${where}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `).all(SCORING_VERSION, SCORING_VERSION, SCORING_VERSION, SCORING_VERSION, SCORING_VERSION,
    ...pageParams, query.limit + 1, anchor ? 0 : query.offset) as {id:number;end_time:string|null;analyzed:number;accuracy_white:number|null;accuracy_black:number|null;performance_white:number|null;performance_black:number|null}[];
  const evidenceRow = db.prepare(`SELECT ${USER_ANALYSIS_COLUMNS}
    FROM games g JOIN analyses a ON a.game_id=g.id
    WHERE g.id=? AND g.user_id=? AND (${CURRENT_USER_EVIDENCE_SQL})`);
  const visible = rows.slice(0, query.limit).map(row=>{
    const candidate=row.analyzed;
    const evidence=candidate ? evidenceRow.get(row.id,user.id) as UserAnalysisRow|undefined : undefined;
    // This compact projection comes from the exact admitted joined row.
    // Its signed digest covers both players' metrics and all raw evidence.
    // An unsigned, changed or invalid signature falls back to full admission.
    const summary=evidence ? personalAnalysisSummary(evidence,db) : null;
    const complete=summary?.completeScores===true;
    return {...row,analysis_candidate:candidate,analyzed:complete?1:0,
      analysis_status:summary ? (complete?'valid':'partial') : candidate?'invalid_or_stale':'unavailable',
      accuracy_white:summary?.library.accuracy_white??null, accuracy_black:summary?.library.accuracy_black??null,
      performance_white:summary?.library.performance_white??null, performance_black:summary?.library.performance_black??null};
  });
  const hasMore = rows.length > query.limit;
  const last = visible.at(-1);
  return c.json({
    games: visible, total: total.n, analysis_filter_basis: 'stamped_candidates',
    limit: query.limit, offset: query.offset,
    has_more: hasMore,
    next_cursor: hasMore && last ? encodeGameListCursor(user.id,query,
      {endTime:last.end_time,id:last.id,maxId}) : null,
  });
})());

// Compact, account-scoped opening discovery for the Game Library. Query only
// stored classifications, never infer an opening or a result from a PGN here.
// This is intentionally independent of the user's current filters: counts
// describe the full saved library, including older unseen pages.
router.get('/openings', (c) => {
  const user = c.get('user');
  const coverage = db.prepare(`
    SELECT COUNT(*) AS total,
      COUNT(CASE WHEN opening_name IS NOT NULL AND TRIM(opening_name) <> ''
        AND LENGTH(opening_name) <= 200 THEN 1 END) AS classified
    FROM games WHERE user_id = ?
  `).get(user.id) as {total: number; classified: number};
  const openings = db.prepare(`
    SELECT opening_name AS name, COUNT(*) AS games
    FROM games
    WHERE user_id = ? AND opening_name IS NOT NULL AND TRIM(opening_name) <> ''
      AND LENGTH(opening_name) <= 200
    GROUP BY opening_name
    ORDER BY games DESC, opening_name COLLATE NOCASE ASC
    LIMIT 5
  `).all(user.id) as {name: string; games: number}[];
  return c.json({
    total: coverage.total, classified: coverage.classified,
    unclassified: coverage.total - coverage.classified, openings,
  });
});

// Only imported online games have a reliable public-provider opponent name.
// Keep Chess.com and Lichess identities separate even when usernames match.
// Local PGNs and PvP games are deliberately excluded: their free-text name
// does not prove a provider identity. No inferred results or fake profiles.
router.get('/opponents', (c) => {
  const user = c.get('user');
  const coverage = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN user_color IN ('white','black') AND
        LENGTH(TRIM(COALESCE(CASE WHEN user_color = 'white' THEN black ELSE white END, '')))
        BETWEEN 2 AND 40 THEN 1 ELSE 0 END) AS identified
    FROM games
    WHERE user_id = ? AND source IN ('chesscom','lichess')
  `).get(user.id) as {total:number; identified:number|null};
  const opponents = db.prepare(`
    SELECT source, MIN(TRIM(opponent)) AS name, COUNT(*) AS games
    FROM (
      SELECT source,
        CASE WHEN user_color = 'white' THEN black ELSE white END AS opponent
      FROM games
      WHERE user_id = ? AND source IN ('chesscom','lichess')
        AND user_color IN ('white','black')
    )
    WHERE LENGTH(TRIM(COALESCE(opponent,''))) BETWEEN 2 AND 40
    GROUP BY source, LOWER(TRIM(opponent))
    ORDER BY games DESC, source ASC, name COLLATE NOCASE ASC
    LIMIT 5
  `).all(user.id) as {source:'chesscom'|'lichess'; name:string; games:number}[];
  const identified = coverage.identified ?? 0;
  return c.json({total:coverage.total, identified,
    unidentified:coverage.total - identified, opponents});
});

// Games you can walk back into: the bot game you left mid-move, and any PvP
// game with a friend that hasn't finished. Registered BEFORE `/:id` — Hono
// matches in order, and `/:id` would otherwise swallow `/live`.
//
// This is the entry point that didn't exist before v7.14.0: leaving a game and
// coming back had no route through the UI at all. You had to still have the
// original URL.
interface UnfinishedPvpRow {
  id: number; white: string; black: string; user_color: 'white' | 'black';
  time_control: string; pgn: string; last_move_at: string | null; created_at: string;
}

router.get('/live', (c) => {
  const user = c.get('user');

  // Validate before counting a result toward the 20 playable games. Applying
  // LIMIT 20 *before* checking PGNs can hide an older resumable game whenever
  // recent records contain malformed or already-finished positions. Scan in
  // bounded batches so a corrupt history cannot cause unbounded PGN parsing.
  const page = db.prepare(`
    SELECT id, white, black, user_color, time_control, pgn, last_move_at, created_at
    FROM games
    WHERE user_id = ? AND source = 'pvp' AND end_time IS NULL
      AND COALESCE(last_move_at, created_at) > datetime('now','-14 days')
    ORDER BY COALESCE(last_move_at, created_at) DESC, id DESC
    LIMIT ? OFFSET ?
  `);
  const MAX_RESULTS = 20;
  const MAX_SCANNED = 100;
  const pvp: { game_id: number; opponent: string; user_color: 'white' | 'black';
    time_control: string; ply: number; updated_at: string; finalization_pending?: boolean }[] = [];
  let scanned = 0;
  while (pvp.length < MAX_RESULTS && scanned < MAX_SCANNED) {
    const batchSize = Math.min(MAX_RESULTS, MAX_SCANNED - scanned);
    const batch = page.all(user.id, batchSize, scanned) as UnfinishedPvpRow[];
    if (!batch.length) break;
    scanned += batch.length;
    for (const row of batch) {
      let ply = 0;
      let finalizationPending = false;
      try {
        const probe = new Chess();
        if (row.pgn && row.pgn.trim()) probe.loadPgn(row.pgn, { strict: false });
        // A terminal position without a receipt is recoverable by reconnecting.
        finalizationPending = probe.isGameOver();
        ply = probe.history().length;
      } catch {
        continue;
      }
      pvp.push({
        game_id: row.id,
        opponent: row.user_color === 'white' ? row.black : row.white,
        user_color: row.user_color,
        time_control: row.time_control,
        ply,
        updated_at: row.last_move_at ?? row.created_at,
        ...(finalizationPending ? {finalization_pending:true} : {}),
      });
      if (pvp.length >= MAX_RESULTS) break;
    }
    if (batch.length < batchSize) break;
  }

  return c.json({ bot: resumableSummary(loadLiveBotGame(user.id)), pvp });
});

/** "Start a new one instead" — throw away the stored bot game. */
router.delete('/live/bot', (c) => {
  const user = c.get('user');
  if (!clearLiveBotGame(user.id)) return c.json({ error: 'discard_failed' }, 503);
  return c.json({ ok: true });
});

const notesSchema = z.object({
  notes: z.string().max(4000),
  expected_revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  owner_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  account_created_at: z.string().min(1).max(128).optional(),
});
router.patch('/:id/notes', async (c) => {
  const user = c.get('user');
  const id = parseGameId(c.req.param('id'));
  if (id === null) return c.json({ error: 'invalid_input' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const parsed = notesSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  return db.transaction(() => {
    const original = c.get('authenticatedCookie');
    if (!original || !sessionBelongsTo(original, user.id)) return c.json({ error: 'unauthorized' }, 401);
    if ((parsed.data.owner_id !== undefined && parsed.data.owner_id !== user.id) ||
        (parsed.data.account_created_at !== undefined && parsed.data.account_created_at !== user.created_at)) return c.json({ error: 'not_found' }, 404);
    const current = db.prepare('SELECT notes,notes_revision FROM games WHERE id=? AND user_id=?').get(id,user.id) as
      { notes: string | null; notes_revision: number } | undefined;
    if (!current) return c.json({ error: 'not_found' }, 404);
    const revision = parsed.data.expected_revision;
    const conflict = () => c.json({ error: 'notes_conflict', notes: current.notes ?? '', notes_revision: current.notes_revision }, 409);
    // Legacy clients may still read notes but must reload/update before writing.
    if (revision === undefined || !Number.isSafeInteger(current.notes_revision) || current.notes_revision < 0) return conflict();
    // A lost acknowledgement can be retried without a second write. Even a
    // stale revision can only converge to the already-stored desired text.
    if (revision <= current.notes_revision && parsed.data.notes === (current.notes ?? '')) {
      return c.json({ ok: true, notes_revision: current.notes_revision });
    }
    if (revision !== current.notes_revision || revision >= Number.MAX_SAFE_INTEGER) return conflict();
    const changed = db.prepare('UPDATE games SET notes=? WHERE id=? AND user_id=? AND notes_revision=?')
      .run(parsed.data.notes,id,user.id,revision);
    if (changed.changes !== 1) return conflict();
    return c.json({ ok: true, notes_revision: revision + 1 });
  }).immediate();
});

const bookmarkSchema = z.object({ bookmarked: z.boolean() });
router.patch('/:id/bookmark', async (c) => {
  const user = c.get('user');
  const id = parseGameId(c.req.param('id'));
  if (id === null) return c.json({ error: 'invalid_input' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const parsed = bookmarkSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const r = db.prepare('UPDATE games SET bookmarked = ? WHERE id = ? AND user_id = ?').run(parsed.data.bookmarked ? 1 : 0, id, user.id);
  if (r.changes === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ ok: true, bookmarked: parsed.data.bookmarked });
});

router.get('/:id', (c) => {
  const user = c.get('user');
  const id = parseGameId(c.req.param('id'));
  if (id === null) return c.json({ error: 'invalid_input' }, 400);
  const snapshot = loadAnalysisSnapshot(db, id, user.id);
  if (!snapshot) return c.json({ error: 'not_found' }, 404);
  const { game, analysis } = snapshot;
  const admitted = admitStoredAnalysis(game, analysis);
  const stale = admitted.status !== 'valid' && admitted.status !== 'missing';
  return c.json({
    game,
    analysis: admitted.status === 'valid' && analysis ? {
      ...analysis,
      // The one known historical actor bug is corrected in the projection
      // only; do not mutate stored evidence or its report-cache digest.
      key_moments_json: admitted.legacyActorCorrected ? JSON.stringify(admitted.analysis.key_moments) : analysis.key_moments_json,
      legacy_key_moment_actor_corrected: admitted.legacyActorCorrected,
      score_perspective: 'white', engine_provenance: admitted.analysis.engine_provenance ?? null,
    } : null,
    analysis_stale: stale,
    analysis_unverified: admitted.status === 'unverified',
    analysis_status: admitted.status,
    analysis_reason: 'reason' in admitted ? admitted.reason : null,
  });
});

router.delete('/:id', (c) => {
  const user = c.get('user');
  const id = parseGameId(c.req.param('id'));
  if (id === null) return c.json({ error: 'invalid_input' }, 400);
  const r = db.prepare(`DELETE FROM games WHERE id=? AND user_id=?
    AND NOT (source='pvp' AND (result IS NULL OR result='unknown'))`).run(id,user.id);
  if (r.changes === 0) {
    const live = db.prepare(`SELECT 1 FROM games WHERE id=? AND user_id=? AND source='pvp'
      AND (result IS NULL OR result='unknown')`).get(id,user.id);
    return live ? c.json({error:'live_pvp_game'},409) : c.json({error:'not_found'},404);
  }
  return c.json({ ok: true });
});

const importSchema = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/).optional(),
  limit: z.number().int().min(1).max(200).default(20),
});

// Limit one manual Chess.com import per user, including the initial profile lookup.
// Automatic background sync keeps its existing independent schedule.
const chesscomImportsRunning = new Set<number>();

async function requestImportPermit(c:Context,link:ImportLink,username:string){
  if(link.username!==username.trim().toLowerCase()||!sameImportLink(db,link))throw Error('linked_account_changed');
  const scoped=mcpImportPermit(c,link.owner,link.provider,username);
  const guard=scoped?undefined:browserWorkGuard(c,link.owner);
  const authority=()=>{scoped?.assert();guard?.assert();};
  let ticket:string|undefined;
  try{
    authority();
    guard?.start();
    let binding:ProviderWaiterAuthority;
    if(c.get('grantScope')==='local_public_imports'){
      const grant=readGrantUser(c);
      if(!grant||grant.scope!=='local_public_imports'||grant.user.id!==link.owner||grant.provider!==link.provider||!grant.import_grant_id)
        throw Error('mcp_import_revoked');
      binding={kind:'grant',grant_id:grant.import_grant_id};
    }else{
      const cookie=c.get('authenticatedCookie');
      if(!cookie||!sessionBelongsTo(cookie,link.owner))throw Error('analysis_session_revoked');
      binding={kind:'session',session_token:cookie.split('.')[0]!};
    }
    const waiter=enqueueRecentImport(db,link,undefined,binding);
    if(!waiter)throw Error(scoped?'mcp_import_busy':'import_in_progress');
    ticket=waiter.token;
    const end=performance.now()+1500;
    while(performance.now()<end&&Date.now()<waiter.deadline){
      authority();
      let yielded=false;
      const claim=claimRecentImport(db,link,ticket,authority,undefined,(candidate,now)=>{
        yielded=alternateBackgroundReady(candidate,now);return yielded;
      },binding);
      if(claim){
        ticket=undefined;
        const permit=providerImportPermit(db,claim,authority,scoped?.signal??guard?.signal,!!scoped);
        return {...permit,close(){try{permit.close();}finally{guard?.close();scoped?.close();void kickHistoryImports();}}};
      }
      if(yielded)void kickHistoryImports();
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error(scoped?'mcp_import_busy':'import_in_progress');
  }catch(e){guard?.close();scoped?.close();throw e;}
  finally{if(ticket)try{cancelRecentImport(db,ticket);}catch{console.warn('[provider-import] waiter_cleanup_deferred');}}
}

router.post('/import/chesscom', async (c) => {
  const user = c.get('user');
  const link=captureImportLink(db,user.id,'chesscom');
  const body = c.get('validatedMcpImport') ?? await c.req.json().catch(() => ({}));
  const parsed = importSchema.safeParse(body);
  if(link&&!sameImportLink(db,link))return c.json({error:'linked_account_changed'},409);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const linkedUsername = user.profile.chesscom_username?.trim();
  if (!linkedUsername||!link) return c.json({ error: 'no_chesscom_username' }, 400);
  const username = parsed.data.username ?? linkedUsername;
  if (username.toLowerCase() !== linkedUsername.toLowerCase()) return c.json({ error: 'linked_account_mismatch' }, 403);

  if (chesscomImportsRunning.has(user.id) ||
      getHistoryStatus(user.id, 'chesscom', linkedUsername).state === 'running') {
    return c.json({ error: 'import_in_progress' }, 429);
  }
  chesscomImportsRunning.add(user.id);
  let permit: Awaited<ReturnType<typeof requestImportPermit>>|undefined;
  try {
    permit=await requestImportPermit(c,link,username);
    const player = await getPlayer(username,permit);
    permit?.assert();
    if (!player) return c.json({ error: 'player_not_found' }, 404);
    const counts=await importChessComGames(user.id, username, parsed.data.limit,permit);
    permit?.assert();
    return c.json(counts);
  } catch (error) {
    try {permit?.assert();} catch(issue) {error=issue;}
    const message = error instanceof Error ? error.message : String(error);
    if(message==='import_in_progress'||message==='import_lease_lost') return c.json({error:'import_in_progress'},429);
    if(message==='analysis_session_revoked') return c.json({error:message},403);
    if(message==='mcp_import_busy') return c.json({error:message},429);
    if(message==='mcp_import_revoked') return c.json({error:message},403);
    if(message==='mcp_import_timeout') return c.json({error:message},504);
    if(message.startsWith('mcp_import_')) return c.json({error:'mcp_import_unavailable'},502);
    if (message === 'linked_account_changed') return c.json({ error: 'linked_account_changed' }, 409);
    if (message === 'chesscom_429') return c.json({ error: 'chesscom_rate_limited' }, 429);
    if (message === 'invalid_username') return c.json({ error: 'invalid_input' }, 400);
    if (message === 'not_found' || message.startsWith('chesscom_') ||
        /fetch failed|network|timed out|timeout|abort|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(message) ||
        (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))) {
      return c.json({ error: 'chesscom_unavailable' }, 502);
    }
    throw error;
  } finally {
    permit?.close();
    chesscomImportsRunning.delete(user.id);
  }
});

const lichessImportSchema = z.object({
  username: z.string().trim().regex(/^[A-Za-z0-9_-]{2,30}$/).optional(),
  limit: z.number().int().min(1).max(200).default(20),
  // Only games that ended after this moment (ms since epoch).
  since: z.number().int().positive().optional(),
});

// Requests to Lichess go out one at a time for the whole server, so one
// account may only have one import waiting — a user clicking "Import" over and
// over must not hold up everyone else's.
const lichessImportsRunning = new Set<number>();

router.post('/import/lichess', async (c) => {
  const user = c.get('user');
  const link=captureImportLink(db,user.id,'lichess');
  const body = c.get('validatedMcpImport') ?? await c.req.json().catch(() => ({}));
  const parsed = lichessImportSchema.safeParse(body);
  if(link&&!sameImportLink(db,link))return c.json({error:'linked_account_changed'},409);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const linkedUsername = user.profile.lichess_username?.trim();
  if (!linkedUsername||!link) return c.json({ error: 'no_lichess_username' }, 400);
  const username = parsed.data.username ?? linkedUsername;
  if (username.toLowerCase() !== linkedUsername.toLowerCase()) return c.json({ error: 'linked_account_mismatch' }, 403);
  if (lichessImportsRunning.has(user.id) ||
      getHistoryStatus(user.id, 'lichess', linkedUsername).state === 'running') {
    return c.json({ error: 'import_in_progress' }, 429);
  }

  lichessImportsRunning.add(user.id);
  let permit: Awaited<ReturnType<typeof requestImportPermit>>|undefined;
  try {
    permit=await requestImportPermit(c,link,username);
    const counts=await importRecentLichessGames(user.id, username, parsed.data.limit, parsed.data.since,permit);
    permit?.assert();
    return c.json(counts);
  } catch (e) {
    try {permit?.assert();} catch(issue) {e=issue;}
    const code = (e as Error).message;
    if(code==='import_in_progress'||code==='import_lease_lost') return c.json({error:'import_in_progress'},429);
    if(code==='analysis_session_revoked') return c.json({error:code},403);
    if(code==='mcp_import_busy') return c.json({error:code},429);
    if(code==='mcp_import_revoked') return c.json({error:code},403);
    if(code==='mcp_import_timeout') return c.json({error:code},504);
    if(code.startsWith('mcp_import_')) return c.json({error:'mcp_import_unavailable'},502);
    if (code === 'linked_account_changed') return c.json({ error: code }, 409);
    if (code === 'not_found') return c.json({ error: 'player_not_found' }, 404);
    if (code === 'rate_limited') return c.json({ error: 'lichess_rate_limited' }, 429);
    if (code === 'invalid_username') return c.json({ error: 'invalid_input' }, 400);
    // Database failures must remain 500s, not be disguised as provider errors.
    // The writer transaction will already have rolled back the entire batch.
    if (code === 'invalid_export' || code.startsWith('lichess_') ||
        /fetch failed|network|timed out|timeout|abort|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/i.test(code) ||
        (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'))) {
      return c.json({ error: 'lichess_unavailable' }, 502);
    }
    throw e;
  } finally {
    permit?.close();
    lichessImportsRunning.delete(user.id);
  }
});

/** Start a full public-history import without making a potentially hour-long
 * HTTP request. The authenticated Library polls status while batches commit. */
router.post('/import/history/:source', async (c) => {
  const source = c.req.param('source');
  if (source !== 'chesscom' && source !== 'lichess') return c.json({ error: 'invalid_input' }, 400);
  const user = c.get('user');
  const username = (source === 'chesscom' ? user.profile.chesscom_username : user.profile.lichess_username)?.trim();
  if (!username) return c.json({ error: `no_${source}_username` }, 400);
  if (source === 'chesscom' && chesscomImportsRunning.has(user.id) ||
      source === 'lichess' && lichessImportsRunning.has(user.id)) {
    return c.json({ error: 'import_in_progress' }, 429);
  }
  try {return c.json(startHistoryImport(user.id,source,username,c.get('authenticatedCookie')??''),202);}
  catch(e){const code=e instanceof Error?e.message:'';if(code==='analysis_session_revoked')return c.json({error:code},403);if(code==='linked_account_changed')return c.json({error:code},409);throw e;}
});

router.get('/import/history/:source', (c) => {
  const source = c.req.param('source');
  if (source !== 'chesscom' && source !== 'lichess') return c.json({ error: 'invalid_input' }, 400);
  const user = c.get('user');
  const username = (source === 'chesscom' ? user.profile.chesscom_username : user.profile.lichess_username)?.trim();
  if (!username) return c.json({ error: `no_${source}_username` }, 400);
  return c.json(getHistoryStatus(user.id, source, username));
});

const pgnImportSchema = z.object({pgn: z.string().min(1)}).strict();
const MAX_PGN_JSON_BYTES = MAX_PGN_ARCHIVE_BYTES * 4 + 16_384;

async function readBoundedPgnJson(request: Request): Promise<unknown> {
  // Limit actual streamed bytes even when Content-Length is omitted or forged.
  // JSON escaping can make a valid 4 MiB PGN larger than its decoded text.
  const reader = request.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PGN_JSON_BYTES) {
        await reader.cancel().catch(() => {});
        throw new PgnImportError('pgn_too_large');
      }
      parts.push(value);
    }
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown; }
    catch { return null; }
  } finally { reader.releaseLock(); }
}

// Explicit, no-provider PGN upload. Validate every game before a single
// transaction so a broken later game cannot silently leave half a file saved.
router.post('/import/pgn', async (c) => {
  const user = c.get('user');
  const declaredBytes = Number(c.req.header('content-length'));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_PGN_JSON_BYTES) {
    return c.json({error: 'pgn_too_large'}, 413);
  }
  let body: unknown;
  try { body = await readBoundedPgnJson(c.req.raw); }
  catch (e) {
    if (e instanceof PgnImportError && e.code === 'pgn_too_large') return c.json({error: e.code}, 413);
    return c.json({error: 'invalid_input'}, 400);
  }
  const parsed = pgnImportSchema.safeParse(body);
  if (!parsed.success) return c.json({error: 'invalid_input'}, 400);
  if (Buffer.byteLength(parsed.data.pgn, 'utf8') > MAX_PGN_ARCHIVE_BYTES) {
    return c.json({error:'pgn_too_large'}, 413);
  }
  try {
    return c.json(importPgnArchive(db, user.id, parsed.data.pgn));
  } catch (e) {
    if (!(e instanceof PgnImportError)) throw e;
    const error = {error:e.code, ...(e.gameIndex ? {game_index:e.gameIndex} : {})};
    return e.code === 'pgn_too_large' || e.code === 'pgn_too_many_games'
      ? c.json(error, 413) : c.json(error, 422);
  }
});

export default router;
