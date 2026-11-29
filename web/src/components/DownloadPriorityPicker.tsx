import { DOWNLOAD_PRIORITY_LABEL } from '../lib/playlistImport';
import type { PlaylistDownloadPriority } from '../lib/types';

const OPTIONS: PlaylistDownloadPriority[] = ['high', 'normal', 'low'];

const HINT: Record<PlaylistDownloadPriority, string> = {
  high: 'Baixa antes das outras playlists (depois do que vai tocar agora)',
  normal: 'Ordem padrão do acervo',
  low: 'Baixa por último, quando sobrar tempo',
};

interface Props {
  value: PlaylistDownloadPriority | null;
  onChange: (priority: PlaylistDownloadPriority) => void;
  disabled?: boolean;
  /** Accessible name of the group, e.g. "Prioridade de download da playlist Churrasco". */
  label: string;
  /** Visible prefix shown before the options. */
  caption?: string;
}

/** Segmented Alta / Normal / Baixa control shared by imports, playlists and the download panel (#101). */
export function DownloadPriorityPicker({ value, onChange, disabled = false, label, caption }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      {caption && <span className="text-xs text-zinc-400">{caption}</span>}
      {OPTIONS.map((option) => {
        const active = value === option;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            aria-label={DOWNLOAD_PRIORITY_LABEL[option]}
            disabled={disabled}
            title={HINT[option]}
            onClick={() => onChange(option)}
            className={`min-h-11 rounded-full border px-3 text-xs font-semibold transition sm:min-h-8 ${
              active
                ? 'border-accent bg-accent text-white shadow-sm'
                : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white'
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {DOWNLOAD_PRIORITY_LABEL[option]}
          </button>
        );
      })}
    </div>
  );
}
