import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Chessground } from 'chessground';
import type { Api as CgApi } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { Key, Color } from 'chessground/types';
import { Chess } from 'chess.js';
import { useTranslation } from 'react-i18next';

interface Props {
  fen: string;
  orientation?: 'white' | 'black';
  movable?: boolean;
  turnColor?: Color;
  onMove?: (uci: string) => void;
  lastMove?: [Key, Key];
  arrows?: { orig: Key; dest: Key; brush?: string }[];
  size?: number;
  /** Bump to force the board to re-sync to the current `fen` prop (e.g. after
   *  a rolled-back blunder warning, or after the server rejects a move). */
  resetKey?: number;
  /** Opt-in, client-only free analysis with legal moves by the side to move. */
  analysisMode?: boolean;
}

export type PieceLetter = 'q' | 'r' | 'b' | 'n';

function ChessBoardInner({
  fen, orientation = 'white', movable = false, turnColor, onMove,
  lastMove, arrows, size, resetKey, analysisMode = false,
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<CgApi | null>(null);
  const [promotion, setPromotion] = useState<{ from: string; to: string; color: 'white' | 'black' } | null>(null);
  // Only analysis moves are held pending; live play and premoves remain unchanged.
  const analysisMovePendingRef = useRef(false);

  // chessground's events.after closure is fixed at mount, so without these
  // refs `needsPromotion` would see the start FEN every move — a pawn pushing
  // to the 8th rank then looks like a non-promotion move, gets sent as a bare
  // 4-char UCI, and the server rejects it as illegal.
  const fenRef = useRef(fen);
  const onMoveRef = useRef(onMove);
  const turnColorRef = useRef(turnColor);
  const analysisModeRef = useRef(analysisMode);
  fenRef.current = fen;
  onMoveRef.current = onMove;
  turnColorRef.current = turnColor;
  analysisModeRef.current = analysisMode;

  // chessground caches the board's position on screen and only refreshes it on
  // window resize/scroll. Anything that moves the board *without* a resize
  // leaves that cache stale, and from then on every click is mapped to the
  // wrong square — the piece under the cursor never gets selected and the
  // board looks dead. Playing Black in a PvP game hit this every single time:
  // the board mounts while the opponent is still connecting (the "waiting for
  // them to come back" banner is on screen), the banner disappears the moment
  // they arrive, the board slides up by its height, and Black can't move a
  // piece for the rest of the game. A refresh "fixed" it, which is why it
  // looked like a flaky socket.
  const rectRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  function measure() {
    const r = ref.current!.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  function syncBounds() {
    if (!ref.current || !apiRef.current) return;
    const now = measure();
    const prev = rectRef.current;
    if (prev
      && Math.abs(prev.x - now.x) < 0.5 && Math.abs(prev.y - now.y) < 0.5
      && Math.abs(prev.w - now.w) < 0.5 && Math.abs(prev.h - now.h) < 0.5) return;
    rectRef.current = now;
    if (prev) apiRef.current.redrawAll();
  }

  // Chessground memoizes the board's screen rectangle. Connection, opponent,
  // and offer banners can disappear above an already-mounted board without
  // changing its width/height (so ResizeObserver never fires). Its cached top
  // can then be a full square out of date: tapping e2 selects empty e3 instead.
  // Invalidate the cheap bounds memo *before* Chessground handles a mouse or
  // touch start. Do not redrawAll here: it replaces the event target mid-click.
  function refreshInputBounds() {
    apiRef.current?.state.dom.bounds.clear();
  }

  function handleAfter(orig: Key, dest: Key) {
    if (analysisModeRef.current) {
      // Events are optimistic: never submit an old position or duplicate drop.
      if (analysisMovePendingRef.current || !onMoveRef.current
        || !legalDests(fenRef.current).get(orig)?.includes(dest)) {
        apiRef.current?.set({ fen: fenRef.current });
        return;
      }
    }
    if (needsPromotion(fenRef.current, orig, dest)) {
      // Show our picker instead of auto-promoting
      setPromotion({ from: orig, to: dest, color: analysisModeRef.current
        ? sideToMove(fenRef.current) : (turnColorRef.current ?? 'white') });
      // Don't call onMove yet — wait for piece pick
      return;
    }
    if (analysisModeRef.current) analysisMovePendingRef.current = true;
    onMoveRef.current?.(orig + dest);
  }

  // On a new analysis position (or rejected-move reset), permit the next drop.
  useEffect(() => {
    analysisMovePendingRef.current = false;
    setPromotion(null);
  }, [fen, resetKey]);

  // Mount chessground once
  useEffect(() => {
    if (!ref.current) return;
    const config: Config = {
      fen,
      orientation,
      turnColor: analysisMode ? sideToMove(fen) : turnColor,
      coordinates: true,
      // No slide animation. In a real game the 200ms tween is dead time: you
      // see the piece arrive later than the board already knows, and on a fast
      // time control that reads as lag. Pieces appear where they are.
      animation: { enabled: false, duration: 0 },
      highlight: { lastMove: true, check: true },
      movable: {
        ...(movable || analysisMode
          ? { color: analysisMode ? sideToMove(fen) : turnColor, free: false, dests: legalDests(fen), showDests: true }
          : { free: false }),
        // Must be installed regardless of `movable` at mount time — chessground
        // deep-merges `set()` calls, so if the board first mounts while it
        // isn't the player's turn (e.g. playing Black), `events` would
        // otherwise stay `{}` for the life of the board and every drop would
        // be silently swallowed (#3). Harmless when it isn't your turn:
        // chessground only fires `after` for moves it already permitted via
        // `movable.dests`/`movable.color`.
        events: { after: handleAfter },
      },
      // Premoves: chessground queues a move while it's the opponent's turn and
      // auto-plays it (firing `movable.events.after`) when the opponent's move
      // arrives via the next `set()`. Free win for blitz/bullet — the CSS
      // for premove-dest squares was already in place but the config wasn't.
      premovable: { enabled: !analysisMode, showDests: true, castle: true },
      drawable: { enabled: true, defaultSnapToValidMove: true },
    };
    apiRef.current = Chessground(ref.current, config);
    rectRef.current = measure();
    // Size changes (a collapsing sidebar, a phone rotating) don't reach
    // chessground on their own either — `syncBounds` is cheap, so just call it.
    const ro = new ResizeObserver(() => syncBounds());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      apiRef.current?.destroy();
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Compare by value: the page builds a fresh `lastMove`/`arrows` array every
  // render, and during a timed game it renders ten times a second for the
  // clock. Keyed on identity, every tick re-`set()` the board to the last
  // position the server confirmed — a piece you had just dropped jumped back
  // to its square until the server answered, a drag in progress was reset,
  // and drawn arrows vanished. On bullet that read as input lag.
  const lastMoveKey = lastMove ? lastMove.join('') : '';
  const arrowsKey = arrows ? arrows.map((a) => `${a.orig}${a.dest}${a.brush ?? ''}`).join(',') : '';
  const memoizedDests = useMemo(
    () => (movable || analysisMode ? legalDests(fen) : new Map<Key, Key[]>()),
    [fen, movable, analysisMode],
  );

  // Sync on prop changes (also when resetKey bumps — used to roll back illegal/cancelled moves)
  useEffect(() => {
    if (!apiRef.current) return;
    apiRef.current.set({
      fen,
      orientation,
      turnColor: analysisMode ? sideToMove(fen) : turnColor,
      lastMove,
      movable: {
        ...(movable || analysisMode
          ? { color: analysisMode ? sideToMove(fen) : turnColor, free: false, dests: memoizedDests, showDests: true }
          : { color: undefined, free: false, dests: memoizedDests, showDests: false }),
        events: { after: handleAfter },
      },
      premovable: { enabled: !analysisMode },
    });
    if (arrows && arrows.length) {
      apiRef.current.setShapes(arrows.map((a) => ({ orig: a.orig, dest: a.dest, brush: a.brush ?? 'green' })));
    } else {
      apiRef.current.setShapes([]);
    }
    syncBounds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, orientation, turnColor, lastMoveKey, movable, analysisMode, arrowsKey, resetKey, memoizedDests]);

  function pickPromotion(piece: PieceLetter) {
    if (!promotion) return;
    if (analysisModeRef.current) analysisMovePendingRef.current = true;
    onMove?.(promotion.from + promotion.to + piece);
    setPromotion(null);
  }
  function cancelPromotion() {
    if (!promotion) return;
    setPromotion(null);
    analysisMovePendingRef.current = false;
    // Chessground's optimistic move also clears destinations and toggles
    // its turn. Restore the complete input contract, not just the pieces.
    apiRef.current?.set({fen,turnColor:analysisMode?sideToMove(fen):turnColor,lastMove,
      movable:{color:analysisMode?sideToMove(fen):movable?turnColor:undefined,
        free:false,dests:memoizedDests,showDests:movable||analysisMode}});
    apiRef.current?.selectSquare(null);
  }

  const style: React.CSSProperties = size != null
    ? { width: size, height: size }
    : { width: '100%', aspectRatio: '1 / 1' };

  return (
    <div className="relative">
      <div
        ref={ref}
        tabIndex={-1}
        style={style}
        onMouseDownCapture={refreshInputBounds}
        onTouchStartCapture={refreshInputBounds}
      />
      {promotion && (
        <PromotionPicker
          color={promotion.color}
          square={promotion.to}
          orientation={orientation}
          onPick={pickPromotion}
          onCancel={cancelPromotion}
          returnFocusRef={ref}
        />
      )}
    </div>
  );
}

const ChessBoard = memo(ChessBoardInner);
export default ChessBoard;

export function PromotionPicker({ color, square, orientation, onPick, onCancel, returnFocusRef }:
  { color: 'white' | 'black'; square: string; orientation: 'white' | 'black'; onPick: (p: PieceLetter) => void; onCancel: () => void; returnFocusRef?: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const buttons = () => Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const focusFirst = () => buttons()[0]?.focus({ preventScroll: true });
    focusFirst();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRef.current();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const options = buttons();
        if (!options.length) return;
        const current = options.indexOf(document.activeElement as HTMLButtonElement);
        const next = current < 0 ? (e.shiftKey ? options.length - 1 : 0)
          : (current + (e.shiftKey ? -1 : 1) + options.length) % options.length;
        options[next]?.focus({ preventScroll: true });
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.contains(e.target)) focusFirst();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
      const active = document.activeElement;
      if (active === document.body || dialog.contains(active)) {
        const target = previous?.isConnected && previous !== document.body ? previous : returnFocusRef?.current;
        if (target?.isConnected) target.focus({ preventScroll: true });
      }
    };
  }, [returnFocusRef]);

  const file = square.charCodeAt(0) - 97;
  const rank = parseInt(square[1]!, 10) - 1;
  const flip = orientation === 'black';
  const colPct = (flip ? 7 - file : file) * 12.5;
  // rowPct = % from the board's top edge to the destination square's top edge.
  const rowPct = (flip ? rank : 7 - rank) * 12.5;
  // Place below when the destination is in the top half of the displayed board,
  // above when in the bottom half — keeps the picker on-screen either way.
  const placeAbove = rowPct >= 50;
  const alignRight = colPct >= 50;
  const posStyle: React.CSSProperties = {
    ...(placeAbove
      ? { bottom: `calc(${100 - rowPct}% + 6px)` }
      : { top: `calc(${rowPct + 12.5}% + 6px)` }),
    ...(alignRight
      ? { right: `max(4px, calc(${100 - (colPct + 12.5)}% - 8px))` }
      : { left: `max(4px, calc(${colPct}% - 8px))` }),
  };
  const pieces: PieceLetter[] = ['q', 'r', 'b', 'n'];
  const names: Record<PieceLetter, string> = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };
  const symbols: Record<PieceLetter, Record<'white' | 'black', string>> = {
    q: { white: '♕', black: '♛' },
    r: { white: '♖', black: '♜' },
    b: { white: '♗', black: '♝' },
    n: { white: '♘', black: '♞' },
  };

  return (
    <>
      <div className="absolute inset-0 z-30 cursor-pointer" aria-hidden="true" onClick={onCancel} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Choose promotion piece"
        className="absolute z-40 flex flex-col gap-1 rounded-xl border border-ink-300 bg-white p-1 shadow-lift dark:border-ink-700 dark:bg-ink-800"
        style={posStyle}
      >
        <div className="flex gap-1">
        {pieces.map((p) => (
          <button key={p} type="button" aria-label={`Promote to ${names[p]}`} onClick={(e) => { e.stopPropagation(); onPick(p); }}
            className="flex h-12 w-12 items-center justify-center rounded-lg text-3xl transition-colors hover:bg-accent-100 dark:hover:bg-accent-700/30"
            title={p.toUpperCase()}>
            {symbols[p][color]}
          </button>
        ))}
        </div>
        <button type="button" onClick={(e) => { e.stopPropagation(); onCancel(); }} className="min-h-11 rounded-lg px-2 text-sm font-medium hover:bg-accent-100 dark:hover:bg-accent-700/30">{t('common.cancel', {defaultValue:'Cancel'})}</button>
      </div>
    </>
  );
}

function sideToMove(fen: string): Color {
  return fen.split(' ')[1] === 'b' ? 'black' : 'white';
}

function legalDests(fen: string): Map<Key, Key[]> {
  const map = new Map<Key, Key[]>();
  try {
    const chess = new Chess(fen);
    for (const m of chess.moves({ verbose: true })) {
      const arr = map.get(m.from as Key) ?? [];
      arr.push(m.to as Key);
      map.set(m.from as Key, arr);
    }
  } catch {
    // Malformed FEN: return empty legal destinations rather than crashing the board.
  }
  return map;
}

function needsPromotion(fen: string, from: string, to: string): boolean {
  try {
    const chess = new Chess(fen);
    const piece = chess.get(from as never);
    if (!piece || piece.type !== 'p') return false;
    return (piece.color === 'w' && to[1] === '8') || (piece.color === 'b' && to[1] === '1');
  } catch {
    return false;
  }
}
