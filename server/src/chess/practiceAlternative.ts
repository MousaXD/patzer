import {createHmac,timingSafeEqual} from 'node:crypto';
import {config} from '../config.js';

export type AlternativeKind='terminal_mate'|'terminal_draw'|'engine_estimate';
export interface AlternativeEvidence {
  kind:AlternativeKind;
  owner_id:number;
  game_id:number;
  ply:number;
  operation_id:string;
  source_digest:string;
  study_day:string;
  study_calendar_revision:number|null;
  line:string[];
  /** The board after the actual checked line, not the saved engine PV. */
  result_fen?:string;
  depth:number|null;
  // Mover-perspective scores; a depth-limited comparison is an estimate,
  // never proof of equal minimax value or completing the canonical line.
  expected_cp:number|null;
  alternate_cp:number|null;
  expected_mate:number|null;
  alternate_mate:number|null;
}
const signature=(payload:string)=>createHmac('sha256',config.sessionSecret).update('patzer-practice-alternative-v2\0').update(payload).digest('hex');
export function signAlternative(evidence:AlternativeEvidence):string {
  const body=Buffer.from(JSON.stringify(evidence)).toString('base64url');
  return body+'.'+signature(body);
}
export function readAlternative(token:string):AlternativeEvidence|null {
  if(token.length>4096)return null;
  const parts=token.split('.');if(parts.length!==2)return null;
  const [body,mac]=parts as [string,string];
  if(!/^[A-Za-z0-9_-]+$/.test(body)||!/^([a-f0-9]{64})$/.test(mac))return null;
  if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(body),'hex')))return null;
  try{return JSON.parse(Buffer.from(body,'base64url').toString('utf8')) as AlternativeEvidence;}catch{return null;}
}
