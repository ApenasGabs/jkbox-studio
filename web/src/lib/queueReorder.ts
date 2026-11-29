import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import type { QueueEntry } from './types';

export type QueueReorderToastFn = (message: string, error?: boolean) => void;

export interface SlotRect {
  top: number;
  height: number;
}

export interface QueueDragState {
  draggingId: number;
  fromIndex: number;
  overIndex: number;
}

export interface QueueListDragProps {
  dragState?: QueueDragState | null;
  onRegisterSlot?: (slotIndex: number, el: HTMLLIElement | null) => void;
  onDragHandlePointerDown?: (entry: QueueEntry, index: number, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragHandlePointerMove?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragHandlePointerUp?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onDragHandlePointerCancel?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
}

export interface QueueReorderApi {
  playNext: (queueId: number) => Promise<unknown>;
  reorderQueue: (payload: { orderedIds: number[] } | { id: number; toIndex: number }) => Promise<unknown>;
}

export interface QueueReorderControllerOptions {
  apiClient?: QueueReorderApi;
  onToast: QueueReorderToastFn;
  onBusyChange?: (busy: boolean) => void;
  onOptimisticOrderChange?: (orderedIds: number[] | null) => void;
  onDragChange?: (state: QueueDragState | null) => void;
}

/** Moves an element from `fromIndex` to `toIndex` without mutating `items`. */
export function moveQueueItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (items.length <= 1) return [...items];
  const clampedFrom = Math.max(0, Math.min(items.length - 1, Math.trunc(fromIndex)));
  const clampedTo = Math.max(0, Math.min(items.length - 1, Math.trunc(toIndex)));
  if (clampedFrom === clampedTo) return [...items];
  const next = [...items];
  const [moved] = next.splice(clampedFrom, 1);
  next.splice(clampedTo, 0, moved);
  return next;
}

/**
 * Maps a vertical pointer coordinate (`clientY`) to a target slot index (`0..rects.length - 1`)
 * using nearest-center Voronoi boundaries between adjacent list items, working symmetrically
 * whether dragging upwards or downwards.
 */
export function resolveDropIndexFromMidpoints(clientY: number, rects: readonly SlotRect[]): number {
  if (rects.length <= 1) return 0;
  for (let i = 0; i < rects.length - 1; i++) {
    const centerCurrent = rects[i].top + rects[i].height / 2;
    const centerNext = rects[i + 1].top + rects[i + 1].height / 2;
    const boundary = (centerCurrent + centerNext) / 2;
    if (clientY < boundary) return i;
  }
  return rects.length - 1;
}

/** Projects an optimistic ID sequence onto `queue` while keeping any newly arrived items at the tail. */
export function applyOptimisticQueueOrder(
  queue: readonly QueueEntry[],
  optimisticIds: readonly number[] | null,
): QueueEntry[] {
  if (!optimisticIds || optimisticIds.length === 0 || queue.length <= 1) return [...queue];
  const byId = new Map(queue.map((entry) => [entry.id, entry]));
  const used = new Set<number>();
  const ordered: QueueEntry[] = [];
  for (const id of optimisticIds) {
    const found = byId.get(id);
    if (found && !used.has(id)) {
      ordered.push(found);
      used.add(id);
    }
  }
  for (const entry of queue) {
    if (!used.has(entry.id)) ordered.push(entry);
  }
  return ordered;
}

/** Pure controller for Host queue reordering, "Play Next" promotion, and Pointer Events drag lifecycle. */
export function createQueueReorderController({
  apiClient = api,
  onToast,
  onBusyChange,
  onOptimisticOrderChange,
  onDragChange,
}: QueueReorderControllerOptions) {
  let busy = false;
  let activeDrag: (QueueDragState & { pointerId: number }) | null = null;

  const setBusy = (next: boolean) => {
    busy = next;
    onBusyChange?.(next);
  };

  const playNextEntry = async (entry: Pick<QueueEntry, 'id' | 'track'>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await apiClient.playNext(entry.id);
      onToast(`"${entry.track.title}" vai tocar a seguir 👑`);
      return true;
    } catch (err) {
      onToast((err as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reorderEntries = async (orderedIds: number[]): Promise<boolean> => {
    if (busy || orderedIds.length === 0) return false;
    setBusy(true);
    onOptimisticOrderChange?.(orderedIds);
    try {
      await apiClient.reorderQueue({ orderedIds });
      return true;
    } catch (err) {
      onOptimisticOrderChange?.(null);
      onToast((err as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const moveEntryByIndex = async (
    currentQueue: readonly QueueEntry[],
    fromIndex: number,
    toIndex: number,
  ): Promise<boolean> => {
    const reordered = moveQueueItem(currentQueue, fromIndex, toIndex);
    if (reordered.every((item, idx) => item.id === currentQueue[idx]?.id)) return false;
    return reorderEntries(reordered.map((item) => item.id));
  };

  const beginDrag = (draggingId: number, fromIndex: number, pointerId: number): boolean => {
    if (busy) return false;
    activeDrag = { draggingId, fromIndex, overIndex: fromIndex, pointerId };
    onDragChange?.({ draggingId, fromIndex, overIndex: fromIndex });
    return true;
  };

  const moveDrag = (pointerId: number, clientY: number, slotRects: readonly SlotRect[]): number | null => {
    if (!activeDrag || activeDrag.pointerId !== pointerId) return null;
    const nextOver = resolveDropIndexFromMidpoints(clientY, slotRects);
    if (nextOver !== activeDrag.overIndex) {
      activeDrag = { ...activeDrag, overIndex: nextOver };
      onDragChange?.({
        draggingId: activeDrag.draggingId,
        fromIndex: activeDrag.fromIndex,
        overIndex: nextOver,
      });
    }
    return nextOver;
  };

  const finishDrag = async (pointerId: number, currentQueue: readonly QueueEntry[]): Promise<boolean> => {
    if (!activeDrag || activeDrag.pointerId !== pointerId) return false;
    const { draggingId, fromIndex, overIndex } = activeDrag;
    activeDrag = null;
    onDragChange?.(null);
    const resolvedFrom = currentQueue.findIndex((item) => item.id === draggingId);
    const startIdx = resolvedFrom >= 0 ? resolvedFrom : fromIndex;
    if (startIdx === overIndex) return false;
    return moveEntryByIndex(currentQueue, startIdx, overIndex);
  };

  const abortDrag = (pointerId?: number): void => {
    if (!activeDrag) return;
    if (pointerId !== undefined && activeDrag.pointerId !== pointerId) return;
    activeDrag = null;
    onDragChange?.(null);
  };

  return {
    playNextEntry,
    reorderEntries,
    moveEntryByIndex,
    beginDrag,
    moveDrag,
    finishDrag,
    abortDrag,
    isBusy: () => busy,
    getDragState: (): QueueDragState | null =>
      activeDrag
        ? { draggingId: activeDrag.draggingId, fromIndex: activeDrag.fromIndex, overIndex: activeDrag.overIndex }
        : null,
  };
}

/** Shared hook wiring touch-friendly Pointer Events drag-and-drop and quick Host reorder actions. */
export function useQueueReorder(queue: QueueEntry[], onToast: QueueReorderToastFn) {
  const [reorderBusy, setReorderBusy] = useState(false);
  const [optimisticIds, setOptimisticIds] = useState<number[] | null>(null);
  const [dragState, setDragState] = useState<QueueDragState | null>(null);
  const slotElementsRef = useRef<Map<number, HTMLLIElement>>(new Map());
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  const orderedQueue = useMemo(() => applyOptimisticQueueOrder(queue, optimisticIds), [queue, optimisticIds]);
  const orderedQueueRef = useRef(orderedQueue);
  orderedQueueRef.current = orderedQueue;

  useEffect(() => {
    setOptimisticIds(null);
  }, [queue]);

  const controllerRef = useRef<ReturnType<typeof createQueueReorderController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createQueueReorderController({
      onToast: (message, error) => toastRef.current(message, error),
      onBusyChange: setReorderBusy,
      onOptimisticOrderChange: setOptimisticIds,
      onDragChange: setDragState,
    });
  }

  const registerSlot = useCallback((slotIndex: number, el: HTMLLIElement | null) => {
    if (el) slotElementsRef.current.set(slotIndex, el);
    else slotElementsRef.current.delete(slotIndex);
  }, []);

  const readSlotRects = useCallback((): SlotRect[] => {
    const count = orderedQueueRef.current.length;
    const rects: SlotRect[] = [];
    for (let i = 0; i < count; i++) {
      const el = slotElementsRef.current.get(i);
      if (el) {
        const r = el.getBoundingClientRect();
        rects.push({ top: r.top, height: r.height });
      }
    }
    return rects;
  }, []);

  const onDragHandlePointerDown = useCallback(
    (entry: QueueEntry, index: number, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (orderedQueueRef.current.length <= 1) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      const started = controllerRef.current!.beginDrag(entry.id, index, event.pointerId);
      if (started) {
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // Synthetic or unsupported pointer capture environments safely fall back.
        }
      }
    },
    [],
  );

  const onDragHandlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!controllerRef.current?.getDragState()) return;
      event.preventDefault();
      const rects = readSlotRects();
      if (rects.length > 1) {
        controllerRef.current.moveDrag(event.pointerId, event.clientY, rects);
      }
    },
    [readSlotRects],
  );

  const releaseCaptureSafely = (target: EventTarget & HTMLButtonElement, pointerId: number) => {
    try {
      if (target.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors on detached/synthetic targets.
    }
  };

  const onDragHandlePointerUp = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    releaseCaptureSafely(event.currentTarget, event.pointerId);
    void controllerRef.current!.finishDrag(event.pointerId, orderedQueueRef.current);
  }, []);

  const onDragHandlePointerCancel = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    releaseCaptureSafely(event.currentTarget, event.pointerId);
    controllerRef.current!.abortDrag(event.pointerId);
  }, []);

  const playNextEntry = useCallback((entry: QueueEntry) => controllerRef.current!.playNextEntry(entry), []);
  const reorderEntries = useCallback((ids: number[]) => controllerRef.current!.reorderEntries(ids), []);
  const moveEntry = useCallback((entry: QueueEntry, toIndex: number) => {
    const current = orderedQueueRef.current;
    const fromIndex = current.findIndex((item) => item.id === entry.id);
    if (fromIndex === -1) return Promise.resolve(false);
    return controllerRef.current!.moveEntryByIndex(current, fromIndex, toIndex);
  }, []);

  const dragProps: QueueListDragProps = useMemo(
    () => ({
      dragState,
      onRegisterSlot: registerSlot,
      onDragHandlePointerDown,
      onDragHandlePointerMove,
      onDragHandlePointerUp,
      onDragHandlePointerCancel,
    }),
    [
      dragState,
      registerSlot,
      onDragHandlePointerDown,
      onDragHandlePointerMove,
      onDragHandlePointerUp,
      onDragHandlePointerCancel,
    ],
  );

  return {
    orderedQueue,
    reorderBusy,
    playNextEntry,
    reorderEntries,
    moveEntry,
    dragProps,
  };
}
