import {sharedBudgetIdleForDrain} from './chess/sharedEngineBudget.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { requestAudit, requestError } from './requestAudit.js';
import { cors } from 'hono/cors';
import { config } from './config.js';
import { db,schemaRevision } from './db.js';
import { operationalReadiness } from './operationalReadiness.js';
import { configuredLocalEngineAvailable } from './chess/stockfish.js';

import setupRoutes from './routes/setup.js';
import authRoutes from './routes/auth.js';
import settingsRoutes from './routes/settings.js';
import adminRoutes from './routes/admin.js';
import mcpRoutes from './routes/mcp.js';
import mcpGrantRoutes from './routes/mcpGrants.js';
import mcpReadRoutes from './routes/mcpReads.js';
import { grantRouteBoundary } from './auth/middleware.js';
import { legacyMcpBoundary } from './mcp/legacyPolicy.js';
import localUpdatesRoutes from './routes/localUpdates.js';
import gamesRoutes from './routes/games.js';
import analyzeRoutes from './routes/analyze.js';
import coachRoutes from './routes/coach.js';
import metaRoutes from './routes/meta.js';
import lobbyRoutes from './routes/lobby.js';
import challengesRoutes from './routes/challenges.js';
import playersRoutes from './routes/players.js';
import statsRoutes from './routes/stats.js';
import reviewRoutes from './routes/review.js';
import ratingsRoutes from './routes/ratings.js';
import insightsRoutes from './routes/insights.js';
import insightsV2Routes from './routes/insightsV2.js';
import trainRoutes from './routes/train.js';
import tacticsRoutes from './routes/tactics.js';
import openingsRoutes from './routes/openings.js';
import planRoutes from './routes/plan.js';
import achievementsRoutes from './routes/achievements.js';
import { startHistoryImportWorker } from './chess/historyImportJobs.js';
import { startFinishedAnalysisWorker } from './finishedAnalysisWorker.js';
import { startChessComSync } from './autoImport.js';
import learnRoutes from './routes/learn.js';
import { attachPlayWebSocket } from './ws/play.js';
import { attachLobbyWebSocket } from './ws/lobby.js';
import { prepareSsoOnlyFirstRun, warnIfNoPublicBaseUrl } from './auth/oidc.js';
import {applicationDrain,observeApplicationDrain} from './applicationDrain.js';
import {ownerAnalysisAdmission} from './chess/analysisAgentWork.js';
import {engineProcessBudgetSnapshot} from './chess/engineProcessBudget.js';

const app = new Hono();
app.onError(requestError);
app.use('*', requestAudit());
app.use('*',async(c,next)=>{
  const release=applicationDrain.enter();
  if(!release)return c.json({error:'application_draining'},503,{'Cache-Control':'no-store','Connection':'close'});
  try{await next();}finally{release();}
});
app.use('*', grantRouteBoundary);
app.use('*', legacyMcpBoundary);

// Defense-in-depth headers. The 3.0.0 release fixed the link-scheme XSS in the
// coach renderer; if a future regression brings dangerouslySetInnerHTML back
// in scope, the CSP is the next line of defense. `'unsafe-inline'` for styles
// is required because chessground and Tailwind both inject inline style. We
// keep scripts strict — Vite ships hashed bundles only.
app.use('*', async (c, next) => {
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  // Other sites get the origin at most, never the path and query: sign-up,
  // password-reset and email-verify links carry codes and tokens there.
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      // api.github.com is the star count behind the "Star on GitHub" link added
      // in 7.13.0. Without it the browser blocks the request and logs a CSP
      // violation on every page load; the link still works, the number never
      // appears. One read-only, unauthenticated GET.
      "connect-src 'self' https://api.github.com",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; '),
  );
  await next();
});

// In development, the Vite dev server runs on a different port and proxies /api;
// CORS is allowed for localhost so the browser can hit the server directly too.
app.use('/api/*', cors({
  origin: (origin) => origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : undefined,
  credentials: true,
}));

// CSRF guard: every state-changing /api request must carry `X-Requested-With:
// patzer`. Browsers will not attach this header on cross-origin form/img/link
// requests, so simple-request CSRF (which the cookie's SameSite=Lax does not
// fully block on top-level POSTs) becomes infeasible. The fetch helper in
// web/src/api.ts adds the header automatically on every mutating call.
app.use('/api/*', async (c, next) => {
  const m = c.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  if (c.req.header('X-Requested-With') === 'patzer') return next();
  return c.json({ error: 'csrf_required' }, 403);
});

app.get('/api/health', (c) => c.json({ ok: true, schema_revision: schemaRevision, time: new Date().toISOString() }));

app.get('/api/ready',c=>{
  c.header('Cache-Control','no-store');
  const result=operationalReadiness(db,schemaRevision,configuredLocalEngineAvailable);
  return c.json(result,result.ok?200:503);
});

app.route('/api/meta', metaRoutes);
app.route('/api/setup', setupRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/settings', settingsRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/admin/mcp', mcpRoutes);
app.route('/api/mcp-grants', mcpGrantRoutes);
app.route('/api/mcp-read', mcpReadRoutes);
app.route('/api/admin/local-updates', localUpdatesRoutes);
app.route('/api/games', gamesRoutes);
// Game Review (AI prose) lives under /api/games/:id/review — mount the review
// router on the same prefix so it shares URL space.
app.route('/api/games', reviewRoutes);
app.route('/api/analyze', analyzeRoutes);
app.route('/api/coach', coachRoutes);
app.route('/api/lobby', lobbyRoutes);
app.route('/api/challenges', challengesRoutes);
app.route('/api/players', playersRoutes);
app.route('/api/stats', statsRoutes);
app.route('/api/ratings', ratingsRoutes);
app.route('/api/insights', insightsRoutes);
app.route('/api/insights/v2', insightsV2Routes);
app.route('/api/train', trainRoutes);
app.route('/api/tactics', tacticsRoutes);
app.route('/api/openings', openingsRoutes);
app.route('/api/plan', planRoutes);
app.route('/api/achievements', achievementsRoutes);
app.route('/api/learn', learnRoutes);

// In production, serve the built web app
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, extname, join, sep } from 'node:path';
import { loadImmutableBuildAssets,staticCacheControl } from './staticAssetPolicy.js';
const WEB_DIST = resolve(config.projectRoot, 'web', 'dist');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
};

if (existsSync(WEB_DIST)) {
  const immutableAssets=loadImmutableBuildAssets(WEB_DIST);
  const webDistPrefix = WEB_DIST.endsWith(sep) ? WEB_DIST : `${WEB_DIST}${sep}`;
  app.get('*', async (c) => {
    const url = new URL(c.req.url);
    let path = url.pathname === '/' ? '/index.html' : url.pathname;
    let abs = resolve(WEB_DIST, `.${path}`);
    const isFileInDist = abs.startsWith(webDistPrefix) && existsSync(abs) && statSync(abs).isFile();
    if (!isFileInDist || path.endsWith('/')) {
      abs = join(WEB_DIST, 'index.html');
      path = '/index.html';
    }
    const ext = extname(path);
    const mime = MIME[ext] ?? 'application/octet-stream';
    const body = await readFile(abs);
    return c.body(body, 200, { 'Content-Type': mime,'Cache-Control':staticCacheControl(path,immutableAssets) });
  });
}

import type { Server } from 'node:http';

// SSO-only on a fresh install: no setup wizard, the first SSO login is the admin.
prepareSsoOnlyFirstRun();
warnIfNoPublicBaseUrl();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`[chess] listening on http://${info.address}:${info.port}`);
});

const closePlay=attachPlayWebSocket(server as unknown as Server);
const closeLobby=attachLobbyWebSocket(server as unknown as Server);

// Background Chess.com auto-import (and the analysis/review of the imported
// games). Idempotent — safe to run alongside the manual Import button.
startChessComSync();
startFinishedAnalysisWorker();
startHistoryImportWorker();

// Only this application instance is drained. Do not release another
// process's claims, alter host containment, or report exit based on a signal.
async function shutdown(){
  if(applicationDrain.draining)return;
  applicationDrain.begin();
  const httpClosed=new Promise<void>((resolve,reject)=>
    (server as unknown as Server).close(error=>error?reject(error):resolve()));
  const result=await observeApplicationDrain(applicationDrain,
    [httpClosed,closePlay(),closeLobby()],
    ()=>ownerAnalysisAdmission.inUse===0&&engineProcessBudgetSnapshot().active.processes===0&&sharedBudgetIdleForDrain());
  console.log('[shutdown] application_drain_'+result);
  if(result!=='drained')process.exitCode=1;
  // Natural process exit only. If a dependency or peer does not settle
  // before the deadline, its operator must not infer a successful drain.
}
const onShutdown=()=>{void shutdown().catch(()=>{
  console.error('[shutdown] application_drain_failed');process.exitCode=1;
});};
process.on('SIGTERM',onShutdown);
process.on('SIGINT',onShutdown);
