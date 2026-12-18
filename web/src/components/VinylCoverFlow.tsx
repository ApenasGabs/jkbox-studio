import { useEffect, useMemo, useState } from 'react';
import { formatTime } from '../lib/format';
import type { SearchResult, Track } from '../lib/types';
import { Cover } from './Cover';
import { ChevronRightIcon, DiscIcon, PauseIcon, PlayIcon, QueueIcon } from './Icons';

export interface VinylCoverFlowProps {
  tracks: SearchResult[];
  loading?: boolean;
  filterQuery?: string;
  addingKey: string | null;
  addingNextKey?: string | null;
  onPlayNow: (track: SearchResult) => void;
  onAddToQueue: (track: SearchResult) => void;
}

function trackKey(track: SearchResult): string {
  return `${track.source}:${track.sourceId}`;
}

/**
 * Kiosk "Estante de Vinil" Cover Flow discovery stage:
 * showcases the focused album/track in the center with adjacent covers arranged in soft 3D depth,
 * respecting `prefers-reduced-motion` and providing quick Tocar / + Fila actions.
 */
export function VinylCoverFlow({
  tracks,
  loading = false,
  filterQuery = '',
  addingKey,
  addingNextKey = null,
  onPlayNow,
  onAddToQueue,
}: VinylCoverFlowProps) {
  const filteredTracks = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album?.toLowerCase().includes(q) ?? false),
    );
  }, [tracks, filterQuery]);

  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex((prev) => {
      if (filteredTracks.length === 0) return 0;
      return Math.min(prev, filteredTracks.length - 1);
    });
  }, [filteredTracks.length]);

  const safeIndex = filteredTracks.length === 0 ? 0 : Math.min(activeIndex, filteredTracks.length - 1);
  const activeTrack = filteredTracks[safeIndex] ?? null;

  const step = (delta: number) => {
    if (filteredTracks.length === 0) return;
    setActiveIndex((prev) => Math.max(0, Math.min(filteredTracks.length - 1, prev + delta)));
  };

  if (loading && tracks.length === 0) {
    return (
      <div data-testid="vinyl-cover-flow-loading" className="flex min-h-[280px] flex-col items-center justify-center gap-3 py-10">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-[color:var(--jk-amber)] border-t-transparent" />
        <p className="text-sm text-zinc-400">Organizando a estante de vinil…</p>
      </div>
    );
  }

  if (!activeTrack) {
    return (
      <div
        data-testid="vinyl-cover-flow-empty"
        className="flex min-h-[240px] flex-col items-center justify-center gap-2 border-y border-[color:var(--jk-hairline)] py-10 text-center"
      >
        <DiscIcon className="h-9 w-9 text-zinc-500" />
        <p className="jk-font-display text-base font-semibold text-zinc-200">
          {filterQuery.trim() ? 'Nenhuma faixa encontrada na estante' : 'Acervo local vazio'}
        </p>
        <p className="text-xs text-zinc-400">
          {filterQuery.trim()
            ? 'Tente outro termo de busca ou explore as abas do acervo.'
            : 'Adicione músicas pelo controle remoto para vê-las na estante.'}
        </p>
      </div>
    );
  }

  const visibleOffsets = [-2, -1, 0, 1, 2];
  const key = trackKey(activeTrack);
  const isAdding = addingKey === key;
  const isAddingNext = addingNextKey === key;

  return (
    <section
      data-testid="vinyl-cover-flow"
      aria-label="Estante de Vinil Cover Flow"
      className="flex flex-col items-center gap-5 py-2"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          step(-1);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          step(1);
        }
      }}
    >
      {/* Cover Flow Carousel */}
      <div className="relative flex w-full items-center justify-center gap-2 overflow-hidden py-4 [perspective:1100px]">
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={safeIndex <= 0}
          aria-label="Capa anterior na estante"
          className="z-30 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-[color:var(--jk-hairline)] bg-white/10 text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-30 motion-reduce:transition-none"
        >
          <ChevronRightIcon className="h-5 w-5 rotate-180" />
        </button>

        <div className="relative flex h-[220px] flex-1 items-center justify-center sm:h-[260px]">
          {visibleOffsets.map((offset) => {
            const idx = safeIndex + offset;
            const item = filteredTracks[idx];
            if (!item) return null;

            const isCenter = offset === 0;
            const absOffset = Math.abs(offset);
            const translateX = offset * 124;
            const scale = isCenter ? 1 : absOffset === 1 ? 0.8 : 0.64;
            const rotateY = offset === 0 ? 0 : offset < 0 ? 22 : -22;
            const opacity = isCenter ? 1 : absOffset === 1 ? 0.72 : 0.36;
            const zIndex = 30 - absOffset * 10;

            return (
              <button
                key={`${trackKey(item)}-${idx}`}
                type="button"
                data-testid={isCenter ? 'cover-flow-center' : `cover-flow-item-${offset}`}
                aria-label={`${item.title} — ${item.artist}`}
                aria-current={isCenter ? 'true' : undefined}
                onClick={() => (isCenter ? onPlayNow(item) : setActiveIndex(idx))}
                style={{
                  transform: `translateX(${translateX}px) scale(${scale}) rotateY(${rotateY}deg)`,
                  opacity,
                  zIndex,
                }}
                className={`group absolute flex aspect-square h-[196px] items-center justify-center rounded-2xl transition-all duration-300 motion-reduce:transform-none motion-reduce:transition-none sm:h-[232px] ${
                  isCenter
                    ? 'shadow-[0_24px_56px_rgba(0,0,0,0.75)] ring-2 ring-[color:var(--jk-amber)]/70'
                    : 'hidden shadow-xl sm:flex'
                }`}
              >
                <Cover
                  src={item.thumbnail}
                  alt={item.title}
                  className="h-full w-full rounded-2xl object-cover"
                />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => step(1)}
          disabled={safeIndex >= filteredTracks.length - 1}
          aria-label="Próxima capa na estante"
          className="z-30 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-[color:var(--jk-hairline)] bg-white/10 text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-30 motion-reduce:transition-none"
        >
          <ChevronRightIcon className="h-5 w-5" />
        </button>
      </div>

      {/* Focused Track Details & Quick Actions */}
      <div className="flex max-w-xl flex-col items-center gap-3 text-center">
        <div>
          <h3 className="jk-font-display text-xl font-bold leading-tight text-white [overflow-wrap:anywhere] sm:text-2xl">
            {activeTrack.title}
          </h3>
          <p className="mt-0.5 text-sm text-zinc-300">
            {activeTrack.artist}
            {activeTrack.album ? ` · ${activeTrack.album}` : ''}
            {activeTrack.durationSec ? (
              <span className="jk-font-mono ml-2 text-xs text-zinc-400">{formatTime(activeTrack.durationSec)}</span>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            data-testid="cover-flow-play-now"
            disabled={isAddingNext}
            onClick={() => onPlayNow(activeTrack)}
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[color:var(--jk-amber)] px-5 py-2 text-sm font-semibold text-[color:var(--jk-amber-ink)] shadow-lg transition hover:brightness-110 disabled:opacity-60"
          >
            <PlayIcon className="h-4 w-4" />
            <span>{isAddingNext ? 'Preparando…' : 'Tocar em seguida'}</span>
          </button>

          <button
            type="button"
            data-testid="cover-flow-add-queue"
            disabled={isAdding}
            onClick={() => onAddToQueue(activeTrack)}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[color:var(--jk-hairline)] bg-white/10 px-5 py-2 text-sm font-semibold text-white transition hover:bg-white/20 disabled:opacity-60"
          >
            <QueueIcon className="h-4 w-4" />
            <span>{isAdding ? 'Adicionando…' : '+ Fila'}</span>
          </button>
        </div>

        <p className="jk-font-mono text-[11px] text-zinc-400">
          {safeIndex + 1} / {filteredTracks.length}
        </p>
      </div>
    </section>
  );
}

export interface VinylPeekBarProps {
  track: Track;
  playing: boolean;
  progressPct: number;
  isSpotifyFollow?: boolean;
  onTogglePlay: () => void;
  onReturnToStage: () => void;
}

/**
 * Discrete frosted-glass mini-player ("Vinyl Peek") shown while browsing the Estante de Vinil,
 * keeping the current playing track visible with a 1-tap return to Palco Vivo.
 */
export function VinylPeekBar({
  track,
  playing,
  progressPct,
  isSpotifyFollow = false,
  onTogglePlay,
  onReturnToStage,
}: VinylPeekBarProps) {
  return (
    <div
      data-testid="vinyl-peek-bar"
      className="jk-glass relative flex shrink-0 items-center justify-between gap-3 overflow-hidden rounded-2xl px-3 py-2"
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-0.5 bg-white/10"
      >
        <div
          className="h-full bg-[color:var(--jk-amber)] transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
        />
      </div>

      <div className="flex min-w-0 items-center gap-3">
        <Cover src={track.thumbnail} alt={track.title} className="h-10 w-10 shrink-0 rounded-xl" />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{track.title}</p>
          <p className="truncate text-xs text-zinc-400">{track.artist}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {!isSpotifyFollow ? (
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={playing ? 'Pausar faixa atual' : 'Retomar faixa atual'}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
          >
            {playing ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="h-4 w-4" />}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onReturnToStage}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-[color:var(--jk-hairline)] bg-white/10 px-3.5 text-xs font-semibold text-white transition hover:bg-white/20"
        >
          <span>Palco Vivo</span>
        </button>
      </div>
    </div>
  );
}
