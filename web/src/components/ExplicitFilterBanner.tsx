import type { ExplicitFilterConfig, SearchResult } from '../lib/types';
import { EyeIcon, EyeOffIcon, LockIcon } from './Icons';

export type HostExplicitFilter = 'all' | 'clean' | 'explicit';

export function shouldHideExplicitForGuest(
  explicitFilter: ExplicitFilterConfig | null | undefined,
  isHost: boolean,
  hideExplicitLocal: boolean,
): boolean {
  if (isHost || !explicitFilter?.blockExplicit) return false;
  return Boolean(explicitFilter.hideExplicitWhenBlocked || hideExplicitLocal);
}

export function filterResultsByExplicit<T extends Pick<SearchResult, 'explicit'>>(
  items: readonly T[],
  options: {
    isHost: boolean;
    explicitFilter?: ExplicitFilterConfig | null;
    hideExplicitLocal: boolean;
    hostExplicitFilter?: HostExplicitFilter;
  },
): { visible: T[]; hiddenExplicitCount: number } {
  const { isHost, explicitFilter, hideExplicitLocal, hostExplicitFilter = 'all' } = options;
  if (!isHost) {
    if (!shouldHideExplicitForGuest(explicitFilter, isHost, hideExplicitLocal)) {
      return { visible: [...items], hiddenExplicitCount: 0 };
    }
    const visible = items.filter((item) => !item.explicit);
    return {
      visible,
      hiddenExplicitCount: items.length - visible.length,
    };
  }
  if (hostExplicitFilter === 'clean') {
    return { visible: items.filter((item) => !item.explicit), hiddenExplicitCount: 0 };
  }
  if (hostExplicitFilter === 'explicit') {
    return { visible: items.filter((item) => Boolean(item.explicit)), hiddenExplicitCount: 0 };
  }
  return { visible: [...items], hiddenExplicitCount: 0 };
}

export interface GuestExplicitBannerProps {
  explicitFilter?: ExplicitFilterConfig | null;
  hideExplicitLocal: boolean;
  onToggleHideLocal: (hide: boolean) => void;
  hiddenCount: number;
}

/**
 * Boxless guest banner for Boards 01 & 02:
 * - Board 01 (visible): "Explícitas bloqueadas" + toggle pill `Ocultar`
 * - Board 02 (hidden): emerald strip "N músicas explícitas ocultadas" + `Mostrar` (unless Host forces hide)
 */
export function GuestExplicitBanner({
  explicitFilter,
  hideExplicitLocal,
  onToggleHideLocal,
  hiddenCount,
}: GuestExplicitBannerProps) {
  if (!explicitFilter?.blockExplicit) return null;

  const forcedHidden = explicitFilter.hideExplicitWhenBlocked;
  const hiding = forcedHidden || hideExplicitLocal;

  if (hiding) {
    const countLabel =
      hiddenCount === 1
        ? '1 música explícita ocultada'
        : hiddenCount > 1
          ? `${hiddenCount} músicas explícitas ocultadas`
          : 'Músicas explícitas ocultadas';
    return (
      <div
        data-testid="guest-explicit-hidden-banner"
        className="flex items-center justify-between gap-2 border-b border-[color:var(--jk-emerald)]/30 bg-[color:var(--jk-emerald)]/10 px-3 py-2 text-xs text-emerald-200"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <EyeOffIcon className="h-3.5 w-3.5 shrink-0 text-emerald-300" aria-hidden="true" />
          <span>{countLabel}</span>
        </span>
        {!forcedHidden && (
          <button
            type="button"
            data-testid="guest-explicit-show-btn"
            onClick={() => onToggleHideLocal(false)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/25"
          >
            <EyeIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Mostrar</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="guest-explicit-blocked-banner"
      className="flex items-center justify-between gap-2 border-b border-[color:var(--jk-hairline)] px-1 py-2 text-xs text-zinc-300"
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
        <LockIcon className="h-3.5 w-3.5 shrink-0 text-red-300" aria-hidden="true" />
        <span>Explícitas bloqueadas</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={false}
        data-testid="guest-explicit-hide-toggle"
        onClick={() => onToggleHideLocal(true)}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 hover:text-white"
      >
        <EyeOffIcon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Ocultar</span>
      </button>
    </div>
  );
}

export interface HostExplicitFilterBarProps {
  value: HostExplicitFilter;
  onChange: (next: HostExplicitFilter) => void;
}

const HOST_FILTER_OPTIONS: { id: HostExplicitFilter; label: string }[] = [
  { id: 'all', label: 'Tudo' },
  { id: 'clean', label: 'Só Limpas' },
  { id: 'explicit', label: 'Explícitas (E)' },
];

export function HostExplicitFilterBar({ value, onChange }: HostExplicitFilterBarProps) {
  return (
    <div
      role="group"
      aria-label="Filtrar por conteúdo explícito"
      data-testid="host-explicit-filter-bar"
      className="flex flex-wrap items-center gap-1.5"
    >
      {HOST_FILTER_OPTIONS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          aria-pressed={value === opt.id}
          onClick={() => onChange(opt.id)}
          className={`inline-flex min-h-11 items-center rounded-full border px-3 py-1 text-xs font-medium transition ${
            value === opt.id
              ? 'border-[color:var(--jk-amber)] bg-[color:var(--jk-amber)]/15 font-semibold text-amber-200'
              : 'border-[color:var(--jk-hairline)] bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
