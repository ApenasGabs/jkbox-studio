import { useMemo } from 'react';
import { findActiveLineIndex, parseLrc } from '../lib/lrc';
import type { Track, TrackLyrics } from '../lib/types';
import { Cover } from './Cover';
import { ExplicitBadge } from './ExplicitBadge';
import { GenreBadges } from './GenreBadges';
import { SourceBadge } from './SourceBadge';

export interface PalcoVivoCoverStageProps {
  track: Track;
  requesterName: string;
  cinemaMode: boolean;
  playing: boolean;
  lyrics: TrackLyrics | null;
  currentTimeSec: number;
  explicitFilterBlockActive?: boolean;
}

/**
 * Boxless "Palco Vivo" centerpiece for Kiosk `cover` mode:
 * pairs the album cover + subtle peeking vinyl disc with Space Grotesk display typography
 * and a foreground synced-lyrics preview when LRC lines are available.
 */
export function PalcoVivoCoverStage({
  track,
  requesterName,
  cinemaMode,
  playing,
  lyrics,
  currentTimeSec,
  explicitFilterBlockActive = false,
}: PalcoVivoCoverStageProps) {
  const parsedLines = useMemo(() => parseLrc(lyrics?.syncedLrc), [lyrics?.syncedLrc]);
  const hasSynced = parsedLines.length > 0;
  const activeIndex = hasSynced ? findActiveLineIndex(parsedLines, currentTimeSec, lyrics?.offsetMs ?? 0) : -1;
  const activeLine = activeIndex >= 0 ? parsedLines[activeIndex] : null;
  const nextLine = activeIndex >= 0 && activeIndex + 1 < parsedLines.length ? parsedLines[activeIndex + 1] : null;

  return (
    <div
      data-testid="kiosk-palco-vivo-cover"
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-4 lg:gap-5"
    >
      {/* Album art + subtle vinyl disc silhouette */}
      <div
        className={`relative flex items-center justify-center lg:min-h-0 lg:w-full lg:flex-1 ${
          cinemaMode ? 'lg:max-h-[min(46vh,440px)]' : 'lg:max-h-[min(40vh,380px)]'
        }`}
      >
        <div className="relative flex items-center justify-center">
          {/* Peeking vinyl disc on md+ screens */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute -right-10 hidden aspect-square h-[88%] rounded-full border border-white/10 bg-[radial-gradient(circle_at_center,#1b1f2c_0%,#050506_46%,#12151f_68%,#050506_100%)] shadow-2xl transition-transform duration-700 motion-reduce:transition-none md:block ${
              playing ? 'translate-x-2' : 'translate-x-0'
            }`}
          >
            <div className="absolute inset-[34%] rounded-full border border-[color:var(--jk-amber)]/40 bg-[color:var(--jk-amber)]/20" />
            <div className="absolute inset-[46%] rounded-full bg-[color:var(--jk-ink)]" />
          </div>

          <Cover
            src={track.thumbnail}
            alt={track.title}
            className={`relative z-10 aspect-square rounded-3xl border border-white/10 shadow-[0_24px_60px_rgba(0,0,0,0.65)] lg:h-full lg:w-auto lg:max-w-full ${
              cinemaMode ? 'w-[min(52vh,80vw)]' : 'w-[min(44vh,74vw)]'
            }`}
          />
        </div>
      </div>

      {/* Boxless track metadata */}
      <div className="max-w-3xl shrink-0 px-2 text-center">
        <div className="flex items-center justify-center gap-2.5">
          {track.explicit && (
            <ExplicitBadge variant={explicitFilterBlockActive ? 'blocked' : 'default'} />
          )}
          <h1 className="jk-font-display text-3xl font-bold leading-tight tracking-tight text-white [overflow-wrap:anywhere] sm:text-4xl lg:text-5xl">
            {track.title}
          </h1>
        </div>
        <p className="mt-1.5 text-lg text-zinc-300 sm:text-xl">
          {track.artist}
          {track.album ? ` · ${track.album}` : ''}
          {track.year ? ` (${track.year})` : ''}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 text-sm text-zinc-400">
          <SourceBadge source={track.source} />
          <GenreBadges genre={track.genre} subgenre={track.subgenre} variant="kiosk-hero" />
          {explicitFilterBlockActive && (
            <span
              data-testid="palco-vivo-family-mode"
              className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-200"
            >
              Auto-DJ Modo Família
            </span>
          )}
          <span>pedido por {requesterName}</span>
        </div>

        {/* Boxless foreground synced-lyrics preview */}
        {hasSynced && activeLine ? (
          <div data-testid="palco-vivo-lyrics-preview" className="mt-4 space-y-1">
            <p className="jk-font-display text-lg font-semibold leading-snug text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.8)] sm:text-xl">
              {activeLine.text}
            </p>
            {nextLine ? (
              <p className="text-sm font-medium text-zinc-400 drop-shadow-[0_1px_6px_rgba(0,0,0,0.8)]">{nextLine.text}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
