import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { parseCohort, type CohortFilter } from '../chess/insightsCohort.js';

export type PageFilter = CohortFilter & { result?: 'win'|'loss'|'draw' };
export interface GamePage { limit:number; filter:PageFilter; cursor:string|null }

export function parseGamePage(params:URLSearchParams):GamePage|null {
  const query=new URLSearchParams(params);
  for(const key of new Set(query.keys()))if(query.getAll(key).length!==1)return null;
  const raw=query.get('limit')??'20';
  if(!/^[1-9]\d{0,2}$/.test(raw)||Number(raw)>100)return null;
  const cursor=query.get('cursor');
  if(cursor!==null&&!/^[A-Za-z0-9_-]{5,100}\.[a-f0-9]{64}$/.test(cursor))return null;
  const result=query.get('result');
  if(result!==null&&!['win','loss','draw'].includes(result))return null;
  for(const key of ['limit','cursor','result'])query.delete(key);
  const filter=parseCohort(query);
  if(!filter)return null;
  return {limit:Number(raw),cursor,filter:{...filter,...(result===null?{}:{result:result as PageFilter['result']})}};
}
function signature(owner:number,filter:PageFilter,payload:string){
  // Bind the continuation to canonical filters and owner, but not the
  // page size. Every page still independently authorizes ownership.
  const keys=Object.keys(filter).sort() as (keyof PageFilter)[];
  return createHmac('sha256',config.sessionSecret).update('mcp-game-page-v1\0')
    .update(JSON.stringify([owner,keys.map(k=>[k,filter[k]]),payload])).digest('hex');
}
export function gamePageCursor(owner:number,filter:PageFilter,before:number){
  const payload=Buffer.from(JSON.stringify([1,before])).toString('base64url');
  return payload+'.'+signature(owner,filter,payload);
}
export function gamePageBefore(owner:number,filter:PageFilter,cursor:string):number|null {
  try{
    const [payload,mac]=cursor.split('.');
    if(!payload||!mac||!/^[a-f0-9]{64}$/.test(mac))return null;
    if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(owner,filter,payload),'hex')))return null;
    const bytes=Buffer.from(payload,'base64url');
    if(bytes.toString('base64url')!==payload)return null;
    const value:unknown=JSON.parse(bytes.toString('utf8'));
    return Array.isArray(value)&&value.length===2&&value[0]===1&&Number.isSafeInteger(value[1])&&value[1]>0?value[1]:null;
  }catch{return null;}
}
