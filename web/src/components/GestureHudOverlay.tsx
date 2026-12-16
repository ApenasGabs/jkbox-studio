import type { RefObject } from 'react';
import {
  formatGestureActionLabel,
  type GestureAction,
  type GestureContextMode,
  type GestureHudMode,
  type GesturePowerMode,
  LONG_RANGE_DIGITAL_ZOOM,
} from '../lib/gestureEngine';
import type { WebcamGestureStatus } from '../lib/useWebcamKioskInput';
import { AlertIcon, HandIcon, SkipIcon } from './Icons';

export interface GestureHudOverlayProps {
  enabled: boolean;
  hudMode: GestureHudMode;
  longRange?: boolean;
  context: GestureContextMode;
  status: WebcamGestureStatus;
  error: string | null;
  powerMode: GesturePowerMode;
  wakeProgress: number;
  dwellProgress: number;
  pendingAction: GestureAction | null;
  tooFar: boolean;
  fps: number;
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}

/**
 * Discreet PiP HUD for Kiosk hand-gesture navigation.
 * Defaults to privacy-first skeleton mode (renders 21 landmarks without showing raw camera video).
 */
export const GestureHudOverlay = ({
  enabled,
  hudMode,
  longRange = false,
  context,
  status,
  error,
  powerMode,
  wakeProgress,
  dwellProgress,
  pendingAction,
  tooFar,
  fps,
  videoRef,
  canvasRef,
}: GestureHudOverlayProps) => {
  if (!enabled) return null;

  const showPreviewBox =
    hudMode !== 'compact' && status === 'ready' && (powerMode === 'active' || wakeProgress > 0);
  const showRawVideo = hudMode === 'video' && showPreviewBox;
  const isSkipWarning = pendingAction === 'SKIP';

  return (
    <aside
      aria-label="Indicador de controle por gestos"
      data-kiosk-gesture-hud={powerMode}
      className="pointer-events-none fixed bottom-4 left-4 z-40 flex max-w-[220px] flex-col gap-1.5"
    >
      <div
        className={`relative overflow-hidden rounded-2xl border border-white/15 bg-zinc-950/85 shadow-2xl backdrop-blur-md transition-all ${
          showPreviewBox ? 'h-28 w-40 opacity-100' : 'h-0 w-0 border-0 opacity-0'
        }`}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          aria-hidden="true"
          style={
            longRange
              ? { transform: `scale(-${LONG_RANGE_DIGITAL_ZOOM}, ${LONG_RANGE_DIGITAL_ZOOM})` }
              : undefined
          }
          className={`h-full w-full object-cover transition-opacity ${
            longRange ? '' : '-scale-x-100 '
          }${showRawVideo ? 'opacity-80' : 'opacity-0'}`}
        />
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 h-full w-full -scale-x-100 object-cover"
        />
        {showPreviewBox && (
          <>
            <div className="absolute inset-x-2 top-1.5 flex items-center justify-between gap-1 text-[10px] font-semibold text-zinc-300">
              <span className="whitespace-nowrap rounded-full bg-black/60 px-1.5 py-0.5">
                {context === 'stage' ? 'Palco' : 'Catálogo'}
              </span>
              <span className="whitespace-nowrap rounded-full bg-black/60 px-1.5 py-0.5 font-mono">
                {hudMode === 'skeleton' ? 'Privado' : 'Vídeo'} · {fps}fps
              </span>
            </div>
            {longRange && (
              <span className="absolute bottom-1.5 left-2 whitespace-nowrap rounded-full bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-accent-2">
                Longa distância · 2m+
              </span>
            )}
          </>
        )}
      </div>

      <div className="flex flex-col gap-1 rounded-2xl border border-white/15 bg-zinc-950/85 px-3 py-2 text-xs text-zinc-100 shadow-xl backdrop-blur-md">
        {status === 'loading' && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300">
            <HandIcon className="h-3.5 w-3.5 text-zinc-300" />
            <span>Iniciando sensor offline…</span>
          </span>
        )}

        {status === 'error' && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-300" role="status">
            <AlertIcon className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>Câmera indisponível{error ? `: ${error}` : ''}</span>
          </span>
        )}

        {status === 'ready' && powerMode === 'standby' && (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                <HandIcon className="h-3.5 w-3.5 text-zinc-300" />
                <span>
                  {tooFar
                    ? 'Aproxime a mão da tela'
                    : wakeProgress > 0
                      ? 'Despertando gestos…'
                      : 'Gestos em espera (4 fps)'}
                </span>
              </span>
              {wakeProgress > 0 && <span className="font-mono text-accent-2">{wakeProgress}%</span>}
            </div>
            {wakeProgress > 0 ? (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-75"
                  style={{ width: `${wakeProgress}%` }}
                />
              </div>
            ) : (
              <span className="text-[10px] text-zinc-400">
                {longRange
                  ? 'Longa distância (~2m) · Segure palma aberta p/ ativar'
                  : 'Segure palma aberta perto da tela p/ ativar'}
              </span>
            )}
          </>
        )}

        {status === 'ready' && powerMode === 'active' && (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className={`inline-flex items-center gap-1.5 font-semibold ${isSkipWarning ? 'text-amber-300' : 'text-emerald-300'}`}>
                {tooFar ? (
                  'Aproxime a mão (anti-festa)'
                ) : pendingAction ? (
                  isSkipWarning ? (
                    <>
                      <SkipIcon className="h-3.5 w-3.5" />
                      <span>Segure p/ Pular…</span>
                    </>
                  ) : (
                    <>
                      <HandIcon className="h-3.5 w-3.5" />
                      <span>{formatGestureActionLabel(pendingAction)}</span>
                    </>
                  )
                ) : (
                  <>
                    <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span>Gestos ativos</span>
                  </>
                )}
              </span>
              {pendingAction && !tooFar && (
                <span className="font-mono text-[10px] text-zinc-300">{dwellProgress}%</span>
              )}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full transition-all duration-75 ${
                  isSkipWarning ? 'bg-amber-400' : 'bg-emerald-400'
                }`}
                style={{ width: `${tooFar ? 0 : dwellProgress}%` }}
              />
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
