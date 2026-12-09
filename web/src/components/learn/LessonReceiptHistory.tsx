import {useEffect,useRef,useState} from 'react';
import {useTranslation} from 'react-i18next';
import {api} from '../../api';
import {useAuth} from '../../state/auth';
import type {LessonScope} from '../../learn/lessonRecovery';

type Receipt={operation_id:string;revision:number;step:number;flawed:number;best_stars:number;stars_gained:number;verification:'self_reported';recorded_at:string};
function validReceiptTime(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return false;
  const date=new Date(value.replace(' ','T')+'Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19).replace('T',' ')===value;
}
function validReceipt(value:unknown):value is Receipt{
  if(!value||typeof value!=='object')return false;
  const r=value as Record<string,unknown>;
  const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
  return typeof r.operation_id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.operation_id)&&
    integer(r.revision,1,Number.MAX_SAFE_INTEGER)&&integer(r.step,0,60)&&integer(r.flawed,0,r.step as number)&&
    integer(r.best_stars,0,3)&&integer(r.stars_gained,0,r.best_stars as number)&&r.verification==='self_reported'&&
    validReceiptTime(r.recorded_at);
}

/** A read-only history view, separate from the current save queue. */
export default function LessonReceiptHistory({scope}:{scope:LessonScope}){
  const {t}=useTranslation();
  const {sessionEpoch}=useAuth();
  const [state,setState]=useState<'idle'|'loading'|'ready'|'error'>('idle');
  const [receipts,setReceipts]=useState<Receipt[]>([]);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>{setState('idle');setReceipts([]);return()=>{active.current?.abort();active.current=null;};},[sessionEpoch,scope.owner,scope.incarnation,scope.lesson]);
  const sameOwner=()=>{const current=useAuth.getState(),u=current.user;return current.sessionEpoch===sessionEpoch&&u?.id===scope.owner&&u.created_at===scope.incarnation;};
  async function check(){
    if(active.current||!sameOwner())return;
    const ac=new AbortController();active.current=ac;setState('loading');setReceipts([]);
    try{
      const query=new URLSearchParams({owner_id:String(scope.owner),account_created_at:scope.incarnation,lesson_id:scope.lesson});
      const data=await api.get<{receipts:unknown[]}>('/api/learn/receipt-history?'+query,{signal:ac.signal});
      if(ac.signal.aborted||!sameOwner())return;
      const receipts=data?.receipts;
      if(!Array.isArray(receipts)||receipts.length>20||!receipts.every(validReceipt))throw Error('invalid_receipt');
      if(new Set(receipts.map(r=>r.operation_id)).size!==receipts.length||receipts.some((r,i)=>i>0&&r.revision>=receipts[i-1]!.revision))throw Error('invalid_receipt');
      setReceipts(receipts);setState('ready');
    }catch{if(!ac.signal.aborted&&sameOwner())setState('error');}
    finally{if(active.current===ac)active.current=null;}
  }
  if(!sameOwner())return null;
  return <section className="mx-auto mb-3 w-full max-w-[980px] space-y-2 text-sm" aria-label={t('learn.receiptHistoryTitle',{defaultValue:'Committed lesson saves (up to 20)'})}>
    <button type="button" className="btn-secondary min-h-11" disabled={state==='loading'} onClick={()=>void check()}>{state==='loading'?t('common.loading'):t('learn.receiptHistoryCheck',{defaultValue:'Check saved lesson history (read only)'})}</button>
    {state==='error'&&<p role="alert">{t('train.puzzles.receiptHistoryError',{defaultValue:'Saved attempts could not be checked. No attempts were sent or changed.'})}</p>}
    {state==='ready'&&<div className="card space-y-2 p-3">
      <p className="font-semibold">{t('learn.receiptHistoryTitle',{defaultValue:'Committed lesson saves (up to 20)'})}</p>
      <p>{t('train.puzzles.receiptHistoryExplain',{defaultValue:'These are existing server records, not new results. Older or unconfirmed requests may not appear.'})}</p>
      {!receipts.length?<p role="status">{t('learn.receiptHistoryEmpty',{defaultValue:'No committed saves for this lesson in the history window.'})}</p>:<ul className="space-y-2">{receipts.map(r=><li key={r.operation_id} className="border-t border-chesscom-200 pt-2 dark:border-chesscom-700">
        <p>{r.recorded_at} UTC · {t('learn.receiptHistoryRevision',{defaultValue:'Revision {{revision}} · saved step {{step}} · steps with mistakes {{flawed}}',revision:r.revision,step:r.step,flawed:r.flawed})}</p>
        <p>{t('learn.receiptHistoryStars',{defaultValue:'Best stars at save: {{best}} · stars added then: {{gain}}',best:r.best_stars,gain:r.stars_gained})} · {t('train.puzzles.receiptSelfReported',{defaultValue:'Self-reported'})}</p>
      </li>)}</ul>}
    </div>}
  </section>;
}
