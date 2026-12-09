import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'patzer-auth-tx-'));
process.env.DB_PATH = join(scratch, 'fixture.db');
const passwords = vi.hoisted(() => ({ hash: vi.fn(), verify: vi.fn() }));
vi.mock('../src/auth/passwords.js', () => ({ hashPassword: passwords.hash, verifyPassword: passwords.verify }));
const {db} = await import('../src/db.js');
const {issueToken,consumeToken} = await import('../src/auth/tokens.js');
const {createSession,lookupUser,SESSION_COOKIE_NAME} = await import('../src/auth/sessions.js');
const auth = (await import('../src/routes/auth.js')).default;
const admin = (await import('../src/routes/admin.js')).default;
const cookie = (signed: string) => SESSION_COOKIE_NAME + '=' + encodeURIComponent(signed);
const request = (body: unknown, signed?: string, method='POST') => ({
  method, headers: {'Content-Type':'application/json','X-Requested-With':'patzer', ...(signed ? {Cookie:cookie(signed)} : {})},
  body:JSON.stringify(body)
});
const reset = (token:string) => auth.request('/reset',request({token,password:'new-password-123'}));
const user = (id=2) => db.prepare('SELECT password_hash,role,email_verified FROM users WHERE id=?').get(id);
function deferred<T>() {
  let resolve!: (v:T)=>void, reject!: (e:unknown)=>void;
  const promise=new Promise<T>((res,rej)=>{resolve=res;reject=rej;});
  return {promise,resolve,reject};
}
beforeAll(() => {
  db.prepare("INSERT INTO users(id,username,password_hash,role,email_verified) VALUES(1,'admin-tx','admin-original','admin',1),(2,'member-tx','original','user',0)").run();
  db.prepare("INSERT INTO profiles(user_id,display_name) VALUES(1,'Admin'),(2,'Member')").run();
});
beforeEach(() => {
  db.prepare('DELETE FROM auth_tokens').run();
  db.prepare('DELETE FROM sessions').run();
  db.prepare("UPDATE users SET password_hash='original',email_verified=0 WHERE id=2").run();
  db.prepare("UPDATE users SET password_hash='admin-original',role='admin' WHERE id=1").run();
  passwords.hash.mockReset().mockResolvedValue('new-hash');
  passwords.verify.mockReset().mockResolvedValue(true);
});
afterAll(() => {db.close();rmSync(scratch,{recursive:true,force:true});});

describe('credential changes and receipts', () => {
  it('preserves an outstanding token when replacement insertion fails', () => {
    const raw=issueToken(2,'reset');
    db.exec("CREATE TRIGGER fail_issue BEFORE INSERT ON auth_tokens BEGIN SELECT RAISE(ABORT,'injected issue failure'); END");
    try {expect(()=>issueToken(2,'reset')).toThrow('injected issue failure');}
    finally {db.exec('DROP TRIGGER fail_issue');}
    expect(consumeToken(raw,'reset')).toBe(2);
  });
  it('does not spend recovery token on hash rejection or database failure',async()=>{
    const raw=issueToken(2,'reset'), old=createSession(2);
    passwords.hash.mockRejectedValueOnce(new Error('injected hash failure'));
    expect((await reset(raw)).status).toBe(500);
    expect(user()).toMatchObject({password_hash:'original',email_verified:0});
    expect(lookupUser(old)).not.toBeNull();
    db.exec("CREATE TRIGGER fail_reset BEFORE UPDATE OF password_hash ON users WHEN OLD.id=2 BEGIN SELECT RAISE(ABORT,'injected reset failure'); END");
    try {expect((await reset(raw)).status).toBe(500);}
    finally {db.exec('DROP TRIGGER fail_reset');}
    expect(lookupUser(old)).not.toBeNull();
    expect((await reset(raw)).status).toBe(200);
    expect(user()).toMatchObject({password_hash:'new-hash',email_verified:1});
    expect(lookupUser(old)).toBeNull();
    expect((await reset(raw)).status).toBe(400);
  });
  it('rejects a token superseded while hashing',async()=>{
    const raw=issueToken(2,'reset'), started=deferred<void>(), hash=deferred<string>();
    passwords.hash.mockImplementationOnce(()=>{started.resolve();return hash.promise;});
    const pending=reset(raw);
    await started.promise;
    const replacement=issueToken(2,'reset');
    hash.resolve('obsolete-hash');
    expect((await pending).status).toBe(400);
    expect(user()).toMatchObject({password_hash:'original'});
    expect((await reset(replacement)).status).toBe(200);
  });
  it('rolls verification spend back when user update fails',async()=>{
    const raw=issueToken(2,'verify');
    db.exec("CREATE TRIGGER fail_verify BEFORE UPDATE OF email_verified ON users WHEN OLD.id=2 BEGIN SELECT RAISE(ABORT,'injected verify failure'); END");
    try {expect((await auth.request('/verify',request({token:raw}))).status).toBe(500);}
    finally {db.exec('DROP TRIGGER fail_verify');}
    expect((await auth.request('/verify',request({token:raw}))).status).toBe(200);
    expect(user()).toMatchObject({email_verified:1});
  });
  it('prevents old credentials minting a session after a reset commits',async()=>{
    const raw=issueToken(2,'reset'), started=deferred<void>(), verified=deferred<boolean>();
    passwords.verify.mockImplementationOnce(()=>{started.resolve();return verified.promise;});
    const pending=auth.request('/login',request({username:'member-tx',password:'original'}));
    await started.promise;
    expect((await reset(raw)).status).toBe(200);
    verified.resolve(true);
    expect((await pending).status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=2').get()).toEqual({n:0});
  });
  it('does not mutate the last administrator on a combined rejected patch',async()=>{
    const signed=createSession(1);
    const res=await admin.request('/users/1',request({password:'new-password-123',role:'user',display_name:'Changed'},signed,'PATCH'));
    expect(res.status).toBe(400);
    expect(user(1)).toMatchObject({role:'admin',password_hash:'admin-original'});
    expect(lookupUser(signed)).not.toBeNull();
  });
  it('rolls back password and revocation when a profile write fails',async()=>{
    const signed=createSession(1), old=createSession(2);
    db.exec("CREATE TRIGGER fail_profile BEFORE UPDATE ON profiles WHEN OLD.user_id=2 BEGIN SELECT RAISE(ABORT,'injected profile failure'); END");
    try {expect((await admin.request('/users/2',request({password:'new-password-123',display_name:'Changed'},signed,'PATCH'))).status).toBe(500);}
    finally {db.exec('DROP TRIGGER fail_profile');}
    expect(user()).toMatchObject({password_hash:'original'});
    expect(lookupUser(old)).not.toBeNull();
  });
  it('rejects an admin patch after its session is revoked while hashing',async()=>{
    const signed=createSession(1), started=deferred<void>(), hash=deferred<string>();
    passwords.hash.mockImplementationOnce(()=>{started.resolve();return hash.promise;});
    const pending=admin.request('/users/2',request({password:'new-password-123'},signed,'PATCH'));
    await started.promise;
    db.prepare('DELETE FROM sessions WHERE user_id=1').run();
    hash.resolve('new-hash');
    expect((await pending).status).toBe(401);
    expect(user()).toMatchObject({password_hash:'original'});
  });
});
