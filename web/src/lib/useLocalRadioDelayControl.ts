import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clampLocalRadioDelaySec,
  LOCAL_RADIO_DEFAULT_DELAY_SEC,
  stepLocalRadioDelaySec,
} from './localRadioDelay';

/**
 * Next delay for a ± tap. Builds on the still-unconfirmed (optimistic) value so quick taps
 * accumulate instead of resending the same server value (#175).
 */
export function nextOptimisticLocalRadioDelay(
  pendingSec: number | null,
  serverSec: number | null | undefined,
  deltaSec: number,
): number {
  const base = pendingSec ?? clampLocalRadioDelaySec(serverSec ?? LOCAL_RADIO_DEFAULT_DELAY_SEC);
  return stepLocalRadioDelaySec(base, deltaSec);
}

/** Drops the optimistic value once the server confirms it (intermediate echoes keep it). */
export function settlePendingLocalRadioDelay(pendingSec: number | null, serverSec: number | null | undefined): number | null {
  if (pendingSec === null) return null;
  return serverSec !== null && serverSec !== undefined && clampLocalRadioDelaySec(serverSec) === pendingSec ? null : pendingSec;
}

/**
 * Optimistic ± control for the Local Radio delay in /remote. `onSaved`/`onError` receive the
 * value actually sent so toasts never show a stale number.
 */
export function useLocalRadioDelayControl(
  serverSec: number | null | undefined,
  save: (nextSec: number) => Promise<unknown>,
  callbacks: { onSaved?: (sec: number) => void; onError?: (err: Error) => void } = {},
) {
  const [pending, setPending] = useState<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  const serverSecRef = useRef<number | null | undefined>(serverSec);
  serverSecRef.current = serverSec;
  const latestSeqRef = useRef(0);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  useEffect(() => {
    const settled = settlePendingLocalRadioDelay(pendingRef.current, serverSec);
    if (settled !== pendingRef.current) {
      pendingRef.current = settled;
      setPending(settled);
    }
  }, [serverSec]);

  const step = useCallback(
    (deltaSec: number) => {
      const next = nextOptimisticLocalRadioDelay(pendingRef.current, serverSecRef.current, deltaSec);
      const seq = ++latestSeqRef.current;
      pendingRef.current = next;
      setPending(next);
      save(next).then(
        () => {
          if (latestSeqRef.current === seq) {
            if (settlePendingLocalRadioDelay(pendingRef.current, serverSecRef.current) === null) {
              pendingRef.current = null;
              setPending(null);
            }
            callbacksRef.current.onSaved?.(next);
          }
        },
        (err: unknown) => {
          if (pendingRef.current === next && latestSeqRef.current === seq) {
            pendingRef.current = null;
            setPending(null);
          }
          if (latestSeqRef.current === seq) {
            callbacksRef.current.onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        },
      );
    },
    [save],
  );

  const displayed = pending ?? clampLocalRadioDelaySec(serverSec ?? LOCAL_RADIO_DEFAULT_DELAY_SEC);
  return { displayed, step };
}
