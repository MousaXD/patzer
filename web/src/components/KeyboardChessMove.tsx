import { useEffect, useId, useState, type FormEvent } from 'react';
import { Chess } from 'chess.js';
import { useTranslation } from 'react-i18next';

/** Keyboard alternative to dragging pieces. The submitted notation is parsed
 * on the visible board and goes through the very same move handler as a drag. */
export default function KeyboardChessMove({fen,enabled,onMove,queue=false}:{fen:string;enabled:boolean;onMove:(uci:string)=>void;queue?:boolean}) {
  const {t}=useTranslation();
  const id=useId();
  const [entry,setEntry]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{setEntry('');setError('');},[fen]);

  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(!enabled)return;
    const notation=entry.trim();
    let move;
    try {
      const board=new Chess(fen);
      if(/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(notation)) {
        const lower=notation.toLowerCase();
        move=board.move({from:lower.slice(0,2),to:lower.slice(2,4),promotion:lower.slice(4)||undefined});
      } else move=board.move(notation);
    } catch {
      setError(t('train.keyboard.invalid',{defaultValue:'Enter a legal move from the current position, for example Nf3 or g1f3.'}));
      return;
    }
    setEntry('');
    setError('');
    onMove(move.lan);
  }

  return <form className="mt-3 space-y-1.5 rounded-lg border border-chesscom-200 p-3 dark:border-chesscom-700" onSubmit={submit}>
    <label htmlFor={id} className="block text-xs font-semibold text-chesscom-700 dark:text-chesscom-200">
      {queue?t('play.keyboard.queueLabel',{defaultValue:'Queue a premove with your keyboard'}):
        t('train.keyboard.label',{defaultValue:'Play a move with your keyboard'})}
    </label>
    <p className="text-xs text-chesscom-500" id={id+'-help'}>
      {queue
        ?t('play.keyboard.queueHelp',{defaultValue:'The opponent is on move. Your legal move will be queued, not sent until your turn; cancel queued moves with Esc.'})
        :t('train.keyboard.help',{defaultValue:'Enter chess notation (Nf3) or from/to squares (g1f3). Promotions may end in q, r, b or n.'})}
    </p>
    <div className="flex gap-2">
      <input id={id} aria-describedby={id+'-help'+(error?' '+id+'-error':'')} aria-invalid={!!error}
        value={entry} onChange={e=>{setEntry(e.target.value);if(error)setError('');}}
        disabled={!enabled} autoComplete="off" spellCheck={false} inputMode="text"
        className="min-h-11 min-w-0 flex-1 rounded-md border border-chesscom-300 bg-white px-3 text-base text-chesscom-900 disabled:opacity-60 dark:border-chesscom-600 dark:bg-chesscom-900 dark:text-chesscom-100"
        placeholder="Nf3 or g1f3" />
      <button type="submit" className="btn-secondary min-h-11 shrink-0 text-sm" disabled={!enabled||!entry.trim()}>
        {queue?t('play.keyboard.queue',{defaultValue:'Queue premove'}):t('train.keyboard.play',{defaultValue:'Play move'})}
      </button>
    </div>
    {error&&<p id={id+'-error'} role="alert" className="text-xs text-move-mistake">{error}</p>}
  </form>;
}
