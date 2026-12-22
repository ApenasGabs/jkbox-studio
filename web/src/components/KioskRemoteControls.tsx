import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type {
  DefaultStageView,
  KioskControl,
  KioskPowerStatus,
  KioskSettings,
  KioskSettingsPatch,
  KioskStageView,
  VideoMode,
} from '../lib/types';
import { ChevronDownIcon, ChevronRightIcon, PowerIcon, VolumeIcon } from './Icons';
import {
  clampLocalRadioDelaySec,
  formatLocalRadioDelaySec,
  LOCAL_RADIO_DEFAULT_DELAY_SEC,
  LOCAL_RADIO_DELAY_STEP_SEC,
  LOCAL_RADIO_MAX_DELAY_SEC,
  LOCAL_RADIO_MIN_DELAY_SEC,
  stepLocalRadioDelaySec,
} from '../lib/localRadioDelay';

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

const AUTO_STANDBY_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Desligado' },
  { value: 5, label: '5 min' },
  { value: 10, label: '10 min' },
  { value: 15, label: '15 min' },
  { value: 30, label: '30 min' },
  { value: 60, label: '60 min' },
];

interface KioskRemoteControlsProps {
  onToast: (message: string, error?: boolean) => void;
  kioskSettings?: KioskSettings | null;
  videoMode?: VideoMode;
  onUpdateKioskSettings?: (patch: KioskSettingsPatch) => Promise<unknown>;
  volume?: number;
  onVolumeChange?: (volume: number) => void;
  standby?: boolean;
  powerStatus?: KioskPowerStatus | null;
  onToggleStandby?: (on: boolean) => Promise<unknown>;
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
  standby: controlledStandby,
  powerStatus: controlledPowerStatus,
  onToggleStandby,
  send = api.kioskControl,
}: KioskRemoteControlsProps) {
  const [uncontrolledVolume, setUncontrolledVolume] = useState(80);
  const volume = controlledVolume ?? uncontrolledVolume;
  const setVolume = onVolumeChange ?? setUncontrolledVolume;
  const [reactions, setReactions] = useState(kioskSettings?.reactionsEnabled ?? true);
  const [videoLyricsOverlay, setVideoLyricsOverlay] = useState(kioskSettings?.videoLyricsOverlay ?? false);
  const [defaultView, setDefaultView] = useState<DefaultStageView>(kioskSettings?.defaultStageView ?? 'cover');
  const [autoStandbyMinutes, setAutoStandbyMinutes] = useState<number>(kioskSettings?.autoStandbyMinutes ?? 10);
  const [localRadioMode, setLocalRadioMode] = useState<boolean>(kioskSettings?.localRadioMode ?? false);
  const [localRadioDelaySec, setLocalRadioDelaySec] = useState<number>(
    clampLocalRadioDelaySec(kioskSettings?.localRadioDelaySec ?? LOCAL_RADIO_DEFAULT_DELAY_SEC),
  );
  const [fetchedPowerStatus, setFetchedPowerStatus] = useState<KioskPowerStatus | null>(null);
  const [defaultViewOpen, setDefaultViewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const activeDefaultLabel = DEFAULT_VIEW_OPTIONS.find((o) => o.id === defaultView)?.label ?? 'Capa';
  const effectivePowerStatus = controlledPowerStatus !== undefined ? controlledPowerStatus : fetchedPowerStatus;
  const effectiveStandby = controlledStandby ?? effectivePowerStatus?.standby ?? false;
  const powerUnavailable = effectivePowerStatus?.backend === 'none';

  useEffect(() => {
    if (controlledPowerStatus !== undefined) return;
    let cancelled = false;
    api
      .kioskPower()
      .then((status) => {
        if (!cancelled) setFetchedPowerStatus(status);
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[KioskRemoteControls] Falha ao carregar status de energia:', err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [controlledPowerStatus]);

  useEffect(() => {
    if (!kioskSettings) return;
    setReactions(kioskSettings.reactionsEnabled);
    setVideoLyricsOverlay(kioskSettings.videoLyricsOverlay);
    setDefaultView(kioskSettings.defaultStageView);
    setAutoStandbyMinutes(kioskSettings.autoStandbyMinutes ?? 10);
    setLocalRadioMode(Boolean(kioskSettings.localRadioMode));
    setLocalRadioDelaySec(
      clampLocalRadioDelaySec(kioskSettings.localRadioDelaySec ?? LOCAL_RADIO_DEFAULT_DELAY_SEC),
    );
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

  const handleStandbyToggle = async (nextOn: boolean) => {
    setBusy(true);
    try {
      if (onToggleStandby) {
        await onToggleStandby(nextOn);
      } else {
        await api.kioskStandby(nextOn);
        const status = await api.kioskPower().catch(() => null);
        if (status) setFetchedPowerStatus(status);
      }
      onToast(nextOn ? 'Tela em standby' : 'Tela ligada');
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-3" aria-label="Player e TV">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Player &amp; TV</h3>
          <p className="text-xs text-zinc-400">Controla o player local e o palco da TV em tempo real.</p>
        </div>
        {effectiveStandby && (
          <span
            data-testid="kiosk-controls-standby-badge"
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
          >
            <PowerIcon className="h-3 w-3" />
            <span>Tela em standby</span>
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-2.5">
        <button
          type="button"
          data-testid="kiosk-standby-toggle"
          disabled={busy || powerUnavailable}
          onClick={() => void handleStandbyToggle(!effectiveStandby)}
          className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
            effectiveStandby
              ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
              : 'border-white/15 bg-white/10 text-zinc-100 hover:bg-white/20'
          }`}
        >
          <PowerIcon className="h-4 w-4" />
          <span>{effectiveStandby ? 'Ligar tela' : 'Desligar tela'}</span>
        </button>
        {powerUnavailable && (
          <p data-testid="kiosk-power-unavailable-hint" className="text-[11px] text-zinc-400">
            Controle de energia da tela indisponível neste ambiente (nenhum backend DPMS/backlight/CEC detectado).
          </p>
        )}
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

      <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-2.5">
        <button
          type="button"
          role="switch"
          data-testid="kiosk-local-radio-toggle"
          aria-checked={localRadioMode}
          disabled={busy}
          onClick={() => {
            const next = !localRadioMode;
            setLocalRadioMode(next);
            void persistSettings(
              { localRadioMode: next },
              next ? 'Rádio local (Alexa) ativado — TV muda sincronizada com atraso' : 'Rádio local (Alexa) desativado',
            );
          }}
          className="flex min-h-11 items-center justify-between gap-2 text-left text-xs font-medium text-zinc-200"
        >
          <span className="font-semibold">Rádio local (Alexa)</span>
          <span className={localRadioMode ? 'font-semibold text-sky-300' : 'text-zinc-400'}>
            {localRadioMode ? 'Ligado' : 'Desligado'}
          </span>
        </button>
        <p className="text-[11px] text-zinc-400">
          TV muda (áudio segue como relógio da rádio) com vídeo e letra atrasados para acompanhar a Echo.
        </p>
        <div className="flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            data-testid="kiosk-local-radio-delay-dec"
            disabled={busy || localRadioDelaySec <= LOCAL_RADIO_MIN_DELAY_SEC}
            onClick={() => {
              const next = stepLocalRadioDelaySec(localRadioDelaySec, -LOCAL_RADIO_DELAY_STEP_SEC);
              setLocalRadioDelaySec(next);
              void persistSettings({ localRadioDelaySec: next }, `Atraso da TV: ${formatLocalRadioDelaySec(next)}`);
            }}
            aria-label="Diminuir atraso da TV em 0,5 segundo"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-semibold text-zinc-100 hover:bg-white/20 disabled:opacity-40"
          >
            −0,5s
          </button>
          <input
            type="range"
            data-testid="kiosk-local-radio-delay-slider"
            min={LOCAL_RADIO_MIN_DELAY_SEC}
            max={LOCAL_RADIO_MAX_DELAY_SEC}
            step={LOCAL_RADIO_DELAY_STEP_SEC}
            value={localRadioDelaySec}
            aria-label="Atraso de vídeo e letra na TV em segundos"
            onChange={(e) => setLocalRadioDelaySec(clampLocalRadioDelaySec(Number(e.target.value)))}
            onPointerUp={() =>
              void persistSettings(
                { localRadioDelaySec },
                `Atraso da TV: ${formatLocalRadioDelaySec(localRadioDelaySec)}`,
              )
            }
            onKeyUp={() =>
              void persistSettings(
                { localRadioDelaySec },
                `Atraso da TV: ${formatLocalRadioDelaySec(localRadioDelaySec)}`,
              )
            }
            className="min-h-11 min-w-0 flex-1 accent-sky-400"
          />
          <button
            type="button"
            data-testid="kiosk-local-radio-delay-inc"
            disabled={busy || localRadioDelaySec >= LOCAL_RADIO_MAX_DELAY_SEC}
            onClick={() => {
              const next = stepLocalRadioDelaySec(localRadioDelaySec, LOCAL_RADIO_DELAY_STEP_SEC);
              setLocalRadioDelaySec(next);
              void persistSettings({ localRadioDelaySec: next }, `Atraso da TV: ${formatLocalRadioDelaySec(next)}`);
            }}
            aria-label="Aumentar atraso da TV em 0,5 segundo"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-semibold text-zinc-100 hover:bg-white/20 disabled:opacity-40"
          >
            +0,5s
          </button>
          <span
            data-testid="kiosk-local-radio-delay-value"
            className="w-12 shrink-0 text-right text-xs font-semibold tabular-nums text-sky-200"
          >
            {formatLocalRadioDelaySec(localRadioDelaySec)}
          </span>
        </div>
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

      <div className="flex flex-col gap-1.5 border-t border-white/10 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-zinc-200">Standby automático</span>
          <span className="text-[11px] text-zinc-400">
            {autoStandbyMinutes === 0 ? 'Desligado' : `${autoStandbyMinutes} min sem tocar`}
          </span>
        </div>
        <p className="text-[11px] text-zinc-400">
          Atua quando sem tocar (inclusive em Acompanhar/Aguardando Spotify) e religa a tela ao ouvir música.
        </p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Standby automático da tela">
          {AUTO_STANDBY_OPTIONS.map((option) => {
            const active = autoStandbyMinutes === option.value;
            return (
              <button
                key={option.value}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() => {
                  setAutoStandbyMinutes(option.value);
                  void persistSettings(
                    { autoStandbyMinutes: option.value },
                    option.value === 0 ? 'Standby automático desligado' : `Standby automático: ${option.label}`,
                  );
                }}
                className={`min-h-11 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  active
                    ? 'border-white bg-white text-zinc-900'
                    : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
