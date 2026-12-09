import { moveActor } from '../chess/moveActor.js';
import type { AnalysisResult, AnalyzedMove, GamePhase, Language, Audience } from '../types.js';
import { savedExplanation } from './savedExplanation.js';
import { REVIEW_PROSE_VERSION, type GameReview, type ProgressEvent } from './review.js';

/** Local-only, evidence-bound report for imported games whose owner never
 * selected a playing color. No user side, opponent, skill, or model is inferred. */
const WORDS = {
  en: {
    white: 'White', black: 'Black', unknown: 'Player side is not identified.',
    score: (side:string, count:number, score:string) => `${side}: ${score} across ${count} eligible decisions.`,
    missing: 'accuracy unavailable',
    summary: (plies:number) => `This local report describes both sides of the ${plies}-ply saved game using recorded engine evaluations.`,
    skill: 'No personal skill assessment is possible until a player side is identified.',
    phase: (name:string, first:number, last:number, detail:string) => `${name} (plies ${first}–${last}): ${detail}`,
    phases: 'By game phase:',
    phaseNames: { opening:'Opening', middlegame:'Middlegame', endgame:'Endgame' },
    opening: 'Recorded opening name; this alone does not establish the quality of play.',
    moment: (side:string, san:string) => `${side}: ${san}`,
    unavailable: 'The saved position does not support an independently verified move explanation.',
  },
  bg: {
    white: 'Белите', black: 'Черните', unknown: 'Не е известна страната на играча.',
    score: (side:string, count:number, score:string) => `${side}: ${score} за ${count} хода с право на избор.`,
    missing: 'няма измерена точност',
    summary: (plies:number) => `Този местен доклад описва двете страни в запазената партия от ${plies} полухода въз основа на оценки от движка.`,
    skill: 'Без посочена страна на играча не е възможна лична оценка на уменията.',
    phase: (name:string, first:number, last:number, detail:string) => `${name} (полуходове ${first}–${last}): ${detail}`,
    phases: 'По фази на партията:',
    phaseNames: { opening:'Дебют', middlegame:'Мителшпил', endgame:'Ендшпил' },
    opening: 'Запазено име на дебют; само то не доказва качеството на играта.',
    moment: (side:string, san:string) => `${side}: ${san}`,
    unavailable: 'Запазената позиция не позволява независимо проверено обяснение на хода.',
  },
  de: {
    white: 'Weiß', black: 'Schwarz', unknown: 'Die Spielerseite ist nicht bekannt.',
    score: (side:string, count:number, score:string) => `${side}: ${score} aus ${count} wählbaren Zügen.`,
    missing: 'Genauigkeit nicht verfügbar',
    summary: (plies:number) => `Dieser lokale Bericht beschreibt beide Seiten der gespeicherten Partie mit ${plies} Halbzügen anhand der Engine-Bewertungen.`,
    skill: 'Ohne bekannte Spielerseite ist keine persönliche Spielstärkebewertung möglich.',
    phase: (name:string, first:number, last:number, detail:string) => `${name} (Halbzüge ${first}–${last}): ${detail}`,
    phases: 'Nach Spielphase:',
    phaseNames: { opening:'Eröffnung', middlegame:'Mittelspiel', endgame:'Endspiel' },
    opening: 'Gespeicherter Eröffnungsname; er allein belegt keine Spielqualität.',
    moment: (side:string, san:string) => `${side}: ${san}`,
    unavailable: 'Die gespeicherte Stellung ermöglicht keine unabhängig verifizierte Zugerklärung.',
  },
  es: {
    white: 'Blancas', black: 'Negras', unknown: 'No se ha identificado el color del jugador.',
    score: (side:string, count:number, score:string) => `${side}: ${score} en ${count} decisiones elegibles.`,
    missing: 'precisión no disponible',
    summary: (plies:number) => `Este informe local describe ambos bandos de la partida guardada de ${plies} medias jugadas según las evaluaciones del motor.`,
    skill: 'Sin identificar el color del jugador no es posible una evaluación personal de nivel.',
    phase: (name:string, first:number, last:number, detail:string) => `${name} (medias jugadas ${first}–${last}): ${detail}`,
    phases: 'Por fase de la partida:',
    phaseNames: { opening:'Apertura', middlegame:'Medio juego', endgame:'Final' },
    opening: 'Nombre de apertura guardado; por sí solo no demuestra la calidad del juego.',
    moment: (side:string, san:string) => `${side}: ${san}`,
    unavailable: 'La posición guardada no permite verificar de manera independiente la explicación de la jugada.',
  },
  ru: {
    white: 'Белые', black: 'Чёрные', unknown: 'Сторона игрока неизвестна.',
    score: (side:string, count:number, score:string) => `${side}: ${score} на ${count} ходах с выбором.`,
    missing: 'точность недоступна',
    summary: (plies:number) => `Этот локальный отчёт описывает обе стороны сохранённой партии из ${plies} полуходов по оценкам движка.`,
    skill: 'Без установленного цвета игрока нельзя оценивать личный уровень игры.',
    phase: (name:string, first:number, last:number, detail:string) => `${name} (полуходы ${first}–${last}): ${detail}`,
    phases: 'По этапам партии:',
    phaseNames: { opening:'Дебют', middlegame:'Миттельшпиль', endgame:'Эндшпиль' },
    opening: 'Сохранённое название дебюта само по себе не доказывает качество игры.',
    moment: (side:string, san:string) => `${side}: ${san}`,
    unavailable: 'Сохранённая позиция не позволяет независимо проверить объяснение хода.',
  },
} satisfies Record<Language, {
  white:string; black:string; unknown:string;
  score:(side:string,count:number,score:string)=>string; missing:string;
  summary:(plies:number)=>string; skill:string;
  phase:(name:string,first:number,last:number,detail:string)=>string;
  phases:string; phaseNames:Record<GamePhase,string>;
  opening:string; moment:(side:string,san:string)=>string; unavailable:string;
}>;

type Args = {
  analysis: AnalysisResult;
  language: Language;
  audience: Audience;
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void | Promise<void>;
};

export async function buildNeutralGameReview(args: Args): Promise<GameReview> {
  const { analysis, language, signal } = args;
  const words = WORDS[language] ?? WORDS.en;
  const moves = analysis.moves;
  const validAllScores = moves.every(m => Number.isFinite(m.eval_before_cp) && Number.isFinite(m.eval_after_cp));
  const eligible = (slice: readonly AnalyzedMove[], side: 'white'|'black') =>
    slice.filter(m => moveActor(m.fen_before) === side && m.classification !== 'book' && m.classification !== 'forced').length;
  const stats = (slice: readonly AnalyzedMove[], white:number, black:number) =>
    (['white','black'] as const).map(side => {
      const count = eligible(slice, side);
      const score = validAllScores && count
        ? `${(side === 'white' ? white : black).toFixed(1)}%`
        : words.missing;
      return words.score(words[side], count, score);
    }).join(' ');

  const split = analysis.phase_split;
  const phaseKeys = (['opening','middlegame','endgame'] as const).filter(k => split?.[k] != null);
  const total = 2 + phaseKeys.length + analysis.key_moments.length;
  let done = 0;
  const progress = async (step: ProgressEvent['step'], index?: number) => {
    signal?.throwIfAborted();
    done++;
    await args.onProgress?.({ step, done, total, ...(index === undefined ? {} : { index }) } as ProgressEvent);
    signal?.throwIfAborted();
  };
  await progress('opening');

  const phaseLines: string[] = [];
  for (const name of phaseKeys) {
    const phase = split![name]!;
    const slice = moves.filter(m => m.ply >= phase.from_ply && m.ply <= phase.to_ply);
    phaseLines.push(words.phase(words.phaseNames[name], phase.from_ply, phase.to_ply,
      stats(slice, phase.accuracy_white, phase.accuracy_black)));
    await progress(`phase:${name}`);
  }

  const key_moments: GameReview['key_moments'] = [];
  for (const [index, moment] of analysis.key_moments.entries()) {
    const move = moves.find(m => m.ply === moment.ply && m.fen_before === moment.fen_before && m.san === moment.san);
    const actor = move ? moveActor(move.fen_before) : null;
    const verified = move && actor === moment.side
      ? savedExplanation(move, analysis.depth, null, language) : null;
    key_moments.push({
      ...moment, by_user: null,
      title: words.moment(actor === 'white' ? words.white : actor === 'black' ? words.black : words.unknown, moment.san),
      prose: verified?.text ?? words.unavailable,
    });
    await progress('moment', index);
  }

  const summary = [words.unknown, words.summary(moves.length),
    stats(moves, analysis.accuracy_white, analysis.accuracy_black),
    ...(phaseLines.length ? [words.phases, ...phaseLines] : [])].join('\n\n');
  await progress('summary');
  return {
    version: REVIEW_PROSE_VERSION,
    generation_mode: 'local', perspective: 'neutral', language,
    audience: args.audience,
    opening: analysis.opening_eco && analysis.opening_name
      ? { eco: analysis.opening_eco, name: analysis.opening_name, prose: words.opening } : null,
    summary, skill_assessment: words.skill,
    // Phase accuracy belongs to White and Black; a single "your accuracy"
    // tile would assign one of them to the account without evidence.
    phases: { opening: null, middlegame: null, endgame: null },
    key_moments,
  };
}
