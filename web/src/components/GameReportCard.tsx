// Game Report card — post-game summary. v5 layout follows chess.com's order:
//   [donut row + Elo pill] → [classification breakdown table] → [phase tiles].
// Skill-band labels appear under each accuracy donut. The active player's
// column wears a gold left border instead of a full-background inversion
// (chess.com's subtle "highlighted player" treatment).

import { Trophy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import AccuracyDonut from './AccuracyDonut';
import { CLASS_STYLE } from '../lib/classification';
import ClassificationIcon from './ClassificationIcon';
import type { AnalyzedMove, Classification, PhaseSplit } from '../types';
import { reviewAccuracyCoverage } from './review/accuracyCoverage';
import { moveActorFromFen } from './review/moveHistoryModel';

interface Props {
  whiteName: string;
  blackName: string;
  accuracyW: number;
  accuracyB: number;
  eloW: number | null;
  eloB: number | null;
  perfW: number | null;
  perfB: number | null;
  moves: AnalyzedMove[];
  phaseSplit?: PhaseSplit | null;
  userColor?: 'white' | 'black' | null;
  /** Clicking a count picks those moves (the move list then walks them). */
  onPick?: (pick: MovePick) => void;
  picked?: MovePick | null;
}

/** A category of moves picked in the table: one side's, or both sides'. */
export interface MovePick { classification: Classification; side: 'white' | 'black' | 'both' }

export default function GameReportCard({
  whiteName, blackName, accuracyW, accuracyB,
  eloW, eloB, perfW, perfB, moves, phaseSplit, userColor, onPick, picked,
}: Props) {
  const { t } = useTranslation();
  const measuredW=reviewAccuracyCoverage(moves,'white');
  const measuredB=reviewAccuracyCoverage(moves,'black');
  const w = countByCls(moves, 'white');
  const b = countByCls(moves, 'black');
  const isPicked = (c: Classification, side: MovePick['side']) => picked?.classification === c && picked.side === side;
  const cell = (c: Classification, side: 'white' | 'black', n: number) => {
    const base = 'mx-auto flex h-11 w-11 items-center justify-center rounded-md font-mono tabular-nums';
    if (n === 0 || !onPick) return <span className={`${base} ${n > 0 ? '' : 'opacity-30'}`}>{n}</span>;
    const label = t('review.pickCountLabel', {
      classification: t(`classification.${CLASS_STYLE[c].labelKey}`),
      side: t(`review.${side}`),
      count: n,
    });
    return (
      <button
        type="button"
        onClick={() => onPick({ classification: c, side })}
        title={label}
        aria-label={label}
        className={`${base} cursor-pointer underline decoration-dotted underline-offset-4 transition-colors hover:bg-gold-500/15 ${isPicked(c, side) ? 'bg-gold-500/25 font-bold ring-1 ring-gold-500/60' : ''}`}
      >
        {n}
      </button>
    );
  };

  return (
    <div className="card overflow-hidden" data-review-report-summary>
      <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 sm:p-5">
        <PlayerColumn name={whiteName} accuracy={measuredW.available?accuracyW:null} elo={measuredW.available?eloW:null} perf={measuredW.available?perfW:null} coverage={measuredW} side="white" highlighted={userColor === 'white'} />
        <PlayerColumn name={blackName} accuracy={measuredB.available?accuracyB:null} elo={measuredB.available?eloB:null} perf={measuredB.available?perfB:null} coverage={measuredB} side="black" highlighted={userColor === 'black'} />
      </div>

      <div className="grid grid-cols-[1fr_3rem_3rem] items-center gap-2 border-t border-chesscom-200 bg-chesscom-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500 dark:border-chesscom-700 dark:bg-chesscom-900/50">
        <span>{t('review.moves', { defaultValue: 'Move' })}</span>
        <span className="text-center">{t('review.sideShort.white', { defaultValue: 'W' })}</span>
        <span className="text-center">{t('review.sideShort.black', { defaultValue: 'B' })}</span>
      </div>
      {([...Object.keys(CLASS_STYLE)] as Classification[])
        .sort((a, b) => CLASS_STYLE[a].order - CLASS_STYLE[b].order)
        .map((c) => {
          const wc = w[c] ?? 0;
          const bc = b[c] ?? 0;
          if (wc === 0 && bc === 0) return null;
          const s = CLASS_STYLE[c];
          return (
            <div key={c} className="grid grid-cols-[1fr_3rem_3rem] items-center gap-2 border-b border-chesscom-100 px-4 py-1 text-sm last:border-b-0 dark:border-chesscom-800">
              <button
                type="button"
                disabled={!onPick}
                onClick={() => onPick?.({ classification: c, side: 'both' })}
                className={`-mx-1 flex min-h-11 min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left ${onPick ? 'cursor-pointer hover:bg-chesscom-100 dark:hover:bg-chesscom-800' : ''} ${isPicked(c, 'both') ? 'bg-gold-500/20' : ''}`}
              >
                <ClassificationIcon classification={c} size={24} />
                <span className="min-w-0 truncate">{t(`classification.${s.labelKey}`)}</span>
              </button>
              {cell(c, 'white', wc)}
              {cell(c, 'black', bc)}
            </div>
          );
        })}

      {phaseSplit && (phaseSplit.opening || phaseSplit.middlegame || phaseSplit.endgame) && (
        <div className="border-t border-chesscom-200 bg-chesscom-50 px-4 py-3 text-xs dark:border-chesscom-700 dark:bg-chesscom-900/40">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{t('review.phases', { defaultValue: 'Phases' })}</div>
          <div className="grid grid-cols-3 gap-2">
            <PhaseTile label={t('review.opening', { defaultValue: 'Opening' })} phase={phaseSplit.opening} userColor={userColor} moves={moves} />
            <PhaseTile label={t('review.middlegame', { defaultValue: 'Middlegame' })} phase={phaseSplit.middlegame} userColor={userColor} moves={moves} />
            <PhaseTile label={t('review.endgame', { defaultValue: 'Endgame' })} phase={phaseSplit.endgame} userColor={userColor} moves={moves} />
          </div>
        </div>
      )}
    </div>
  );
}

function PlayerColumn({ name, accuracy, elo, perf, side, highlighted, coverage }: { name: string; accuracy: number|null; coverage: ReturnType<typeof reviewAccuracyCoverage>; elo: number | null; perf: number | null; side: 'white' | 'black'; highlighted?: boolean }) {
  const { t } = useTranslation();
  const sideDot = side === 'white' ? 'bg-white border border-chesscom-300' : 'bg-chesscom-900';
  // Gold left border for highlighted player — chess.com's subtle indicator.
  return (
    <div className={`rounded-md border bg-white p-3 dark:bg-chesscom-800 ${highlighted ? 'border-l-4 border-gold-500 border-y-chesscom-200 border-r-chesscom-200 dark:border-y-chesscom-700 dark:border-r-chesscom-700' : 'border-chesscom-200 dark:border-chesscom-700'}`}>
      <div className="flex items-center gap-2">
        <span className={`h-3 w-3 rounded-full ${sideDot}`} />
        <span className="truncate text-xs font-semibold uppercase tracking-wide text-chesscom-500">{side === 'white' ? t('review.white') : t('review.black')}</span>
      </div>
      <div className="mt-1 truncate text-sm font-semibold">{name}</div>
      <div className="mt-3 flex flex-col items-center gap-3">
        <AccuracyDonut value={accuracy} size={96} showBand />
        <span className="text-xs text-chesscom-500">{t('review.accuracyCoverage',{defaultValue:'{{eligible}} of {{plies}} moves eligible',eligible:coverage.eligible,plies:coverage.plies})}</span>
        <div className="flex flex-col gap-1 text-xs">
          {elo != null && (
            <div className="flex items-center gap-1 text-chesscom-500">
              <Trophy className="h-3 w-3" />
              <span>{t('review.estRating')}</span>
              <span className="ml-auto rounded-sm bg-chesscom-100 px-1.5 py-0.5 font-mono font-bold tabular-nums text-chesscom-900 dark:bg-chesscom-700 dark:text-white">{elo}</span>
            </div>
          )}
          {perf != null && perf !== elo && (
            <div className="flex items-center gap-1 text-chesscom-500">
              <span>{t('review.performance')}</span>
              <span className="ml-auto rounded-sm bg-chesscom-100 px-1.5 py-0.5 font-mono font-bold tabular-nums text-chesscom-900 dark:bg-chesscom-700 dark:text-white">{perf}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PhaseTile({ label, phase, userColor, moves }: { label: string; moves:AnalyzedMove[]; phase: PhaseSplit['opening'] | PhaseSplit['middlegame'] | PhaseSplit['endgame']; userColor?: 'white' | 'black' | null }) {
  const { t } = useTranslation();
  if (!phase) {
    return (
      <div className="rounded-md bg-chesscom-100/50 p-2 text-center dark:bg-chesscom-800/50">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{label}</div>
        <div className="mt-1 font-mono text-sm text-chesscom-400">—</div>
      </div>
    );
  }
  const slice=moves.filter(m=>m.ply>=phase.from_ply&&m.ply<=phase.to_ply);
  const w=reviewAccuracyCoverage(slice,'white').available?phase.accuracy_white:null;
  const b=reviewAccuracyCoverage(slice,'black').available?phase.accuracy_black:null;
  const format=(v:number|null)=>v===null?'—':v.toFixed(1)+'%';
  if (!userColor) {
    return (
      <div className="rounded-md bg-white p-2 text-center shadow-soft dark:bg-chesscom-800">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{label}</div>
        <div className="mt-1 font-mono text-xs tabular-nums">{t('review.sideShort.white')}: {format(w)}</div>
        <div className="font-mono text-xs tabular-nums">{t('review.sideShort.black')}: {format(b)}</div>
      </div>
    );
  }
  const accUser = userColor === 'black' ? b : w;
  const accOther = userColor === 'black' ? w : b;
  return (
    <div className="rounded-md bg-white p-2 text-center shadow-soft dark:bg-chesscom-800">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-chesscom-500">{label}</div>
      <div className="mt-1 font-mono text-lg font-bold tabular-nums">{format(accUser)}</div>
      <div className="text-[11px] text-chesscom-400">vs {format(accOther)}</div>
    </div>
  );
}

export function countByCls(moves: AnalyzedMove[], side: 'white' | 'black'): Record<Classification, number> {
  const out = Object.fromEntries(Object.keys(CLASS_STYLE).map((k) => [k, 0])) as Record<Classification, number>;
  for (const m of moves) {
    if (moveActorFromFen(m.fen_before) !== side) continue;
    out[m.classification] = (out[m.classification] ?? 0) + 1;
  }
  return out;
}
