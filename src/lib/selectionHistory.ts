import type { SelectionHistory, SelectionState } from '@/src/types/studio';

export const MAX_HISTORY_STEPS = 100;

export function createEmptySelection(): SelectionState {
  return {
    cropRect: null,
    polygon: null,
  };
}

export function createInitialSelectionHistory(): SelectionHistory {
  return {
    past: [],
    present: createEmptySelection(),
    future: [],
  };
}

export function selectionsEqual(a: SelectionState, b: SelectionState): boolean {
  const cropSame =
    a.cropRect === null && b.cropRect === null
      ? true
      : a.cropRect !== null &&
        b.cropRect !== null &&
        a.cropRect.x === b.cropRect.x &&
        a.cropRect.y === b.cropRect.y &&
        a.cropRect.width === b.cropRect.width &&
        a.cropRect.height === b.cropRect.height;

  if (!cropSame) return false;

  if (a.polygon === null && b.polygon === null) return true;
  if (a.polygon === null || b.polygon === null) return false;
  if (a.polygon.closed !== b.polygon.closed) return false;
  if (a.polygon.points.length !== b.polygon.points.length) return false;

  for (let i = 0; i < a.polygon.points.length; i += 1) {
    const pa = a.polygon.points[i];
    const pb = b.polygon.points[i];
    if (pa.x !== pb.x || pa.y !== pb.y) return false;
  }

  return true;
}

export function cloneSelection(state: SelectionState): SelectionState {
  return {
    cropRect: state.cropRect ? { ...state.cropRect } : null,
    polygon: state.polygon
      ? {
          closed: state.polygon.closed,
          points: state.polygon.points.map((pt) => ({ ...pt })),
        }
      : null,
  };
}

export function pushSelectionHistory(
  history: SelectionHistory,
  next: SelectionState,
  maxSteps = MAX_HISTORY_STEPS,
): SelectionHistory {
  if (selectionsEqual(history.present, next)) {
    return history;
  }

  const nextPast = [...history.past, cloneSelection(history.present)];
  const trimmedPast =
    nextPast.length > maxSteps ? nextPast.slice(nextPast.length - maxSteps) : nextPast;

  return {
    past: trimmedPast,
    present: cloneSelection(next),
    future: [],
  };
}

export function undoSelectionHistory(history: SelectionHistory): SelectionHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  const nextPast = history.past.slice(0, -1);

  return {
    past: nextPast,
    present: cloneSelection(previous),
    future: [cloneSelection(history.present), ...history.future],
  };
}

export function redoSelectionHistory(history: SelectionHistory): SelectionHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  const nextFuture = history.future.slice(1);

  return {
    past: [...history.past, cloneSelection(history.present)],
    present: cloneSelection(next),
    future: nextFuture,
  };
}

export function hasAnySelection(state: SelectionState): boolean {
  return state.cropRect !== null || (state.polygon !== null && state.polygon.points.length > 0);
}

export function resetSelectionHistory(history: SelectionHistory): SelectionHistory {
  if (!hasAnySelection(history.present)) return history;
  return pushSelectionHistory(history, createEmptySelection());
}
