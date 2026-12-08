import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { notifyUser } from '../ws/lobby.js';
import { createPvpGamePair } from '../chess/pvpGames.js';

const router = new Hono();
router.use('*', requireAuth);

// Auto-expire pending challenges older than this. Without it, a user's
// `incoming` list could keep returning a months-old "join my game" from a
// peer who has long since closed the tab.
const CHALLENGE_TTL_MIN = 15;
function expireStaleChallenges(): void {
  db.prepare(`UPDATE challenges SET status = 'expired'
              WHERE status = 'pending'
                AND created_at < datetime('now', ?)`)
    .run(`-${CHALLENGE_TTL_MIN} minutes`);
}

interface ChallengeRow {
  id: number;
  from_user_id: number; to_user_id: number;
  color: 'white' | 'black' | 'random';
  time_control: string;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
  game_id: number | null;
  created_at: string;
  from_username?: string; from_display_name?: string; from_avatar?: string;
  to_username?: string;   to_display_name?: string;   to_avatar?: string;
}

function loadChallenge(id: number): ChallengeRow | undefined {
  return db.prepare(`
    SELECT c.*,
      uf.username AS from_username, pf.display_name AS from_display_name, pf.avatar_emoji AS from_avatar,
      ut.username AS to_username,   pt.display_name AS to_display_name,   pt.avatar_emoji AS to_avatar
    FROM challenges c
    JOIN users uf ON uf.id = c.from_user_id JOIN profiles pf ON pf.user_id = uf.id
    JOIN users ut ON ut.id = c.to_user_id   JOIN profiles pt ON pt.user_id = ut.id
    WHERE c.id = ?
  `).get(id) as ChallengeRow | undefined;
}

function shapeChallenge(row: ChallengeRow) {
  return {
    id: row.id,
    color: row.color,
    time_control: row.time_control,
    status: row.status,
    game_id: row.game_id,
    created_at: row.created_at,
    from: { id: row.from_user_id, username: row.from_username, display_name: row.from_display_name, avatar_emoji: row.from_avatar },
    to:   { id: row.to_user_id,   username: row.to_username,   display_name: row.to_display_name,   avatar_emoji: row.to_avatar },
  };
}

const createSchema = z.object({
  to_user_id: z.number().int().positive(),
  color: z.enum(['white', 'black', 'random']).default('random'),
  time_control: z.enum(['untimed', 'bullet', 'blitz', 'rapid', 'classical']).default('rapid'),
});

router.post('/', async (c) => {
  const me = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const { to_user_id, color, time_control } = parsed.data;
  if (to_user_id === me.id) return c.json({ error: 'cannot_challenge_self' }, 400);

  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(to_user_id);
  if (!target) return c.json({ error: 'user_not_found' }, 404);

  // Soft-cancel any prior pending challenge from me to them so we don't pile up.
  db.prepare(`UPDATE challenges SET status = 'cancelled'
              WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending'`)
    .run(me.id, to_user_id);

  const r = db.prepare(`INSERT INTO challenges (from_user_id, to_user_id, color, time_control)
                        VALUES (?, ?, ?, ?)`)
    .run(me.id, to_user_id, color, time_control);
  const id = Number(r.lastInsertRowid);
  const row = loadChallenge(id)!;

  // Push to recipient if online
  notifyUser(to_user_id, { type: 'challenge_received', challenge: shapeChallenge(row) });

  return c.json({ challenge: shapeChallenge(row) });
});

router.get('/incoming', (c) => {
  const me = c.get('user');
  expireStaleChallenges();
  const rows = db.prepare(`
    SELECT c.*,
      uf.username AS from_username, pf.display_name AS from_display_name, pf.avatar_emoji AS from_avatar,
      ut.username AS to_username,   pt.display_name AS to_display_name,   pt.avatar_emoji AS to_avatar
    FROM challenges c
    JOIN users uf ON uf.id = c.from_user_id JOIN profiles pf ON pf.user_id = uf.id
    JOIN users ut ON ut.id = c.to_user_id   JOIN profiles pt ON pt.user_id = ut.id
    WHERE c.to_user_id = ? AND c.status = 'pending'
    ORDER BY c.created_at DESC
  `).all(me.id) as ChallengeRow[];
  return c.json({ challenges: rows.map(shapeChallenge) });
});

router.get('/outgoing', (c) => {
  const me = c.get('user');
  expireStaleChallenges();
  const rows = db.prepare(`
    SELECT c.*,
      uf.username AS from_username, pf.display_name AS from_display_name, pf.avatar_emoji AS from_avatar,
      ut.username AS to_username,   pt.display_name AS to_display_name,   pt.avatar_emoji AS to_avatar
    FROM challenges c
    JOIN users uf ON uf.id = c.from_user_id JOIN profiles pf ON pf.user_id = uf.id
    JOIN users ut ON ut.id = c.to_user_id   JOIN profiles pt ON pt.user_id = ut.id
    WHERE c.from_user_id = ? AND c.status = 'pending'
    ORDER BY c.created_at DESC
  `).all(me.id) as ChallengeRow[];
  return c.json({ challenges: rows.map(shapeChallenge) });
});

// Recent challenge activity involving me, both directions, excluding the
// still-pending ones (those live in /incoming and /outgoing). The Players page
// uses this to surface "missed invitations" — incoming challenges that expired
// before I answered — plus a general sent/received history.
router.get('/history', (c) => {
  const me = c.get('user');
  expireStaleChallenges();
  const rawLimit = Number(c.req.query('limit') ?? 50);
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50));
  const rows = db.prepare(`
    SELECT c.*,
      uf.username AS from_username, pf.display_name AS from_display_name, pf.avatar_emoji AS from_avatar,
      ut.username AS to_username,   pt.display_name AS to_display_name,   pt.avatar_emoji AS to_avatar
    FROM challenges c
    JOIN users uf ON uf.id = c.from_user_id JOIN profiles pf ON pf.user_id = uf.id
    JOIN users ut ON ut.id = c.to_user_id   JOIN profiles pt ON pt.user_id = ut.id
    WHERE (c.from_user_id = ? OR c.to_user_id = ?) AND c.status != 'pending'
    ORDER BY c.created_at DESC
    LIMIT ?
  `).all(me.id, me.id, limit) as ChallengeRow[];
  // `missed` = an invitation sent TO me that I never answered in time.
  const challenges = rows.map((r) => ({
    ...shapeChallenge(r),
    direction: r.to_user_id === me.id ? 'incoming' as const : 'outgoing' as const,
    missed: r.to_user_id === me.id && r.status === 'expired',
  }));
  return c.json({ challenges });
});

router.post('/:id/accept', (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  // The write lock covers expiry, authorization, both perspective rows and
  // the accepted receipt. A second process cannot accept the same invite
  // between the pending-state read and the committed game pair.
  const outcome = db.transaction(() => {
    expireStaleChallenges();
    const row = loadChallenge(id);
    if (!row) return { error: 'not_found', status: 404 } as const;
    if (row.to_user_id !== me.id) return { error: 'forbidden', status: 403 } as const;

    if (row.status === 'accepted') {
      // A lost HTTP acknowledgement must not create another match. Check
      // both exact, reciprocal, owner-scoped perspectives before reuse.
      const receipt = db.prepare(`
        SELECT a.id AS game_id, a.external_id, a.user_color AS your_color
        FROM games a JOIN games b
          ON b.source = 'pvp' AND b.external_id = a.external_id
          AND b.user_id = ? AND b.opponent_user_id = a.user_id
          AND ((a.user_color = 'white' AND b.user_color = 'black')
            OR (a.user_color = 'black' AND b.user_color = 'white'))
        WHERE a.id = ? AND a.user_id = ? AND a.source = 'pvp'
          AND a.opponent_user_id = ?
      `).get(row.from_user_id, row.game_id, me.id, row.from_user_id) as
        { game_id: number; external_id: string; your_color: 'white' | 'black' } | undefined;
      if (!receipt) return { error: 'inconsistent_pair', status: 409 } as const;
      return { response: { challenge_id: id, ...receipt, time_control: row.time_control }, notice: null };
    }
    if (row.status !== 'pending') return { error: 'not_pending', status: 409 } as const;

    const finalColor: 'white' | 'black' = row.color === 'random'
      ? (Math.random() < 0.5 ? 'white' : 'black')
      : row.color;
    const challengerColor: 'white' | 'black' = finalColor === 'white' ? 'black' : 'white';
    const externalId = `pvp-${id}-${Date.now()}`;
    const pair = createPvpGamePair({
      externalId,
      whiteUserId: challengerColor === 'white' ? row.from_user_id : row.to_user_id,
      blackUserId: challengerColor === 'white' ? row.to_user_id : row.from_user_id,
      whiteName: challengerColor === 'white' ? row.from_display_name! : row.to_display_name!,
      blackName: challengerColor === 'white' ? row.to_display_name! : row.from_display_name!,
      timeControl: row.time_control,
    });
    const challengerGameId = challengerColor === 'white' ? pair.whiteGameId : pair.blackGameId;
    const acceptorGameId = finalColor === 'white' ? pair.whiteGameId : pair.blackGameId;

    const accepted = db.prepare(`UPDATE challenges SET status = 'accepted', game_id = ?
      WHERE id = ? AND to_user_id = ? AND status = 'pending'`).run(acceptorGameId, id, me.id);
    if (accepted.changes !== 1) throw new Error('challenge_accept_conflict');
    return {
      response: { challenge_id: id, game_id: acceptorGameId, external_id: externalId, your_color: finalColor, time_control: row.time_control },
      notice: { userId: row.from_user_id, payload: {
        type: 'challenge_accepted', challenge_id: id, game_id: challengerGameId,
        external_id: externalId, your_color: challengerColor, time_control: row.time_control,
      } },
    };
  }).immediate();

  if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
  // Publish only after the durable transaction has committed. Repeated HTTP
  // receipts are read-only and do not send a second lobby navigation event.
  if (outcome.notice) notifyUser(outcome.notice.userId, outcome.notice.payload);
  return c.json(outcome.response);
});

router.post('/:id/decline', (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  expireStaleChallenges();
  const row = loadChallenge(id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (row.to_user_id !== me.id) return c.json({ error: 'forbidden' }, 403);
  if (row.status !== 'pending') return c.json({ error: 'not_pending' }, 409);

  const changed = db.prepare(`UPDATE challenges SET status = 'declined'
    WHERE id = ? AND to_user_id = ? AND status = 'pending'`).run(id, me.id);
  if (changed.changes !== 1) return c.json({ error: 'not_pending' }, 409);
  notifyUser(row.from_user_id, { type: 'challenge_declined', challenge_id: id });
  return c.json({ ok: true });
});

router.delete('/:id', (c) => {
  const me = c.get('user');
  const id = Number(c.req.param('id'));
  expireStaleChallenges();
  const row = loadChallenge(id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (row.from_user_id !== me.id) return c.json({ error: 'forbidden' }, 403);
  if (row.status !== 'pending') return c.json({ error: 'not_pending' }, 409);

  const changed = db.prepare(`UPDATE challenges SET status = 'cancelled'
    WHERE id = ? AND from_user_id = ? AND status = 'pending'`).run(id, me.id);
  if (changed.changes !== 1) return c.json({ error: 'not_pending' }, 409);
  notifyUser(row.to_user_id, { type: 'challenge_cancelled', challenge_id: id });
  return c.json({ ok: true });
});

export default router;
