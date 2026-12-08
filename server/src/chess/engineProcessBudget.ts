// Shared by every local Stockfish subprocess, including hosted fallback,
// background analysis, coaching, practice and live play. A slot is owned
// until the actual child exits; cancellation alone never releases capacity.
let active = 0;
export function acquireEngineProcess(priority: 'analysis' | 'play'): (() => void) | null {
  const configured = Number(process.env.STOCKFISH_MAX_PROCESSES ?? 6);
  const limit = Number.isSafeInteger(configured) && configured >= 2 && configured <= 32 ? configured : 6;
  // Reserve one slot for a live bot at normal analysis saturation.
  if (active >= (priority === 'play' ? limit : limit - 1)) return null;
  active++;
  let released = false;
  return () => {
    if (!released) { released = true; active--; }
  };
}
