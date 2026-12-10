import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type {
  DefaultStageView,
  KioskControl,
  KioskSettings,
  KioskSettingsPatch,
  KioskStageView,
  VideoMode,
} from '../lib/types';
import { ChevronDownIcon, ChevronRightIcon, VolumeIcon } from './Icons';

const STAGE_VIEWS: { id: KioskStageView; label: string }[] = [
  { id: 'cover', label: 'Capa' },
  { id: 'lyrics', label: 'Letra' },
  { id: 'video', label: 'Clipe' },
  { id: 'cinema', label: 'Cinema' },
];

const DEFAULT_VIEW_OPTIONS: { id: DefaultStageView; label: string }[] = [
  { id: 'cover', label: 'Capa' },
  { id: 'video', label: 'Clipe' },
  { id: 'video-lyrics', label: 'Clipe + Letra' },
  { id: 'lyrics', label: 'Letra' },
];

interface KioskRemoteControlsProps {
  onToast: (message: string, error?: boolean) => void;
  kioskSettings?: KioskSettings | null;
  videoMode?: VideoMode;
  onUpdateKioskSettings?: (patch: KioskSettingsPatch) => Promise<unknown>;
  volume?: number;
  onVolumeChange?: (volume: number) => void;
  /** Overrides the transport (tests). */
  send?: (control: KioskControl) => Promise<unknown>;
}

/** "Player & TV" (Host on /remote): drives the local player, stage and persistent TV display preferences. */
export function KioskRemoteControls({
  onToast,
  kioskSettings,
  videoMode,
  onUpdateKioskSettings,
  volume: controlledVolume,
  onVolumeChange,
  send = api.kioskControl,
}: KioskRemoteControlsProps) {
  const [uncontrolledVolume, setUncontrolledVolume] = useState(80);
  const volume = controlledVolume ?? uncontrolledVolume;
  const setVolume = onVolumeChange ?? setUncontrolledVolume;
  const [reactions, setReactions] = useState(kioskSettings?.reactionsEnabled ?? true);
  const [videoLyricsOverlay, setVideoLyricsOverlay] = useState(kioskSettings?.videoLyricsOverlay ?? false);
  const [defaultView, setDefaultView] = useState<DefaultStageView>(kioskSettings?.defaultStageView ?? 'cover');
  const [defaultViewOpen, setDefaultViewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const activeDefaultLabel = DEFAULT_VIEW_OPTIONS.find((o) => o.id === defaultView)?.label ?? 'Capa';

  useEffect(() => {
    if (!kioskSettings) return;
    setReactions(kioskSettings.reactionsEnabled);
    setVideoLyricsOverlay(kioskSettings.videoLyricsOverlay);
    setDefaultView(kioskSettings.defaultStageView);
  }, [kioskSettings]);

  const dispatch = async (control: KioskControl, ok?: string) => {
    setBusy(true);
    try {
      await send(control);
      if (ok) onToast(ok);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const persistSettings = async (patch: KioskSettingsPatch, ok: string) => {
    setBusy(true);
    try {
      if (onUpdateKioskSettings) {
        await onUpdateKioskSettings(patch);
      } else {
        await api.updateKioskSettings(patch);
      }
      onToast(ok);
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="glass flex flex-col gap-3 p-3" aria-label="Player e TV">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">Player &amp; TV</h3>
        <p className="text-xs text-zinc-400">Controla o player local e o palco da TV em tempo real.</p>
      </div>
      <label className="flex items-center gap-2 text-xs text-zinc-300">
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <VolumeIcon className="h-4 w-4 text-zinc-300" />
          <span>Volume da TV</span>
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={volume}
          aria-label="Volume do player local da TV"
          onChange={(e) => setVolume(Number(e.target.value))}
          onPointerUp={() => void dispatch({ action: 'volume', value: volume })}
          onKeyUp={() => void dispatch({ action: 'volume', value: volume })}
          className="min-h-11 min-w-0 flex-1 accent-[var(--color-accent,#9333ea)]"
        />
        <span className="w-8 shrink-0 text-right tabular-nums">{volume}</span>
      </label>
      <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Visualização do palco da TV">
        {STAGE_VIEWS.map((view) => (
          <button
            key={view.id}
            type="button"
            disabled={busy}
            onClick={() => void dispatch({ action: 'stage', value: view.id }, `TV: ${view.label}`)}
            className="min-h-11 rounded-lg bg-white/10 px-2 py-2 text-xs font-semibold hover:bg-white/20 disabled:opacity-50"
          >
            {view.label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2 border-t border-white/10 pt-2.5" data-stage-default-accordion="true">
        <button
          type="button"
          aria-expanded={defaultViewOpen}
          onClick={() => setDefaultViewOpen((open) => !open)}
          className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/15"
        >
          <span className="font-semibold text-zinc-200">Visualização padrão do palco</span>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-zinc-400">
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-zinc-200">
              {activeDefaultLabel}
            </span>
            {defaultViewOpen ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
          </span>
        </button>
        {defaultViewOpen && (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Visualização padrão do palco da TV">
              {DEFAULT_VIEW_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={defaultView === option.id}
                  onClick={() => {
                    setDefaultView(option.id);
                    setVideoLyricsOverlay(option.id === 'video-lyrics');
                    void persistSettings(
                      { defaultStageView: option.id, videoLyricsOverlay: option.id === 'video-lyrics' },
                      `Padrão do palco: ${option.label}`,
                    );
                  }}
                  className={`min-h-11 rounded-lg px-2.5 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    defaultView === option.id
                      ? 'bg-accent text-white'
                      : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {videoMode === 'off' && (
              <p className="text-[11px] text-zinc-400">
                Modo de clipe desativado no servidor — opções de Clipe usam fallback automático para Capa/Letra.
              </p>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={videoLyricsOverlay}
        disabled={busy}
        onClick={() => {
          const next = !videoLyricsOverlay;
          setVideoLyricsOverlay(next);
          void dispatch(
            { action: 'videoLyricsOverlay', value: next },
            next ? 'Legenda sobre o clipe ativada na TV' : 'Legenda sobre o clipe desativada na TV',
          );
        }}
        className="flex min-h-11 items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/15"
      >
        <span>Legenda sobre o clipe</span>
        <span className={videoLyricsOverlay ? 'text-emerald-300' : 'text-zinc-400'}>
          {videoLyricsOverlay ? 'Ligada' : 'Desligada'}
        </span>
      </button>

      <button
        type="button"
        role="switch"
        aria-checked={reactions}
        disabled={busy}
        onClick={() => {
          const next = !reactions;
          setReactions(next);
          void dispatch(
            { action: 'reactions', value: next },
            next ? 'Reações ao vivo ligadas na TV' : 'Reações ao vivo desligadas na TV',
          );
        }}
        className="flex min-h-11 items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/15"
      >
        <span>Reações ao vivo na TV</span>
        <span className={reactions ? 'text-emerald-300' : 'text-zinc-400'}>{reactions ? 'Ligadas' : 'Desligadas'}</span>
      </button>
    </section>
  );
}
