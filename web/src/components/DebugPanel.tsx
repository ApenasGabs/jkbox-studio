import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { DebugSummary } from '../lib/types';

export interface DebugPanelProps {
  debugMode: boolean;
  debugModeSource?: 'env' | 'settings';
  onToggleDebugMode?: (enabled: boolean) => Promise<void>;
  onToast: (message: string, error?: boolean) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DebugPanel({
  debugMode,
  debugModeSource = 'settings',
  onToggleDebugMode,
  onToast,
}: DebugPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<DebugSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);
    try {
      const data = await api.debugSummary();
      setSummary(data);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Falha ao carregar resumo de debug', true);
    } finally {
      setLoadingSummary(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (expanded) {
      void loadSummary();
    }
  }, [expanded, loadSummary]);

  const handleToggle = async () => {
    if (busy || debugModeSource === 'env') return;
    setBusy(true);
    try {
      const next = !debugMode;
      if (onToggleDebugMode) {
        await onToggleDebugMode(next);
      } else {
        await api.updateHostSettings({ debugMode: next });
      }
      onToast(next ? 'Modo Debug ativado' : 'Modo Debug desativado');
      if (expanded) void loadSummary();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Falha ao alterar Modo Debug', true);
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (format: 'jsonl' | 'json') => {
    if (busy) return;
    setBusy(true);
    try {
      const { blob, filename } = await api.debugExport(format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast('Logs de debug exportados');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Falha ao exportar logs de debug', true);
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.debugClear();
      onToast('Logs de debug limpos');
      await loadSummary();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Falha ao limpar logs de debug', true);
    } finally {
      setBusy(false);
    }
  };

  const topErrors = Object.entries(summary?.errorCounts ?? {}).slice(0, 6);
  const recentErrors = (summary?.recentErrors ?? []).slice(0, 6);

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4" aria-label="Modo Debug e Telemetria">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">Modo Debug</h3>
            {debugModeSource === 'env' && (
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                via .env
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-zinc-400">
            Logs estruturados locais (JSONL), uso de recursos e erros para diagnóstico.
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={debugMode}
          aria-label="Alternar Modo Debug"
          disabled={busy || debugModeSource === 'env'}
          onClick={() => void handleToggle()}
          className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition ${
            debugMode
              ? 'border-accent/60 bg-accent/80'
              : 'border-white/15 bg-white/10'
          } ${debugModeSource === 'env' ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
        >
          <span
            className={`inline-block h-6 w-6 rounded-full bg-white shadow transition-transform ${
              debugMode ? 'translate-x-7' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex min-h-10 items-center justify-center rounded-lg bg-white/10 px-3 text-xs font-semibold text-zinc-200 hover:bg-white/15"
        >
          {expanded ? 'Ocultar resumo' : 'Ver resumo e exportação'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDownload('jsonl')}
          className="inline-flex min-h-10 items-center justify-center rounded-lg bg-accent/25 px-3 text-xs font-semibold text-accent-2 hover:bg-accent/35 disabled:opacity-50"
        >
          Baixar logs de debug
        </button>
      </div>

      {expanded && (
        <div className="flex flex-col gap-3 border-t border-white/10 pt-3 text-xs">
          <div className="flex items-center justify-between gap-2 text-zinc-400">
            <span>
              {loadingSummary
                ? 'Carregando resumo...'
                : summary
                  ? `${summary.totalEvents} eventos · ${formatBytes(summary.totalSizeBytes)} (${summary.fileCount} arq.)`
                  : 'Sem dados'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy || loadingSummary}
                onClick={() => void loadSummary()}
                className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-white/15 disabled:opacity-50"
              >
                Atualizar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDownload('json')}
                className="rounded-md bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-white/15 disabled:opacity-50"
              >
                Exportar JSON
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClear()}
                className="rounded-md bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
              >
                Limpar logs
              </button>
            </div>
          </div>

          {summary && summary.topFeatures.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                Funcionalidades mais usadas
              </p>
              <div className="flex flex-wrap gap-1.5">
                {summary.topFeatures.slice(0, 8).map((item) => (
                  <span
                    key={item.feature}
                    className="rounded-md bg-black/30 px-2 py-1 font-mono text-[11px] text-zinc-200"
                  >
                    {item.feature}: <strong>{item.count}</strong>
                  </span>
                ))}
              </div>
            </div>
          )}

          {topErrors.length > 0 && (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                Erros por tipo
              </p>
              <div className="flex flex-wrap gap-1.5">
                {topErrors.map(([key, count]) => (
                  <span
                    key={key}
                    className="rounded-md bg-rose-500/15 px-2 py-1 font-mono text-[11px] text-rose-200"
                  >
                    {key}: <strong>{count}</strong>
                  </span>
                ))}
              </div>
            </div>
          )}

          {recentErrors.length > 0 ? (
            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                Últimos erros
              </p>
              <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-lg bg-black/30 p-2 font-mono text-[11px]">
                {recentErrors.map((err, idx) => (
                  <li key={`${err.ts}-${idx}`} className="truncate text-rose-200/90">
                    <span className="text-zinc-500">{err.ts.slice(11, 19)}</span> [{err.category}] {err.event}
                    {typeof err.data?.message === 'string' ? ` — ${err.data.message}` : ''}
                    {typeof err.data?.error === 'string' ? ` — ${err.data.error}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            summary && <p className="text-zinc-400">Nenhum erro registrado nos logs atuais.</p>
          )}
        </div>
      )}
    </section>
  );
}
