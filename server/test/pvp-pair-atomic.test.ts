import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-pvp-atomic-'));
process.env.DB_PATH = join(scratch, 'fixture.db');
process.env.SESSION_SECRET = 'synthetic-pvp-atomic-test';

let db: typeof import('../src/db.js')['db'];
let challenges: typeof import('../src/routes/challenges.js')['default'];
let createPair: typeof import('../src/chess/pvpGames.js')['createPvpGamePair'];
let cookies: string[];

beforeAll(async () => {
  ({ db } = await import('../src/db.js'));
  ({ createPvpGamePair: createPair } = await import('../src/chess/pvpGames.js'));
  challenges = (await import('../src/routes/challenges.js')).default;
  const { createSession, SESSION_COOKIE_NAME } = await import('../src/auth/sessions.js');
  db.prepare("INSERT INTO users(id,username,password_hash,role) VALUES(1,'atomic-a','x','user'),(2,'atomic-b','x','user'),(3,'atomic-c','x','user')").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'A'),(2,'B'),(3,'C')").run();
  cookies = [1, 2, 3].map(id => `${SESSION_COOKIE_NAME}=${encodeURIComponent(createSession(id))}`);
});

afterAll(() => {
  db?.close();
  rmSync(scratch, { recursive: true, force: true });
});

const args = { externalId: 'atomic-pair', whiteUserId: 1, blackUserId: 2, whiteName: 'A', blackName: 'B', timeControl: 'rapid' };
function pending() {
  return Number(db.prepare("INSERT INTO challenges(from_user_id,to_user_id,color,time_control) VALUES(1,2,'random','rapid')").run().lastInsertRowid);
}
function count() {
  return (db.prepare("SELECT COUNT(*) AS n FROM games WHERE source='pvp'").get() as {n: number}).n;
}
function status(id: number) {
  return db.prepare('SELECT status,game_id FROM challenges WHERE id=?').get(id);
}
async function accept(id: number, who = 2) {
  const response = await challenges.request(`/${id}/accept`, { method:'POST', headers:{ Cookie: cookies[who - 1], 'X-Requested-With':'patzer' } });
  return { status: response.status, body: response.headers.get('content-type')?.includes('application/json') ? await response.json() : null };
}

describe('PvP creation transactional boundary', () => {
  it('rolls back the first perspective if creating the second fails', () => {
    const before = count();
    db.exec("CREATE TRIGGER fail_second_pair BEFORE INSERT ON games WHEN NEW.source='pvp' AND NEW.user_color='black' BEGIN SELECT RAISE(ABORT,'injected second insert'); END");
    try { expect(() => createPair(args)).toThrow('injected second insert'); }
    finally { db.exec('DROP TRIGGER fail_second_pair'); }
    expect(count()).toBe(before);
    const pair = createPair(args);
    expect(count()).toBe(before + 2);
    expect(pair.whiteGameId).not.toBe(pair.blackGameId);
  });

  it('rolls back both games if marking the challenge accepted fails', async () => {
    const id = pending(), before = count();
    db.exec(`CREATE TRIGGER fail_challenge_receipt BEFORE UPDATE ON challenges WHEN OLD.id=${id} AND NEW.status='accepted' BEGIN SELECT RAISE(ABORT,'injected receipt'); END`);
    try { expect((await accept(id)).status).toBe(500); }
    finally { db.exec('DROP TRIGGER fail_challenge_receipt'); }
    expect(count()).toBe(before);
    expect(status(id)).toEqual({status:'pending',game_id:null});
    expect((await accept(id)).status).toBe(200);
    expect(count()).toBe(before + 2);
  });

  it('returns the original receipt on retry without creating a duplicate or disclosing it to other users', async () => {
    const id = pending(), before = count();
    const first = await accept(id);
    expect(first.status).toBe(200);
    const receipt = first.body as { game_id: number; external_id: string; your_color: string };
    expect(await accept(id)).toEqual(first);
    expect((await accept(id, 1)).status).toBe(403);
    expect((await accept(id, 3)).status).toBe(403);
    expect(count()).toBe(before + 2);
    const owned = db.prepare('SELECT user_id,source,external_id,user_color,opponent_user_id FROM games WHERE id=?').get(receipt.game_id);
    expect(owned).toMatchObject({ user_id:2, source:'pvp', external_id:receipt.external_id, user_color:receipt.your_color, opponent_user_id:1 });
    expect(status(id)).toEqual({status:'accepted',game_id:receipt.game_id});
    // A missing reciprocal row cannot silently create a fresh match on a retry.
    db.prepare("DELETE FROM games WHERE source='pvp' AND external_id=? AND user_id=1").run(receipt.external_id);
    expect(await accept(id)).toMatchObject({status:409,body:{error:'inconsistent_pair'}});
    expect(count()).toBe(before + 1);
  });
});
