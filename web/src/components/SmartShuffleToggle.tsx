export interface SmartShuffleToggleProps {
  enabled: boolean;
  isHost: boolean;
  busy?: boolean;
  compact?: boolean;
  onToggle?: (nextEnabled: boolean) => void | Promise<unknown>;
}

/**
 * Spotify Smart Shuffle-inspired control (`✨ Mistura IA`):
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
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-emerald-400/35 bg-gradient-to-r from-emerald-500/15 via-cyan-500/10 to-purple-500/15 px-3 py-1 text-xs font-medium text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.12)]"
      >
        <span aria-hidden="true">✨</span>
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
        aria-label="✨ Mistura IA"
        data-testid="smart-shuffle-toggle"
        disabled={busy}
        title={
          enabled
            ? 'Mistura IA ativa — intercala recomendações na vibe atual (clique para desligar e limpar sugestões sem votos)'
            : 'Ativar Mistura IA — intercala recomendações na vibe atual estilo Smart Shuffle'
        }
        onClick={() => void onToggle?.(!enabled)}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
          enabled
            ? 'border-emerald-400/50 bg-gradient-to-r from-emerald-500/25 via-cyan-500/20 to-purple-500/25 text-emerald-100 shadow-[0_0_18px_rgba(16,185,129,0.25)] hover:brightness-110'
            : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white'
        }`}
      >
        <span aria-hidden="true">✨</span>
        <span>Mistura IA</span>
        <span
          className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold uppercase tracking-wide ${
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
        enabled
          ? 'border-emerald-400/45 bg-gradient-to-r from-emerald-500/15 via-cyan-500/10 to-purple-500/15 shadow-[0_0_24px_rgba(16,185,129,0.16)]'
          : 'border-white/10 bg-white/5'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-white">✨ Mistura IA</span>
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
        aria-label="✨ Mistura IA"
        data-testid="smart-shuffle-toggle"
        disabled={busy}
        onClick={() => void onToggle?.(!enabled)}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-60 ${
          enabled
            ? 'bg-gradient-to-r from-emerald-400 to-cyan-400 shadow-[0_0_14px_rgba(16,185,129,0.45)]'
            : 'bg-white/20 hover:bg-white/30'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
            enabled ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}
