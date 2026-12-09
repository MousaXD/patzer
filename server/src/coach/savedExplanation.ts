import { momentEvidence } from './claims.js';
import type { AnalyzedMove, Language } from '../types.js';

// Deliberately describe the stored verdict as an estimate at its recorded
// depth. A legal PV is an example, not proof of optimality or forced mate.
const phrases = {
  en: { recorded:'Saved engine classification', depth:'depth', played:'Played', alternative:'Recorded engine alternative', line:'Legal example line (not forced)', mate:'The opponent has an immediate checkmate', uncertainty:'The saved scores alone do not establish a specific tactical cause.', unknown:'Player side is not identified.' },
  de: { recorded:'Gespeicherte Engine-Klassifikation', depth:'Tiefe', played:'Gespielt', alternative:'Gespeicherte Engine-Alternative', line:'Legale Beispielvariante (nicht erzwungen)', mate:'Der Gegner kann sofort mattsetzen', uncertainty:'Die gespeicherten Bewertungen allein belegen keine konkrete taktische Ursache.', unknown:'Die Spielerseite ist nicht bekannt.' },
  es: { recorded:'Clasificación guardada del motor', depth:'profundidad', played:'Jugada', alternative:'Alternativa guardada del motor', line:'Variante legal de ejemplo (no forzada)', mate:'El rival puede dar mate inmediatamente', uncertainty:'Las evaluaciones guardadas por sí solas no demuestran una causa táctica concreta.', unknown:'No se conoce el color del jugador.' },
  bg: { recorded:'Запазена оценка на двигателя', depth:'дълбочина', played:'Изигран ход', alternative:'Запазена алтернатива на двигателя', line:'Допустим примерен вариант (не е форсиран)', mate:'Противникът може веднага да матира', uncertainty:'Само запазените оценки не доказват конкретна тактическа причина.', unknown:'Цветът на играча не е известен.' },
  ru: { recorded:'Сохранённая классификация движка', depth:'глубина', played:'Сыграно', alternative:'Сохранённая альтернатива движка', line:'Допустимый пример варианта (не форсированный)', mate:'Соперник может сразу поставить мат', uncertainty:'Сохранённые оценки сами по себе не доказывают конкретную тактическую причину.', unknown:'Цвет игрока неизвестен.' },
} satisfies Record<Language,Record<string,string>>;

const scorePhrases: Record<Language,{white:string;black:string;score:string;conflict:string;matePlayed:string;unknown:string}>={
  en:{white:'White',black:'Black',score:'Saved White-perspective estimate',conflict:'The stored root recommendation matches the played move, but its resulting-position evaluation disagrees. Do not treat the root line as confirmation of the verdict.',matePlayed:'The played move is checkmate.',unknown:'not measured'},
  de:{white:'Weiß',black:'Schwarz',score:'Gespeicherte Bewertung aus weißer Sicht',conflict:'Die gespeicherte Empfehlung entspricht dem gespielten Zug, aber die Bewertung der Folgestellung widerspricht ihr. Die Variante bestätigt das Urteil nicht.',matePlayed:'Der gespielte Zug setzt matt.',unknown:'nicht gemessen'},
  es:{white:'Blancas',black:'Negras',score:'Evaluación guardada desde el punto de vista de las blancas',conflict:'La recomendación guardada coincide con la jugada, pero la evaluación de la posición resultante discrepa. La variante no confirma el veredicto.',matePlayed:'La jugada da jaque mate.',unknown:'sin medición'},
  bg:{white:'Бели',black:'Черни',score:'Запазена оценка от гледната точка на белите',conflict:'Запазената препоръка съвпада с хода, но оценката на получената позиция противоречи. Вариантът не потвърждава оценката.',matePlayed:'Изиграният ход е мат.',unknown:'няма измерване'},
  ru:{white:'Белые',black:'Чёрные',score:'Сохранённая оценка с точки зрения белых',conflict:'Сохранённая рекомендация совпадает с ходом, но оценка получившейся позиции противоречит ей. Вариант не подтверждает оценку хода.',matePlayed:'Сыгранный ход ставит мат.',unknown:'нет оценки'},
};

/** Caller must admit the entire saved trajectory before using this helper.
 * No live engine, private notes, client-provided scores or model invocation. */
export function savedExplanation(move: AnalyzedMove, depth: number, playerColor: 'white'|'black'|null, lang: Language) {
  const evidence = momentEvidence(move.fen_before,move.san,move.best_move_san,move.best_pv);
  if(evidence.status!=='verified') return null;
  const p=phrases[lang]??phrases.en;
  const q=scorePhrases[lang]??scorePhrases.en;
  // Reply witnesses replay [played, reply], not just the reply.
  const mate=evidence.claims.find(c=>c.evidence_type==='reply_mate_in_one'&&c.proof_status==='verified')?.verified_line_san[1];
  const pv=evidence.claims.find(c=>c.evidence_type==='legal_variation')?.verified_line_san;
  const score=(cp:number|null,mate:number|null)=>{
    if(mate!==null&&mate!==0&&Number.isSafeInteger(mate)&&cp===(mate>0?10000-10*mate:-10000-10*mate))return `${mate>0?'+':'−'}M${Math.abs(mate)}`;
    if(cp===null||!Number.isFinite(cp)||Math.abs(cp)>=9000)return q.unknown;
    return `${cp>0?'+':''}${(cp/100).toFixed(2)}`;
  };
  const conflict=evidence.legal_best_san===move.san&&['inaccuracy','mistake','blunder','miss'].includes(move.classification);
  const lines=[`${p.played}: ${evidence.actor==='white'?q.white:q.black} ${move.san}.`,`${p.recorded} (${p.depth} ${depth}): ${move.classification}.`,`${q.score}: ${score(move.eval_before_cp,move.mate_before)} → ${score(move.eval_after_cp,move.mate_after)}.`];
  if(playerColor===null)lines.push(p.unknown);
  if(evidence.legal_best_san && evidence.legal_best_san!==move.san)lines.push(`${p.alternative}: ${evidence.legal_best_san}.`);
  if(conflict)lines.push(q.conflict);
  else if(pv?.length)lines.push(`${p.line}: ${pv.join(' ')}.`);
  if(mate)lines.push(`${p.mate}: ${mate}.`);
  else if(evidence.claims.some(c=>c.evidence_type==='checkmate'&&c.proof_status==='verified'))lines.push(q.matePlayed);
  else lines.push(p.uncertainty);
  return {text:lines.join('\n\n'),actor:evidence.actor,player_color:playerColor,source:'saved_evidence' as const};
}
