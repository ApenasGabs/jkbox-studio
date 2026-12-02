export interface SmartShuffleToggleProps {
  enabled: boolean;
  isHost: boolean;
  busy?: boolean;
  compact?: boolean;
  onToggle?: (nextEnabled: boolean) => void | Promise<unknown>;
}

function SparkleShuffleIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d="M9.5 2.25a.75.75 0 0 1 .72.54l.92 3.15 3.15.92a.75.75 0 0 1 0 1.44l-3.15.92-.92 3.15a.75.75 0 0 1-1.44 0l-.92-3.15-3.15-.92a.75.75 0 0 1 0-1.44l3.15-.92.92-3.15a.75.75 0 0 1 .72-.54Zm5.25 9.5a.6.6 0 0 1 .57.42l.53 1.78 1.78.53a.6.6 0 0 1 0 1.14l-1.78.53-.53 1.78a.6.6 0 0 1-1.14 0l-.53-1.78-1.78-.53a.6.6 0 0 1 0-1.14l1.78-.53.53-1.78a.6.6 0 0 1 .57-.42Z" />
    </svg>
  );
}

/**
 * Spotify Smart Shuffle-inspired control (`Mistura IA`):
 * - Host (`isHost === true`): interactive switch (`role="switch"`) in full-card or compact-pill layout.
 * - Guest (`isHost === false`): discreet informational pill when active, hidden when disabled.
 */
export function SmartShuffleToggle({
  enabled,
  isHost,
  busy = false,
  compact = false,
  onToggle,
}: SmartShuffleToggleProps) {
  if (!isHost) {
    if (!enabled) return null;
    return (
      <div
        data-testid="smart-shuffle-guest-pill"
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-400/35 bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-200"
      >
        <SparkleShuffleIcon className="h-3.5 w-3.5 text-emerald-300" />
        <span>Mistura IA ativa</span>
        <span className="hidden text-zinc-300/80 sm:inline">· recomendações intercaladas na vibe atual</span>
      </div>
    );
  }

  if (compact) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Mistura IA"
        data-testid="smart-shuffle-toggle"
        disabled={busy}
        title={
          enabled
            ? 'Mistura IA ativa — intercala recomendações na vibe atual (clique para desligar e limpar sugestões sem votos)'
            : 'Ativar Mistura IA — intercala recomendações na vibe atual estilo Smart Shuffle'
        }
        onClick={() => void onToggle?.(!enabled)}
        className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
          enabled
            ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
            : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white'
        }`}
      >
        <SparkleShuffleIcon className={enabled ? 'h-3.5 w-3.5 text-emerald-300' : 'h-3.5 w-3.5 text-zinc-400'} />
        <span>Mistura IA</span>
        <span
          className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
            enabled ? 'bg-emerald-400/25 text-emerald-200' : 'bg-white/10 text-zinc-400'
          }`}
        >
          {busy ? '…' : enabled ? 'ON' : 'OFF'}
        </span>
      </button>
    );
  }

  return (
    <div
      data-testid="smart-shuffle-card"
      className={`flex items-center justify-between gap-3 rounded-2xl border p-3 transition ${
        enabled ? 'border-emerald-400/40 bg-emerald-500/10' : 'border-white/10 bg-white/5'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-white">
            <SparkleShuffleIcon className={enabled ? 'h-4 w-4 text-emerald-300' : 'h-4 w-4 text-zinc-400'} />
            Mistura IA
          </span>
          {enabled && (
            <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-200">
              Ativa
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-zinc-300/90">
          {enabled
            ? 'Intercalando recomendações na vibe atual · desligar remove sugestões sem votos.'
            : 'Intercala recomendações na vibe atual entre os pedidos sem mexer na fila da galera.'}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="Mistura IA"
        data-testid="smart-shuffle-toggle"
        disabled={busy}
        onClick={() => void onToggle?.(!enabled)}
        className="inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span
          aria-hidden="true"
          className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
            enabled ? 'bg-emerald-500' : 'bg-white/20 hover:bg-white/30'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition ${
              enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </span>
      </button>
    </div>
  );
}
