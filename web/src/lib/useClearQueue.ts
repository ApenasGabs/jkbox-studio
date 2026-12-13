import { useCallback, useState } from 'react';
import type { ToastOptions } from '../components/Toast';
import { api } from './api';

export interface ClearQueueApiClient {
  clearQueue: () => Promise<{ removed: number; undoToken: string | null }>;
  restoreQueue: (undoToken: string) => Promise<{ restored: number }>;
}

export async function executeClearQueue({
  apiClient,
  showToast,
  dismissToast,
}: {
  apiClient: ClearQueueApiClient;
  showToast: (text: string, options?: boolean | ToastOptions) => void;
  dismissToast: () => void;
}): Promise<boolean> {
  const { removed, undoToken } = await apiClient.clearQueue();
  if (removed === 0 || !undoToken) {
    showToast('A fila já está vazia.');
    return false;
  }

  const removedLabel = removed === 1 ? '1 música removida da fila' : `${removed} músicas removidas da fila`;
  showToast(removedLabel, {
    durationMs: 7000,
    protected: true,
    actionLabel: 'Desfazer',
    onAction: async () => {
      try {
        const { restored } = await apiClient.restoreQueue(undoToken);
        dismissToast();
        showToast(restored === 1 ? '1 música restaurada na fila' : `${restored} músicas restauradas na fila`);
      } catch (err) {
        dismissToast();
        showToast((err as Error).message, true);
      }
    },
  });
  return true;
}

/** Handles Host "Limpar fila" execution and shows an undo toast for a few seconds. */
export function useClearQueueAction(
  showToast: (text: string, options?: boolean | ToastOptions) => void,
  dismissToast: () => void,
  apiClient: ClearQueueApiClient = api,
) {
  const [clearQueueBusy, setClearQueueBusy] = useState(false);

  const clearQueue = useCallback(async (): Promise<boolean> => {
    if (clearQueueBusy) return false;
    setClearQueueBusy(true);
    try {
      return await executeClearQueue({ apiClient, showToast, dismissToast });
    } catch (err) {
      showToast((err as Error).message, true);
      return false;
    } finally {
      setClearQueueBusy(false);
    }
  }, [apiClient, clearQueueBusy, dismissToast, showToast]);

  return { clearQueueBusy, clearQueue };
}
