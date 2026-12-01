import type { TrackSource } from '../lib/types';

const LABELS: Record<TrackSource, { label: string; className: string }> = {
  youtube: { label: 'YouTube', className: 'bg-red-500/20 text-red-300' },
  spotify: { label: 'Spotify', className: 'bg-green-500/20 text-green-300' },
  local: { label: 'Acervo', className: 'bg-sky-500/20 text-sky-300' },
  deezer: { label: 'Deezer', className: 'bg-fuchsia-500/20 text-fuchsia-300' },
};

export function SourceBadge({
  source,
  cached,
  unavailable,
}: {
  source: TrackSource;
  cached?: boolean;
  /** Active output is Spotify Connect and there's no validated match: it would be skipped (#94). */
  unavailable?: boolean;
}) {
  const { label, className } = LABELS[source];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${className}`}>{label}</span>
      {cached && source !== 'local' && (
        <span className="whitespace-nowrap rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
          no disco
        </span>
      )}
      {unavailable && (
        <span className="whitespace-nowrap rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-200">
          Indisponível no Spotify
        </span>
      )}
    </span>
  );
}
