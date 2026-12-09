// Explicit bounded maintenance. Never invoked automatically on startup or
// by a REST/MCP read. Use the same installation session secret as workers.
import {existsSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
const path=process.env.DB_PATH;
const args=process.argv.slice(2);
if(!path||!isAbsolute(path)||!existsSync(path)||!statSync(path).isFile()||
  args.length>2||args.some(v=>!/^\d+$/.test(v)))throw Error('Specify existing DB_PATH and optional after-id and limit (1..100)');
const after=Number(args[0]??0),limit=Number(args[1]??50);
if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid batch');
const {db}=await import('../server/src/db.ts');
try{
  const {materializeOpeningPrefixBatch}=await import('../server/src/chess/openingExposure.ts');
  console.log(JSON.stringify(materializeOpeningPrefixBatch(db,after,limit)));
}finally{db.close();}
