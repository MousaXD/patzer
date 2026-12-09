// Render configuration only. Never start, pull, build or inspect containers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const config=(overrides={})=>JSON.parse(execFileSync('docker',[
  'compose','--env-file','/dev/null','-f','docker-compose.yml','-f','docker-compose.fork.yml','config','--format','json'
],{env:{PATH:process.env.PATH,HOME:process.env.HOME,...overrides},encoding:'utf8',timeout:10000})).services.patzer;
const absent=(env,key)=>assert(env[key]===undefined||env[key]===null,key+' must not be injected when unset');
const keys=['STOCKFISH_SHARED_BUDGET_DB','STOCKFISH_MAX_PROCESSES','STOCKFISH_MAX_THREADS','STOCKFISH_MAX_HASH_MB'];
const defaultService=config();
assert.equal(defaultService.image,'patzer-fork:local');
assert.equal(defaultService.labels['com.centurylinklabs.watchtower.enable'],'false');
assert.equal(defaultService.environment.TRUST_PROXY,'false');
assert.equal(defaultService.environment.COOKIE_SECURE,'false');
for(const key of keys)absent(defaultService.environment,key);
const fixture={
 STOCKFISH_SHARED_BUDGET_DB:'/app/data/fixture-budget.db',
 STOCKFISH_MAX_PROCESSES:'3',STOCKFISH_MAX_THREADS:'4',STOCKFISH_MAX_HASH_MB:'192',
 STOCKFISH_REQUIRED_CGROUP:'/fixture.slice',STOCKFISH_MAX_CGROUP_MEMORY_MB:'1024',
 STOCKFISH_MAX_ADDRESS_SPACE_MB:'512',TRUST_PROXY:'true',COOKIE_SECURE:'true'
};
const configured=config(fixture);
for(const [key,value] of Object.entries(fixture))assert.equal(configured.environment[key],value,key+' is not forwarded');
assert.equal(configured.environment.ENGINE_BACKEND,'local');
assert.equal(configured.image,'patzer-fork:local');
assert.equal(configured.labels['com.centurylinklabs.watchtower.enable'],'false');
// Empty explicitly supplied values are not silently converted to defaults.
const invalid=config({STOCKFISH_SHARED_BUDGET_DB:'',STOCKFISH_MAX_PROCESSES:''});
assert.equal(invalid.environment.STOCKFISH_SHARED_BUDGET_DB,'');
assert.equal(invalid.environment.STOCKFISH_MAX_PROCESSES,'');
console.log('PASS: Compose default omission, explicit native budget configuration, invalid empty preservation, proxy and fork contract (render only)');
