/** Patzer's strictly-local OpenAI Secure MCP Tunnel controller.
 *
 * The MCP bridge uses stdio. There is no public HTTP MCP port or remote
 * command execution endpoint. The web routes calling this module are
 * authenticated, admin-only, same-origin and restricted to localhost.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config.js';

const exec = promisify(execFile);
const SERVICE = 'patzer-mcp-tunnel.service';
const HEALTH_URL = 'http://127.0.0.1:8895';
const TUNNEL_ID_PATTERN = /^tunnel_[0-9a-f]{32}$/;
const API_KEY_PATTERN = /^[a-zA-Z0-9._-]{12,512}$/;

function paths() {
  const home = homedir();
  const controlDir = join(home, '.config', 'patzer-mcp');
  const bridgeDir = join(config.projectRoot, 'integrations', 'mcp');
  return {
    client: join(home, '.local', 'bin', 'tunnel-client'),
    profile: join(home, '.config', 'tunnel-client', 'patzer.yaml'),
    unit: join(home, '.config', 'systemd', 'user', SERVICE),
    key: join(controlDir, 'tunnel.env'),
    controlDir,
    bridgeDir,
    stdio: join(bridgeDir, 'stdio.mjs'),
    mcpEnv: join(bridgeDir, '.env'),
    patzerPassword: join(bridgeDir, '.patzer-password'),
  };
}

/** Permission checks matter: an accidentally world-readable runtime key is not configured. */
function privateFile(path: string) {
  try { const s = lstatSync(path); return s.isFile() && (s.mode & 0o077) === 0 && (process.getuid===undefined||s.uid===process.getuid()); }
  catch { return false; }
}

function atomicPrivateWrite(file: string, data: string|Buffer) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) {
      // An interrupted failed write must not remain in a world-visible place.
      unlinkSync(tmp);
    }
  }
}

export function validateTunnelId(id: string): boolean { return TUNNEL_ID_PATTERN.test(id); }
export function validateRuntimeKey(value: string): boolean { return API_KEY_PATTERN.test(value); }

function profileTunnelId(): string | null {
  try {
    const profile=savedFile(paths().profile,false);
    if(!profile)return null;
    const raw=profile.bytes.toString('utf8');
    return raw.match(/^\s*tunnel_id:\s*["']?(tunnel_[0-9a-f]{32})["']?\s*$/m)?.[1] ?? null;
  } catch { return null; }
}

async function systemctl(...args: string[]): Promise<string> {
  const { stdout } = await exec('systemctl', ['--user', ...args], { timeout: 12000, maxBuffer: 65536 });
  return stdout.trim();
}
async function unitProperty(prop: string): Promise<string> {
  try { return (await systemctl('show', SERVICE, `--property=${prop}`, '--value')).trim(); }
  catch { return ''; }
}

/** Require a successful control-plane poll, not merely a listening local port. */
async function liveTunnelHealth(client: string) {
  if (!existsSync(client)) return { health: false, connected: false };
  try {
    const { stdout } = await exec(client, [
      'health', '--url', HEALTH_URL, '--json', '--require-control-plane-poll',
    ], { timeout: 6500, maxBuffer: 16000 });
    const result = JSON.parse(stdout) as {
      healthz?: { ok?: boolean };
      readyz?: { ok?: boolean };
      control_plane_poll?: { ok?: boolean };
      result?: string;
    };
    return { health: result.healthz?.ok === true, connected: result.result === 'pass' && result.readyz?.ok === true && result.control_plane_poll?.ok === true };
  } catch {
    // Client's health subcommand exits non-zero when a control-plane check fails.
    // Preserve the distinction between an unhealthy connection and a running unit.
    return { health: false, connected: false };
  }
}

export interface TunnelStatus {
  available: boolean;
  tunnelClientInstalled: boolean;
  localMcpCredentialsSaved: boolean;
  tunnelId: string | null;
  runtimeKeySaved: boolean;
  configured: boolean;
  serviceInstalled: boolean;
  autoStart: boolean;
  serviceState: string;
  tunnelHealthy: boolean;
  connected: boolean;
  checkedAt: string;
}

type TunnelOwner={id:number;username:string;created_at:string};
function localBridgeEnv(p:ReturnType<typeof paths>,owner:TunnelOwner){
  const host=config.host==='::1'||config.host==='[::1]'?'[::1]':config.host==='localhost'?'localhost':'127.0.0.1';
  return [`PATZER_URL=http://${host}:${config.port}`,`PATZER_USERNAME=${owner.username}`,`PATZER_OWNER_ID=${owner.id}`,
    `PATZER_OWNER_CREATED_AT=${JSON.stringify(owner.created_at)}`,`PATZER_PASSWORD_FILE=${JSON.stringify(p.patzerPassword)}`,''].join('\n');
}
function localCredentials(p:ReturnType<typeof paths>,owner?:TunnelOwner){
  if(config.oidc.only||!privateFile(p.mcpEnv)||!privateFile(p.patzerPassword))return false;
  if(!owner)return true;
  try{return readFileSync(p.mcpEnv,'utf8')===localBridgeEnv(p,owner);}catch{return false;}
}
let changing=false;
async function exclusive<T>(work:()=>Promise<T>):Promise<T>{
  if(changing)throw Error('mcp_operation_in_progress');
  changing=true;
  try{return await work();}finally{changing=false;}
}
export async function getTunnelStatus(owner?:TunnelOwner): Promise<TunnelStatus> {
  if(changing)throw Error('mcp_operation_in_progress');
  return inspectTunnelStatus(owner);
}
async function inspectTunnelStatus(owner?:TunnelOwner):Promise<TunnelStatus>{
  const p = paths();
  const tunnelId = profileTunnelId();
  const runtimeKeySaved = privateFile(p.key);
  const [state, enabled] = await Promise.all([
    unitProperty('ActiveState'), unitProperty('UnitFileState'),
  ]);
  const serviceActive = state === 'active';
  const { health, connected } = serviceActive
    ? await liveTunnelHealth(p.client)
    : { health: false, connected: false };
  return {
    available: config.host === '127.0.0.1' || config.host === 'localhost' || config.host === '::1' || config.host === '[::1]',
    tunnelClientInstalled: existsSync(p.client),
    localMcpCredentialsSaved: localCredentials(p,owner),
    tunnelId,
    runtimeKeySaved,
    configured: !!tunnelId && runtimeKeySaved,
    serviceInstalled: existsSync(p.unit),
    autoStart: enabled === 'enabled',
    serviceState: state || 'not-installed',
    tunnelHealthy: health,
    connected,
    checkedAt: new Date().toISOString(),
  };
}

export interface SetupOptions { tunnelId: string; runtimeKey?: string; autoStart: boolean; owner:TunnelOwner; patzerPassword?: string; authorize?:()=>boolean }
// Snapshot only these fixed application-owned paths, never arbitrary input
// paths. Do not follow symlinks or accept files owned by another user.
function savedFile(file:string,secret:boolean):{bytes:Buffer;mode:number}|null{
  try{
    const st=lstatSync(file);
    if(!st.isFile()||(process.getuid!==undefined&&st.uid!==process.getuid())||(st.mode&0o022)!==0||(secret&&(st.mode&0o077)!==0)||st.size>262144)
      throw Error('Unsafe local configuration file.');
    return {bytes:readFileSync(file),mode:st.mode&0o777};
  }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
}
function ownedDirectory(dir:string,privateMode=false){
  mkdirSync(dir,{recursive:true,mode:0o700});
  const st=lstatSync(dir);
  if(!st.isDirectory()||(process.getuid!==undefined&&st.uid!==process.getuid())||(st.mode&0o022)!==0)
    throw Error('Unsafe local configuration directory.');
  if(privateMode&&(st.mode&0o077)!==0)throw Error('Unsafe private configuration directory.');
}
export function saveTunnelSetup(options:SetupOptions){return exclusive(()=>saveSetup(options));}
async function saveSetup(options:SetupOptions){
  const p=paths(),owner=options.owner;
  if(!validateTunnelId(options.tunnelId))throw Error('Invalid OpenAI tunnel ID.');
  if(options.runtimeKey&&!validateRuntimeKey(options.runtimeKey))throw Error('The runtime API key contains unsupported characters.');
  if(config.oidc.only)throw Error('Password-based tunnel setup is unavailable on an OIDC-only installation. Use authorized local stdio.');
  if(!/^[A-Za-z0-9_-]{2,40}$/.test(owner.username)||!Number.isSafeInteger(owner.id)||owner.id<=0||!/^[-0-9T:. Z+]{10,40}$/.test(owner.created_at))throw Error('Invalid local account identity.');
  if(!Number.isSafeInteger(config.port)||config.port<1||config.port>65535)throw Error('Invalid local port.');
  if(!options.runtimeKey&&!privateFile(p.key))throw Error('Enter the OpenAI Platform runtime API key.');
  if(!existsSync(p.client))throw Error('Install the official OpenAI tunnel-client at ~/.local/bin/tunnel-client first.');
  if(!existsSync(p.stdio))throw Error('The Patzer MCP stdio bridge is missing.');
  if(!options.patzerPassword&&!localCredentials(p,owner))throw Error('Enter your Patzer password to connect the local MCP bridge.');
  for(const dir of [dirname(p.controlDir),dirname(p.profile),dirname(dirname(p.unit)),dirname(p.unit),p.bridgeDir])ownedDirectory(dir);
  ownedDirectory(p.controlDir,true);
  const files=[[p.profile,false],[p.key,true],[p.patzerPassword,true],[p.mcpEnv,true],[p.unit,false]] as const;
  const before=files.map(([file,secret])=>({file,saved:savedFile(file,secret)}));
  const state=await unitProperty('ActiveState'),enabled=await unitProperty('UnitFileState');
  if(before.find(entry=>entry.file===p.unit)?.saved&&(!state||!enabled))throw Error('Unable to determine prior service state.');
  const priorActive=state==='active',priorEnabled=enabled==='enabled';
  const authorized=()=>{if(options.authorize&&!options.authorize())throw Error('Local administrator authorization changed.');};
  authorized();
  try{
    // The old process cannot observe a mixed configuration during setup.
    if(priorActive)await systemctl('stop',SERVICE);
    await exec(p.client,['init','--sample','sample_mcp_stdio_local','--profile','patzer','--force',
      '--tunnel-id',options.tunnelId,'--health-listen-addr','127.0.0.1:8895','--mcp-command',`${process.execPath} ${p.stdio}`],{timeout:15000,maxBuffer:65536});
    authorized();
    if(!savedFile(p.profile,false)||profileTunnelId()!==options.tunnelId)throw Error('Invalid generated tunnel profile.');
    if(options.runtimeKey)atomicPrivateWrite(p.key,`CONTROL_PLANE_API_KEY=${options.runtimeKey}\n`);
    if(options.patzerPassword){atomicPrivateWrite(p.patzerPassword,options.patzerPassword);atomicPrivateWrite(p.mcpEnv,localBridgeEnv(p,owner));}
    const unit=`[Unit]\nDescription=Patzer OpenAI Secure MCP Tunnel\nAfter=network-online.target patzer.service\nWants=network-online.target patzer.service\n\n[Service]\nType=simple\nEnvironmentFile=${p.key}\nExecStart=${p.client} run --profile patzer\nRestart=on-failure\nRestartSec=5\nUMask=0077\nNoNewPrivileges=true\n\n[Install]\nWantedBy=default.target\n`;
    atomicPrivateWrite(p.unit,unit);
    await systemctl('daemon-reload');
    await systemctl(options.autoStart?'enable':'disable',SERVICE);
    // Validate the exact configured account before bringing the tunnel up.
    const check=await runLocalMcpCheck(owner);
    if(!check.ok)throw Error('Local MCP authentication failed.');
    authorized();
    await systemctl('restart',SERVICE);
    return inspectTunnelStatus(owner);
  }catch{
    let restored=true;
    const attempt=async(work:()=>unknown|Promise<unknown>)=>{try{await work();}catch{restored=false;}};
    await attempt(()=>systemctl('stop',SERVICE));
    await attempt(()=>systemctl('disable',SERVICE));
    for(const {file,saved} of before)await attempt(()=>{
      if(saved){atomicPrivateWrite(file,saved.bytes);chmodSync(file,saved.mode);}
      else {try{unlinkSync(file);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
    });
    await attempt(()=>systemctl('daemon-reload'));
    if(priorEnabled)await attempt(()=>systemctl('enable',SERVICE));
    if(priorActive)await attempt(()=>systemctl('start',SERVICE));
    throw Error(restored?'MCP setup failed; the previous configuration was restored.':'MCP setup failed; local rollback requires operator attention.');
  }
}
export function startTunnel(owner:TunnelOwner){return exclusive(async()=>{
  if(!privateFile(paths().key)||!profileTunnelId()||!localCredentials(paths(),owner))throw Error('Complete the connection wizard first.');
  if(!(await runLocalMcpCheck(owner)).ok)throw Error('Local MCP authentication failed.');
  await systemctl('start',SERVICE);return inspectTunnelStatus(owner);
});}
export function stopTunnel(owner:TunnelOwner){return exclusive(async()=>{await systemctl('stop',SERVICE);return inspectTunnelStatus(owner);});}
export function disconnectTunnel(owner:TunnelOwner){return exclusive(async()=>{
  const p=paths();
  // Explicitly remove this installation's saved tunnel configuration, not
  // external platform credentials or unrelated manual stdio connections.
  if(!localCredentials(p,owner))throw Error('Reconnect as the configured local account before removing its configuration.');
  for(const [file,secret] of [[p.key,true],[p.mcpEnv,true],[p.patzerPassword,true],[p.profile,false],[p.unit,false]] as const)savedFile(file,secret);
  await systemctl('stop',SERVICE);await systemctl('disable',SERVICE);
  for(const file of [p.key,p.mcpEnv,p.patzerPassword,p.profile,p.unit]){
    try{unlinkSync(file);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
  await systemctl('daemon-reload');return inspectTunnelStatus(owner);
});}

/** A real MCP tool call: verifies bridge credentials without returning any chess data. */
// A burst of repeated admin clicks must not spawn a burst of MCP processes.
export function testLocalMcp(owner:TunnelOwner):Promise<{ok:boolean;message:string}>{return exclusive(()=>runLocalMcpCheck(owner));}
async function runLocalMcpCheck(owner:TunnelOwner):Promise<{ok:boolean;message:string}>{
  const p=paths();
  if(!localCredentials(p,owner))return {ok:false,message:'Configure local MCP credentials for this account first.'};
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('PATZER_'))delete env[key];
  return new Promise((resolveTest) => {
    const child = spawn(process.execPath, [p.stdio], { cwd: config.projectRoot, stdio: ['pipe', 'pipe', 'pipe'], env:{...env,PATZER_URL:localBridgeEnv(p,owner).split('\n')[0]!.slice(11),PATZER_USERNAME:owner.username,PATZER_OWNER_ID:String(owner.id),PATZER_OWNER_CREATED_AT:owner.created_at,PATZER_PASSWORD_FILE:p.patzerPassword,PATZER_PASSWORD:'',PATZER_ALLOW_LEGACY_TOOLS:'false'} });
    let output = '';
    let settled = false;
    const timeout = setTimeout(() => done(false, 'The Patzer MCP check timed out.'), 14000);
    function done(ok: boolean, message: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.kill();
      resolveTest({ ok, message });
    }
    child.on('error', () => done(false, 'Could not start the local Patzer MCP server.'));
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 100000) return done(false, 'Unexpectedly large MCP response.');
      const line = output.split('\n')[0];
      if (!output.includes('\n')) return;
      try {
        const reply = JSON.parse(line) as { result?: { isError?: boolean; content?: { text: string }[] } };
        const parsed = reply.result?.content?.[0]?.text ? JSON.parse(reply.result.content[0].text) as { games?: unknown[] } : null;
        done(!reply.result?.isError && Array.isArray(parsed?.games), !reply.result?.isError && Array.isArray(parsed?.games)
          ? 'Patzer MCP authenticated successfully. Game listing works.'
          : 'MCP login failed. Update your Patzer credentials.');
      } catch { done(false, 'Patzer MCP returned an invalid response.'); }
    });
    // Drain diagnostics without logging or reflecting credential-bearing stderr.
    child.stderr.on('data', () => {});
    // 'close' fires after stdout has drained; 'exit' may run before the final
    // JSON-RPC response reaches the data listener.
    child.on('close', () => done(false, 'Patzer MCP stopped before responding.'));
    child.stdin.on('error', () => done(false, 'Unable to contact the local MCP bridge.'));
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_games', arguments: { limit: 1 } } }) + '\n');
  });
}
