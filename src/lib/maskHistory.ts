import type { MaskEditHistory, MaskEditStroke } from '@/src/types/studio';

const MAX_MASK_HISTORY = 80;

export function createInitialMaskHistory(): MaskEditHistory {
  return {
    past: [],
    present: [],
    future: [],
  };
}

export function pushMaskStroke(history: MaskEditHistory, stroke: MaskEditStroke): MaskEditHistory {
  if (stroke.points.length === 0) return history;
  const nextPresent = [...history.present, stroke];
  const nextPast = [...history.past, history.present].slice(-MAX_MASK_HISTORY);
  return {
    past: nextPast,
    present: nextPresent,
    future: [],
  };
}

export function undoMaskHistory(history: MaskEditHistory): MaskEditHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, MAX_MASK_HISTORY),
  };
}

export function redoMaskHistory(history: MaskEditHistory): MaskEditHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present].slice(-MAX_MASK_HISTORY),
    present: next,
    future: history.future.slice(1),
  };
}

/**
 * Resets all manual mask strokes back to the last extraction mask.
 * Pushes the previous stroke list onto the undo stack so accidental resets are reversible.
 */
export function resetMaskHistory(history: MaskEditHistory): MaskEditHistory {
  if (history.present.length === 0) return history;
  return {
    past: [...history.past, history.present].slice(-MAX_MASK_HISTORY),
    present: [],
    future: [],
  };
}

export function hasMaskEdits(strokes: MaskEditStroke[]): boolean {
  return strokes.length > 0;
}
