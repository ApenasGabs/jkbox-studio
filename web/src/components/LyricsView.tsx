import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { findActiveLineIndex, formatOffsetMs, parseLrc } from '../lib/lrc';
import type { TrackLyrics } from '../lib/types';
import { AlertIcon, MusicNoteIcon, RefreshIcon } from './Icons';

interface LyricsViewProps {
  lyrics: TrackLyrics | null;
  loading: boolean;
  error: string | null;
  currentTimeSec: number;
  variant?: 'kiosk' | 'remote';
  immersive?: boolean;
  controlsHidden?: boolean;
  onRetry?: () => void;
  onAdjustOffset?: (deltaMs: number) => void;
  onResetOffset?: () => void;
  offsetBusy?: boolean;
  className?: string;
}

const FADE_MASK_STYLE = {
  maskImage: 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
  WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
} as const;

export function LyricsView({
  lyrics,
  loading,
  error,
  currentTimeSec,
  variant = 'kiosk',
  immersive = false,
  controlsHidden = false,
  onRetry,
  onAdjustOffset,
  onResetOffset,
  offsetBusy = false,
  className = '',
}: LyricsViewProps) {
  const isKiosk = variant === 'kiosk';
  const isRemote = variant === 'remote';
  const isImmersiveKiosk = isKiosk && immersive;
  const containerSurfaceClass = isImmersiveKiosk ? 'bg-black/25' : isRemote ? 'bg-transparent' : 'glass';
  const containerRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLParagraphElement | null)[]>([]);
  const pauseTimerRef = useRef<number | null>(null);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);

  const parsedLines = useMemo(() => parseLrc(lyrics?.syncedLrc), [lyrics?.syncedLrc]);
  const hasSynced = parsedLines.length > 0;
  const activeIndex = hasSynced ? findActiveLineIndex(parsedLines, currentTimeSec, lyrics?.offsetMs ?? 0) : -1;
  lineRefs.current.length = parsedLines.length;

  const scrollToActive = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      const container = containerRef.current;
      if (!container) return;
      if (activeIndex < 0) {
        container.scrollTo({ top: 0, behavior });
        return;
      }
      const el = lineRefs.current[activeIndex];
      if (!el) return;
      const targetTop = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
      container.scrollTo({ top: Math.max(0, targetTop), behavior });
    },
    [activeIndex],
  );

  // Reset scroll state when switching tracks.
  useEffect(() => {
    setAutoScrollPaused(false);
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    containerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [lyrics?.trackId]);

  useEffect(() => {
    if (!hasSynced || autoScrollPaused) return;
    scrollToActive('smooth');
  }, [hasSynced, autoScrollPaused, activeIndex, scrollToActive]);

  useEffect(() => {
    return () => {
      if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
    };
  }, []);

  const handleUserScrollIntent = () => {
    setAutoScrollPaused(true);
    if (pauseTimerRef.current) window.clearTimeout(pauseTimerRef.current);
    pauseTimerRef.current = window.setTimeout(() => setAutoScrollPaused(false), 5000);
  };

  const resumeAutoScroll = () => {
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    setAutoScrollPaused(false);
    scrollToActive('smooth');
  };

  if (loading) {
    return (
      <div
        data-kiosk-stage={isImmersiveKiosk ? 'lyrics' : undefined}
        className={`${containerSurfaceClass} flex flex-col items-center justify-center gap-3 p-6 text-center ${className}`}
      >
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        <p className="text-sm text-zinc-300">Buscando letra…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        data-kiosk-stage={isImmersiveKiosk ? 'lyrics' : undefined}
        className={`${containerSurfaceClass} flex flex-col items-center justify-center gap-3 p-6 text-center ${className}`}
      >
        <AlertIcon className="h-8 w-8 text-amber-300" />
        <p className="font-semibold text-red-300">Não foi possível carregar a letra</p>
        <p className="text-xs text-zinc-400">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-4 py-2 text-sm font-semibold hover:bg-white/20"
          >
            Tentar novamente
          </button>
        )}
      </div>
    );
  }

  if (!lyrics) return null;

  const plainParagraphs = lyrics.plainLyrics
    ? lyrics.plainLyrics.replace(/\r\n/g, '\n').split('\n')
    : [];

  return (
    <div
      data-kiosk-stage={isImmersiveKiosk ? 'lyrics' : undefined}
      className={`${containerSurfaceClass} relative flex flex-col overflow-hidden ${className}`}
    >
      {hasSynced ? (
        <div className="relative min-h-0 flex-1">
          <div
            ref={containerRef}
            onWheel={handleUserScrollIntent}
            onTouchStart={handleUserScrollIntent}
            style={FADE_MASK_STYLE}
            className={`relative h-full overflow-y-auto scroll-smooth ${
              isImmersiveKiosk
                ? 'px-6 py-[36vh] sm:px-12 lg:px-20 lg:py-[40vh]'
                : isKiosk
                  ? 'px-5 py-24 sm:px-8 sm:py-32'
                  : 'px-4 py-20'
            }`}
          >
            {activeIndex === -1 && (
              <p
                className={`mb-5 inline-flex items-center gap-2 font-semibold tracking-[0.25em] text-accent-2/80 ${
                  isImmersiveKiosk
                    ? 'mx-auto w-full max-w-5xl text-xl sm:text-2xl lg:text-3xl'
                    : isKiosk
                      ? 'text-base sm:text-lg'
                      : 'text-sm'
                }`}
              >
                <MusicNoteIcon className="h-5 w-5" />
                <span>•••</span>
              </p>
            )}
            <div
              className={
                isImmersiveKiosk
                  ? 'mx-auto flex w-full max-w-5xl flex-col gap-6 sm:gap-7 lg:gap-8'
                  : isKiosk
                    ? 'flex flex-col gap-5 sm:gap-6'
                    : 'flex flex-col gap-3.5'
              }
            >
              {parsedLines.map((line, index) => {
                const isActive = index === activeIndex;
                const isPast = activeIndex >= 0 && index < activeIndex;
                return (
                  <p
                    key={`${line.timeSec}-${index}`}
                    ref={(el) => {
                      lineRefs.current[index] = el;
                    }}
                    aria-current={isActive ? 'true' : undefined}
                    className={`transition-all duration-300 ease-out [overflow-wrap:anywhere] ${
                      isImmersiveKiosk
                        ? isActive
                          ? 'origin-left scale-[1.03] text-3xl font-extrabold leading-snug text-white drop-shadow-[0_0_28px_rgba(168,85,247,0.5)] sm:text-4xl lg:text-5xl'
                          : isPast
                            ? 'text-2xl font-semibold leading-snug text-white/30 sm:text-3xl lg:text-4xl'
                            : 'text-2xl font-semibold leading-snug text-white/55 sm:text-3xl lg:text-4xl'
                        : isKiosk
                          ? isActive
                            ? 'origin-left scale-[1.02] text-2xl font-extrabold leading-snug text-white drop-shadow-[0_0_24px_rgba(168,85,247,0.45)] sm:text-3xl lg:text-4xl'
                            : isPast
                              ? 'text-xl font-semibold leading-snug text-white/30 sm:text-2xl lg:text-3xl'
                              : 'text-xl font-semibold leading-snug text-white/55 sm:text-2xl lg:text-3xl'
                          : isActive
                            ? 'jk-font-display text-xl font-bold leading-snug text-white drop-shadow-[0_0_18px_rgba(245,165,36,0.35)] sm:text-2xl'
                            : isPast
                              ? 'text-base font-medium leading-snug text-white/35'
                              : 'text-base font-medium leading-snug text-white/65'
                    }`}
                  >
                    {line.text}
                  </p>
                );
              })}
            </div>
          </div>

          {autoScrollPaused && (
            <button
              type="button"
              onClick={resumeAutoScroll}
              className={`absolute left-1/2 z-20 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/15 bg-panel/90 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur hover:bg-panel ${
                isImmersiveKiosk ? 'bottom-52' : 'bottom-3'
              }`}
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              <span>Acompanhar letra</span>
            </button>
          )}
        </div>
      ) : plainParagraphs.length > 0 ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className={`flex items-center justify-between border-b border-white/10 text-xs text-zinc-400 ${
              isImmersiveKiosk ? 'px-6 pb-2 pt-24 lg:px-12 lg:pt-28' : 'px-4 py-2'
            }`}
          >
            <span>Letra sem sincronização</span>
            <span>Role manualmente</span>
          </div>
          <div
            className={`min-h-0 flex-1 overflow-y-auto ${
              isImmersiveKiosk
                ? 'px-6 py-6 pb-40 sm:px-12 lg:px-20'
                : isKiosk
                  ? 'space-y-3 px-6 py-5 sm:px-8'
                  : 'space-y-2.5 px-4 py-4'
            }`}
          >
            <div className={isImmersiveKiosk ? 'mx-auto w-full max-w-5xl space-y-4' : 'space-y-3'}>
              {plainParagraphs.map((line, index) =>
                line.trim() ? (
                  <p
                    key={index}
                    className={`[overflow-wrap:anywhere] ${
                      isImmersiveKiosk
                        ? 'text-lg leading-relaxed text-zinc-200 sm:text-2xl lg:text-3xl'
                        : isKiosk
                          ? 'text-lg leading-relaxed text-zinc-200 sm:text-xl lg:text-2xl'
                          : 'text-base leading-relaxed text-zinc-200'
                    }`}
                  >
                    {line}
                  </p>
                ) : (
                  <div key={index} className="h-3" aria-hidden="true" />
                ),
              )}
            </div>
          </div>
        </div>
      ) : lyrics.instrumental ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <MusicNoteIcon className={isImmersiveKiosk ? 'h-14 w-14 text-purple-300' : isKiosk ? 'h-12 w-12 text-purple-300' : 'h-10 w-10 text-purple-300'} />
          <p className={isImmersiveKiosk ? 'text-3xl font-bold' : isKiosk ? 'text-2xl font-bold' : 'text-lg font-bold'}>
            Faixa instrumental
          </p>
          <p className="max-w-sm text-sm text-zinc-400">Aproveite o som — esta música não possui letra.</p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <MusicNoteIcon className={isImmersiveKiosk ? 'h-14 w-14 text-purple-300' : isKiosk ? 'h-12 w-12 text-purple-300' : 'h-10 w-10 text-purple-300'} />
          <p className={isImmersiveKiosk ? 'text-3xl font-bold' : isKiosk ? 'text-2xl font-bold' : 'text-lg font-bold'}>
            Letra não disponível
          </p>
          <p className="max-w-sm text-sm text-zinc-400">
            Não encontramos letra para esta faixa.
            {isKiosk && ' Você pode adicionar um arquivo .lrc com o mesmo nome da faixa em ./data/music.'}
          </p>
        </div>
      )}

      {hasSynced && (isKiosk || lyrics.source !== 'none') && (
        <div
          className={
            isImmersiveKiosk
              ? `absolute bottom-40 left-1/2 z-20 flex -translate-x-1/2 flex-wrap items-center justify-center gap-3 rounded-full border border-white/15 bg-black/70 px-4 py-1.5 text-xs text-zinc-300 shadow-xl backdrop-blur-md transition-opacity duration-300 ${
                  controlsHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
                }`
              : 'flex flex-wrap items-center justify-between gap-2 border-t border-[color:var(--jk-hairline)] px-2 py-2 text-xs text-zinc-400 sm:px-3'
          }
        >
          <span className="uppercase tracking-wider">
            {lyrics.source === 'local' ? 'Arquivo .lrc' : lyrics.source === 'lrclib' ? 'LRCLIB' : ''}
          </span>
          {onAdjustOffset && (
            <div className="flex items-center gap-1.5">
              <span className="hidden text-zinc-400 sm:inline">Sincronia:</span>
              <button
                type="button"
                disabled={offsetBusy}
                onClick={() => onAdjustOffset(-500)}
                aria-label="Atrasar letra 500ms"
                title="Atrasar letra 500ms"
                className="rounded-lg bg-white/10 px-2 py-1 font-mono text-zinc-200 transition hover:bg-white/20 disabled:opacity-50"
              >
                -500ms
              </button>
              <button
                type="button"
                disabled={offsetBusy || lyrics.offsetMs === 0 || !onResetOffset}
                onClick={onResetOffset}
                title={lyrics.offsetMs !== 0 ? 'Clique para zerar sincronia' : 'Sincronia atual'}
                className={`min-w-14 rounded-lg px-2 py-1 text-center font-mono ${
                  lyrics.offsetMs === 0
                    ? 'text-zinc-400'
                    : 'bg-accent/20 text-accent-2 hover:bg-accent/30'
                }`}
              >
                {formatOffsetMs(lyrics.offsetMs)}
              </button>
              <button
                type="button"
                disabled={offsetBusy}
                onClick={() => onAdjustOffset(500)}
                aria-label="Adiantar letra 500ms"
                title="Adiantar letra 500ms"
                className="rounded-lg bg-white/10 px-2 py-1 font-mono text-zinc-200 transition hover:bg-white/20 disabled:opacity-50"
              >
                +500ms
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
