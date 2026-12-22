import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  describeSpotifyConnectError,
  spotifyDeviceDisambiguator,
  spotifyDeviceLabel,
} from '../lib/spotifyConnect';
import type { AppConfig, PlaybackOutput, SpotifyDevice } from '../lib/types';
import { formatRateLimitDuration, useSpotifyRateLimitCountdown } from '../lib/useSpotifyRateLimit';
import { useSpotifyVolumeControl } from '../lib/useSpotifyVolume';
import { EyeIcon, MonitorIcon, RefreshIcon, SpeakerIcon, SpotifyDeviceIcon, VolumeDownIcon, VolumeUpIcon } from './Icons';

interface SpotifyConnectSelectorProps {
  config: AppConfig | null;
  playbackOutput: PlaybackOutput;
  volume: number;
  onVolumeChange: (volume: number) => void;
  onToast?: (message: string, error?: boolean) => void;
}

export function SpotifyConnectSelector({
  config,
  playbackOutput,
  volume,
  onVolumeChange,
  onToast,
}: SpotifyConnectSelectorProps) {
  const [devices, setDevices] = useState<SpotifyDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [speakerPanelOpen, setSpeakerPanelOpen] = useState(playbackOutput.type === 'spotify');
  const [errorInfo, setErrorInfo] = useState<{ message: string; code?: string } | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const prevOutputTypeRef = useRef(playbackOutput.type);
  const onVolumeChangeRef = useRef(onVolumeChange);
  onVolumeChangeRef.current = onVolumeChange;

  const spotify = config?.spotify;
  const rateLimitRemainingSec = useSpotifyRateLimitCountdown(spotify);
  const canQueryDevices = Boolean(spotify?.configured && spotify.connected && spotify.playbackAuthorized);
  const canFollowSpotify = Boolean(
    spotify?.configured && spotify.connected && (spotify.playbackReadAuthorized ?? spotify.playbackAuthorized),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (playbackOutput.type === 'spotify') {
      setSpeakerPanelOpen(true);
    } else if (prevOutputTypeRef.current === 'spotify') {
      setSpeakerPanelOpen(false);
    }
    prevOutputTypeRef.current = playbackOutput.type;
  }, [playbackOutput.type]);

  const loadDevices = useCallback(async (forceRefresh = false) => {
    const reqSeq = ++loadSeqRef.current;
    if (!canQueryDevices) {
      setDevices([]);
      return;
    }
    setLoading(true);
    setErrorInfo(null);
    try {
      const res = await api.spotifyDevices(forceRefresh);
      if (!mountedRef.current || reqSeq !== loadSeqRef.current) return;
      setDevices(res.devices);
      const outputDeviceId = res.playbackOutput.type === 'spotify' ? res.playbackOutput.deviceId : null;
      if (outputDeviceId) {
        const active = res.devices.find((d) => d.id === outputDeviceId);
        if (active?.volumePercent != null) {
          onVolumeChangeRef.current(active.volumePercent);
        }
      }
    } catch (err) {
      if (!mountedRef.current || reqSeq !== loadSeqRef.current) return;
      setErrorInfo(describeSpotifyConnectError(err));
    } finally {
      if (mountedRef.current && reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [canQueryDevices]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const selectDevice = async (deviceId: string | null, label: string) => {
    setSwitchingId(deviceId ?? 'local');
    setErrorInfo(null);
    if (deviceId === null) {
      setSpeakerPanelOpen(false);
    }
    try {
      const res = await api.setSpotifyDevice(deviceId);
      const selected = deviceId ? devices.find((d) => d.id === deviceId) : null;
      if (selected?.volumePercent != null) {
        onVolumeChangeRef.current(selected.volumePercent);
      }
      onToast?.(
        res.playbackOutput.type === 'local'
          ? 'Modo Local ativado — som e vídeo direto nesta tela'
          : `Tocando em ${label} via Spotify Connect`,
      );
      if (canQueryDevices) {
        void loadDevices();
      }
    } catch (err) {
      const info = describeSpotifyConnectError(err);
      setErrorInfo(info);
      onToast?.(info.message, true);
    } finally {
      setSwitchingId(null);
    }
  };

  const selectFollowMode = async () => {
    setSwitchingId('spotify_follow');
    setErrorInfo(null);
    setSpeakerPanelOpen(false);
    try {
      await api.setSpotifyFollow();
      onToast?.('Modo Espelho ativado — exibindo vídeos e baixando sem interferir');
    } catch (err) {
      const info = describeSpotifyConnectError(err);
      setErrorInfo(info);
      onToast?.(info.message, true);
    } finally {
      setSwitchingId(null);
    }
  };

  const openSpeakersPanel = () => {
    setSpeakerPanelOpen(true);
    if (canQueryDevices && !loading && devices.length === 0) {
      void loadDevices();
    }
  };

  const handleVolumeError = useCallback(
    (info: { message: string; code?: string }) => {
      setErrorInfo(info);
      onToast?.(info.message, true);
    },
    [onToast],
  );
  const applyVolume = useSpotifyVolumeControl(onVolumeChange, handleVolumeError);

  const activeSpotifyDevice =
    playbackOutput.type === 'spotify' ? devices.find((d) => d.id === playbackOutput.deviceId) : undefined;
  const activeSpotifyLabel =
    playbackOutput.type === 'spotify'
      ? activeSpotifyDevice
        ? (() => {
            const d = spotifyDeviceDisambiguator(activeSpotifyDevice, devices);
            return d ? `${activeSpotifyDevice.name} (${d})` : activeSpotifyDevice.name;
          })()
        : playbackOutput.deviceName
      : null;
  const showSpeakersPanel = playbackOutput.type === 'spotify' || speakerPanelOpen;

  return (
    <section
      className="flex flex-col gap-3 border-b border-[color:var(--jk-hairline)] pb-5"
      aria-label="Modo"
      data-testid="playback-mode-selector"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="jk-font-display text-base font-semibold tracking-tight text-zinc-100">Modo</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
            Escolha se a jukebox espelha o Spotify, toca localmente ou envia o som para alto-falantes Spotify.
          </p>
        </div>
      </div>

      {spotify?.configured && rateLimitRemainingSec > 0 && (
        <div
          role="status"
          data-testid="spotify-connect-rate-limit-banner"
          className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-200"
        >
          Spotify em cooldown (429): aguardando {formatRateLimitDuration(rateLimitRemainingSec)} para retomar consultas. YouTube e Acervo Local seguem normais.
        </div>
      )}

      {spotify?.configured && !spotify.connected && (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3 text-xs text-zinc-300">
          <p>Conecte uma conta Spotify Premium para usar o modo Espelho ou enviar o áudio para caixas Wi-Fi e TVs.</p>
          <a
            href={api.spotifyAuthUrl()}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-green-500 px-3 py-2 text-center font-semibold text-black transition hover:brightness-105"
          >
            Conectar Spotify
          </a>
        </div>
      )}

      {spotify?.configured && spotify.connected && !spotify.playbackAuthorized && (
        <div className="flex flex-col gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-100">
          <p>
            Sua conexão Spotify ainda não possui permissão de playback para controlar caixas Spotify Connect.
          </p>
          <a
            href={api.spotifyAuthUrl()}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-amber-400 px-3 py-2 text-center font-semibold text-zinc-950 transition hover:brightness-105"
          >
            Reconectar Spotify
          </a>
        </div>
      )}

      {errorInfo && (
        <div
          role="alert"
          className={`flex flex-col gap-2 rounded-xl border px-3 py-2 text-xs ${
            errorInfo.code === 'PREMIUM_REQUIRED'
              ? 'border-amber-400/40 bg-amber-500/15 text-amber-100'
              : 'border-red-400/35 bg-red-500/15 text-red-200'
          }`}
        >
          <p>{errorInfo.message}</p>
          {errorInfo.code === 'INSUFFICIENT_SCOPE' && (
            <a
              href={api.spotifyAuthUrl()}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-amber-400 px-3 py-2 text-center font-semibold text-zinc-950"
            >
              Reconectar Spotify
            </a>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2" role="group" aria-label="Opções de modo de reprodução">
        <button
          type="button"
          data-testid="spotify-follow-button"
          aria-pressed={playbackOutput.type === 'spotify_follow'}
          onClick={() => void selectFollowMode()}
          disabled={!canFollowSpotify || switchingId !== null}
          className={`flex min-h-11 min-w-11 items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
            playbackOutput.type === 'spotify_follow'
              ? 'border-emerald-400/70 bg-emerald-500/20 text-white'
              : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]'
          } disabled:cursor-not-allowed disabled:opacity-50`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <EyeIcon className="h-5 w-5 shrink-0 text-emerald-300" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">Espelho</p>
              <p className="truncate text-[11px] text-zinc-400">
                {!canFollowSpotify
                  ? 'Conecte o Spotify para acompanhar sem interferir'
                  : playbackOutput.type === 'spotify_follow' && playbackOutput.deviceName
                    ? `Observando ${playbackOutput.deviceName} · padrão ao ligar`
                    : 'Acompanha o Spotify, exibe clipes e acorda a tela ao tocar'}
              </p>
            </div>
          </div>
          {playbackOutput.type === 'spotify_follow' && (
            <span
              data-testid="spotify-active-output"
              className="shrink-0 rounded-full bg-emerald-400 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-950"
            >
              Ativo
            </span>
          )}
        </button>

        <button
          type="button"
          data-testid="playback-mode-local-button"
          aria-pressed={playbackOutput.type === 'local'}
          onClick={() => void selectDevice(null, 'Local')}
          disabled={switchingId !== null}
          className={`flex min-h-11 min-w-11 items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
            playbackOutput.type === 'local'
              ? 'border-accent bg-accent/20 text-white'
              : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]'
          } disabled:cursor-not-allowed disabled:opacity-50`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <MonitorIcon className="h-5 w-5 shrink-0 text-purple-300" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">Local</p>
              <p className="truncate text-[11px] text-zinc-400">Áudio e clipe direto neste equipamento</p>
            </div>
          </div>
          {playbackOutput.type === 'local' && (
            <span
              data-testid="spotify-active-output"
              className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
            >
              Ativo
            </span>
          )}
        </button>

        <button
          type="button"
          data-testid="playback-mode-spotify-button"
          aria-pressed={playbackOutput.type === 'spotify' || speakerPanelOpen}
          aria-expanded={showSpeakersPanel}
          onClick={openSpeakersPanel}
          disabled={switchingId !== null}
          className={`flex min-h-11 min-w-11 items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
            playbackOutput.type === 'spotify' || speakerPanelOpen
              ? 'border-green-400/70 bg-green-500/20 text-white'
              : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]'
          } disabled:cursor-not-allowed disabled:opacity-50`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SpeakerIcon className="h-5 w-5 shrink-0 text-green-300" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">Alto-falantes Spotify</p>
              <p className="truncate text-[11px] text-zinc-400">
                {playbackOutput.type === 'spotify' && activeSpotifyLabel
                  ? `Tocando em ${activeSpotifyLabel} · Spotify Connect`
                  : canQueryDevices
                    ? 'Enviar áudio para caixas Wi-Fi ou TVs via Spotify Connect'
                    : 'Requer conta Spotify Premium conectada'}
              </p>
            </div>
          </div>
          {playbackOutput.type === 'spotify' ? (
            <span
              data-testid="spotify-active-output"
              className="shrink-0 rounded-full bg-green-500 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black"
            >
              Ativo
            </span>
          ) : speakerPanelOpen ? (
            <span className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-200">
              Escolher
            </span>
          ) : null}
        </button>
      </div>

      {showSpeakersPanel && (
        <div
          data-testid="spotify-speakers-panel"
          className="flex flex-col gap-2.5 rounded-xl border border-white/10 bg-black/20 p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-zinc-200">Alto-falantes disponíveis</p>
            {canQueryDevices && (
              <button
                type="button"
                data-testid="spotify-refresh-devices-button"
                onClick={() => void loadDevices(true)}
                disabled={loading}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/20 disabled:opacity-50"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
              </button>
            )}
          </div>

          {canQueryDevices &&
            devices.map((device) => {
              const isSelected = playbackOutput.type === 'spotify' && playbackOutput.deviceId === device.id;
              const disambiguator = spotifyDeviceDisambiguator(device, devices);
              const displayName = disambiguator ? `${device.name} (${disambiguator})` : device.name;
              return (
                <button
                  key={device.id}
                  type="button"
                  disabled={device.isRestricted || switchingId !== null}
                  title={device.isRestricted ? 'Este dispositivo não permite controle remoto' : undefined}
                  onClick={() => void selectDevice(device.id, displayName)}
                  className={`flex min-h-11 min-w-11 items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    isSelected
                      ? 'border-green-400/70 bg-green-500/20 text-white'
                      : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10'
                  } disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <SpotifyDeviceIcon deviceType={device.type} className="h-5 w-5 shrink-0 text-green-300" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{displayName}</p>
                      <p className="truncate text-[11px] text-zinc-400">
                        {spotifyDeviceLabel(device.type)}
                        {disambiguator ? ` · ID ${disambiguator}` : ''}
                        {device.volumePercent != null ? ` · ${device.volumePercent}%` : ''}
                        {device.isRestricted ? ' · Restrito' : ''}
                      </p>
                    </div>
                  </div>
                  {isSelected ? (
                    <span className="shrink-0 rounded-full bg-green-500 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black">
                      Ativo
                    </span>
                  ) : device.isActive ? (
                    <span className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-medium text-zinc-200">
                      Em uso
                    </span>
                  ) : null}
                </button>
              );
            })}

          {canQueryDevices && !loading && devices.length === 0 && !errorInfo && (
            <p className="rounded-xl bg-white/[0.04] px-3 py-2.5 text-xs text-zinc-400">
              Nenhuma caixa Spotify Connect disponível agora. Abra o app do Spotify no alto-falante ou TV e clique em Atualizar.
            </p>
          )}

          {!canQueryDevices && (
            <p className="rounded-xl bg-white/[0.04] px-3 py-2.5 text-xs text-zinc-400">
              Conecte ou reconecte uma conta Spotify Premium acima para listar os alto-falantes disponíveis.
            </p>
          )}

          {playbackOutput.type === 'spotify' && (
            <div className="flex flex-col gap-2 rounded-xl bg-green-500/10 p-3" data-testid="spotify-speaker-volume">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-green-200">Volume · {playbackOutput.deviceName}</span>
                <span className="tabular-nums text-zinc-300">{volume}%</span>
              </div>
              {activeSpotifyDevice && !activeSpotifyDevice.supportsVolume ? (
                <p className="text-[11px] text-zinc-400">Este dispositivo controla o volume apenas no aparelho físico.</p>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyVolume(volume - 10, true)}
                    aria-label="Diminuir volume do Spotify Connect"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-zinc-100 hover:bg-white/20"
                  >
                    <VolumeDownIcon className="h-4 w-4" />
                  </button>
                  <input
                    type="range"
                    data-kiosk-focus="skip"
                    min={0}
                    max={100}
                    step={5}
                    value={volume}
                    onChange={(e) => applyVolume(Number(e.target.value), false)}
                    aria-label="Volume do Spotify Connect"
                    className="min-h-11 min-w-0 flex-1 accent-green-400"
                  />
                  <button
                    type="button"
                    onClick={() => applyVolume(volume + 10, true)}
                    aria-label="Aumentar volume do Spotify Connect"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-zinc-100 hover:bg-white/20"
                  >
                    <VolumeUpIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
