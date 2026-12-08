import { useRef } from 'react';

/** Fence async settlements even before effect cleanup and when a selection
 * goes A → B → A. The key itself cannot distinguish those two visits to A. */
export function useSelectionEpoch(key: string | null) {
  const current = useRef({ key, epoch: 0 });
  if (current.current.key !== key) current.current = { key, epoch: current.current.epoch + 1 };
  const epoch = current.current.epoch;
  return { epoch, isCurrent: () => current.current.epoch === epoch };
}
