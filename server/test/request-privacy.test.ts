import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest';
import { Hono } from 'hono';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTTPException } from 'hono/http-exception';
import { requestAudit, requestError } from '../src/requestAudit.js';

const scratch=mkdtempSync(join(tmpdir(),'patzer-log-privacy-'));
process.env.DB_PATH=join(scratch,'fixture.db');
let db:typeof import('../src/db.js')['db'];
let auth:typeof import('../src/routes/auth.js')['default'];
beforeAll(async()=>{
  ({db}=await import('../src/db.js'));
  auth=(await import('../src/routes/auth.js')).default;
});
afterAll(()=>{db.close();rmSync(scratch,{recursive:true,force:true});});

describe('request and authentication log data minimization',()=>{
  it('records method, registered route, status and elapsed time without private URL values, headers, bodies or path parameters',async()=>{
    const lines:string[]=[];
    const app=new Hono();
    app.use('*',requestAudit((line:string)=>lines.push(line)));
    app.get('/api/auth/oidc/callback',c=>c.redirect('/login'));
    app.post('/api/games/:id/notes',c=>c.json({ok:true}));
    app.get('/api/games',c=>c.json({games:[]}));
    app.get('*',c=>c.text('fallback'));
    const secrets=['fixture-code','fixture-state','fixture-search','fixture-path-id','fixture-cookie','fixture-bearer','fixture-note','fixture-unknown-path'];
    const headers={Cookie:'chess_session='+secrets[4],Authorization:'Bearer '+secrets[5],'Content-Type':'application/json'};
    expect((await app.request('/api/auth/oidc/callback?code='+secrets[0]+'&state='+secrets[1],{headers})).status).toBe(302);
    expect((await app.request('/api/games?q='+secrets[2],{headers})).status).toBe(200);
    expect((await app.request('/api/games/'+secrets[3]+'/notes',{method:'POST',headers,body:JSON.stringify({notes:secrets[6]})})).status).toBe(200);
    expect((await app.request('/'+secrets[7],{headers})).status).toBe(200);
    const logs=lines.join('\n');
    for(const secret of secrets)expect(logs).not.toContain(secret);
    expect(logs).toContain('/api/auth/oidc/callback');
    expect(logs).toContain('/api/games/:id/notes');
    expect(logs).toMatch(/302/);
    expect(logs).toMatch(/200/);
    expect(logs).toMatch(/\d+ms/);
  });
  it('preserves explicit HTTP errors and ordinary 500 responses without logging exception details',async()=>{
    const err=vi.spyOn(console,'error').mockImplementation(()=>{});
    const lines:string[]=[];
    const app=new Hono();
    app.onError(requestError);
    app.use('*',requestAudit(line=>lines.push(line)));
    app.get('/api/fixture/failed',()=>{throw Error('fixture-private-exception');});
    app.get('/api/fixture/denied',()=>{throw new HTTPException(403,{message:'denied'});});
    try{
      const failed=await app.request('/api/fixture/failed?token=fixture-private-query');
      expect(failed.status).toBe(500);expect(await failed.text()).toBe('Internal Server Error');
      const denied=await app.request('/api/fixture/denied');
      expect(denied.status).toBe(403);expect(await denied.text()).toBe('denied');
      expect(err.mock.calls).toEqual([['[http] unhandled_request_error']]);
      expect(lines.join(' ')).toContain('/api/fixture/failed 500');
      expect(lines.join(' ')).toContain('/api/fixture/denied 403');
      expect(lines.join(' ')).not.toContain('fixture-private-query');
      expect(err.mock.calls.flat().join(' ')).not.toContain('fixture-private-exception');
    }finally{err.mockRestore();}
  });
  it('does not echo a submitted login identity or password in rejection and rate-limit logs',async()=>{
    const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
    try{
      const username='fixture-private-user\nfixture-fake-log-line',password='fixture-private-password';
      for(let i=0;i<11;i++){
        const r=await auth.request('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
        expect(r.status).toBe(i===10?429:401);
      }
      const logs=warn.mock.calls.flat().join('\n');
      expect(logs).toContain('login_failed');expect(logs).toContain('rate_limited');
      for(const secret of ['fixture-private-user','fixture-fake-log-line',password])expect(logs).not.toContain(secret);
    }finally{warn.mockRestore();}
  });
});
