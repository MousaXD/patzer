import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
// The only filesystem touched is the test's temporary home/project. No
// actual systemctl, tunnel-client, bridge subprocess or platform request.
const fake=vi.hoisted(()=>({home:'',project:'',active:false,enabled:false,fail:'',localOk:true,hold:null as null|(()=>void),calls:[] as string[],oidc:{only:false}}));
vi.mock('node:os',async importOriginal=>({...await importOriginal<typeof import('node:os')>(),homedir:()=>fake.home}));
vi.mock('../src/config.js',()=>({config:{get projectRoot(){return fake.project;},host:'127.0.0.1',port:18807,oidc:fake.oidc,trustProxy:false}}));
vi.mock('node:child_process',()=>({
  execFile:(file:string,args:string[],_opts:unknown,callback:(error:Error|null,result:{stdout:string;stderr:string})=>void)=>{
    const command=file==='systemctl'?args[1]!:args[0]!;fake.calls.push(command);
    const result=(error:Error|null,stdout='')=>callback(error,{stdout,stderr:''});
    if(fake.fail===command){fake.fail='';queueMicrotask(()=>result(Error('synthetic failure')));return;}
    const run=()=>{
      if(command==='init'){const profile=join(fake.home,'.config/tunnel-client/patzer.yaml');writeFileSync(profile,'tunnel_id: '+args[args.indexOf('--tunnel-id')+1]+'\n',{mode:0o600});}
      if(command==='show')return result(null,args.some(x=>x.includes('ActiveState'))?(fake.active?'active':'inactive'):(fake.enabled?'enabled':'disabled'));
      if(command==='start'||command==='restart')fake.active=true;
      if(command==='stop')fake.active=false;
      if(command==='enable')fake.enabled=true;
      if(command==='disable')fake.enabled=false;
      if(command==='health')return result(null,JSON.stringify({healthz:{ok:true},readyz:{ok:true},control_plane_poll:{ok:true},result:'pass'}));
      result(null);
    };
    if(fake.hold&&command==='init'){const old=fake.hold;fake.hold=()=>{old();run();};return;}
    queueMicrotask(run);
  },
  spawn:(_file:string,_args:string[],opts:{env:Record<string,string>})=>{
    fake.calls.push('local-check');
    expect(opts.env.PATZER_URL).toBe('http://127.0.0.1:18807');expect(opts.env.PATZER_OWNER_ID).toBe('42');
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),stdin:new Writable({write(_c,_e,cb){cb();queueMicrotask(()=>child.stdout.write(JSON.stringify({result:{isError:!fake.localOk,content:[{text:JSON.stringify({games:[]})}]}})+'\n'));}}),kill:()=>true});
    return child;
  }
}));
import {saveTunnelSetup,startTunnel,stopTunnel,disconnectTunnel,getTunnelStatus,testLocalMcp} from '../src/mcp/tunnel.js';
const owner={id:42,username:'fixture_owner',created_at:'2026-12-01 12:00:00'};
const options={owner,tunnelId:'tunnel_'+'a'.repeat(32),runtimeKey:'synthetic_runtime_key_123',patzerPassword:'fixture_only_password',autoStart:true};
let root:string,env:string,key:string,profile:string,unit:string,password:string;
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'patzer-fake-tunnel-'));fake.home=join(root,'home');fake.project=join(root,'project');fake.active=false;fake.enabled=false;fake.fail='';fake.localOk=true;fake.hold=null;fake.calls=[];fake.oidc.only=false;
  env=join(fake.project,'integrations/mcp/.env');password=join(dirname(env),'.patzer-password');key=join(fake.home,'.config/patzer-mcp/tunnel.env');profile=join(fake.home,'.config/tunnel-client/patzer.yaml');unit=join(fake.home,'.config/systemd/user/patzer-mcp-tunnel.service');
  for(const file of [join(fake.home,'.local/bin/tunnel-client'),join(dirname(env),'stdio.mjs')]){mkdirSync(dirname(file),{recursive:true,mode:0o700});writeFileSync(file,'synthetic',{mode:0o700});}
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));
describe('isolated tunnel configuration lifecycle',()=>{
  it('uses configured port and bound account, distinguishes local readiness and removes configuration on explicit disconnect',async()=>{
    const status=await saveTunnelSetup(options);expect(status).toMatchObject({configured:true,connected:true,localMcpCredentialsSaved:true,autoStart:true});
    expect(readFileSync(env,'utf8')).toContain('PATZER_URL=http://127.0.0.1:18807');
    expect(readFileSync(env,'utf8')).toContain('PATZER_OWNER_ID=42');
    expect(readFileSync(env,'utf8')).toContain('PATZER_OWNER_CREATED_AT=');
    expect(JSON.stringify(status)).not.toContain(options.runtimeKey);
    expect((await getTunnelStatus({...owner,id:43})).localMcpCredentialsSaved).toBe(false);
    expect(await testLocalMcp({...owner,id:43})).toMatchObject({ok:false});
    await stopTunnel(owner);expect(fake.active).toBe(false);expect(existsSync(key)).toBe(true);
    await startTunnel(owner);expect(fake.active).toBe(true);
    await disconnectTunnel(owner);expect(fake.active).toBe(false);expect(fake.enabled).toBe(false);
    for(const file of [env,password,key,profile,unit])expect(existsSync(file)).toBe(false);
  });
  it('rolls back all bytes and service state if reload or local authentication fails',async()=>{
    await saveTunnelSetup(options);
    const snapshot=[env,password,key,profile,unit].map(f=>readFileSync(f,'utf8'));
    for(const failure of ['daemon-reload','local-check']){
      if(failure==='local-check')fake.localOk=false;else fake.fail=failure;
      await expect(saveTunnelSetup({...options,tunnelId:'tunnel_'+'b'.repeat(32),runtimeKey:'synthetic_rotation_key_456',autoStart:false})).rejects.toThrow('previous configuration was restored');
      expect([env,password,key,profile,unit].map(f=>readFileSync(f,'utf8'))).toEqual(snapshot);
      expect(fake.active).toBe(true);expect(fake.enabled).toBe(true);fake.localOk=true;
    }
  });
  it('fails closed on symlink, broad credential permissions and OIDC-only setup without OS calls',async()=>{
    mkdirSync(dirname(key),{recursive:true,mode:0o700});const other=join(root,'other');writeFileSync(other,'fixture',{mode:0o600});symlinkSync(other,key);
    await expect(saveTunnelSetup(options)).rejects.toThrow('Unsafe');expect(fake.calls).toEqual([]);
    rmSync(key);writeFileSync(key,'fixture',{mode:0o644});chmodSync(key,0o644);
    await expect(saveTunnelSetup(options)).rejects.toThrow('Unsafe');expect(fake.calls).toEqual([]);
    fake.oidc.only=true;await expect(saveTunnelSetup(options)).rejects.toThrow('OIDC-only');expect(fake.calls).toEqual([]);
  });
  it('rejects concurrent mutations while setup is staged',async()=>{
    fake.hold=()=>{};
    const pending=saveTunnelSetup(options);
    await vi.waitFor(()=>expect(fake.calls).toContain('init'));
    await expect(stopTunnel(owner)).rejects.toThrow('mcp_operation_in_progress');
    await expect(getTunnelStatus(owner)).rejects.toThrow('mcp_operation_in_progress');
    const release=fake.hold!;fake.hold=null;release();await pending;
  });
});
