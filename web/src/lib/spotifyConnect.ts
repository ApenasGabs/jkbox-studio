import { ApiError } from './api';
import type { PlaybackOutput, SpotifyDevice } from './types';

/** Returns a deterministic disambiguator (e.g. `#ef56` or `#2`) when multiple devices share the same name. */
export function spotifyDeviceDisambiguator(device: SpotifyDevice, devices: SpotifyDevice[]): string | null {
  const normalized = device.name.trim().toLowerCase();
  const sameName = devices.filter((d) => d.name.trim().toLowerCase() === normalized);
  if (sameName.length <= 1) return null;
  const suffix = device.id.trim().slice(-4);
  if (suffix && sameName.filter((d) => d.id.trim().slice(-4) === suffix).length === 1) {
    return `#${suffix}`;
  }
  const idx = sameName.findIndex((d) => d.id === device.id);
  return `#${idx >= 0 ? idx + 1 : 1}`;
}

export type SpotifyDeviceIconKind = 'speaker' | 'tv' | 'smartphone' | 'laptop' | 'music';

const DEVICE_ICON_KINDS: Record<string, SpotifyDeviceIconKind> = {
  Speaker: 'speaker',
  CastAudio: 'speaker',
  AVR: 'speaker',
  AudioDongle: 'speaker',
  TV: 'tv',
  CastVideo: 'tv',
  STB: 'tv',
  Smartphone: 'smartphone',
  Tablet: 'smartphone',
  Computer: 'laptop',
  GameConsole: 'music',
  Automobile: 'music',
};

const DEVICE_LABELS: Record<string, string> = {
  Speaker: 'Caixa Wi-Fi',
  CastAudio: 'Chromecast Audio',
  AVR: 'Receiver',
  AudioDongle: 'Adaptador de áudio',
  TV: 'TV',
  CastVideo: 'Chromecast',
  STB: 'Set-top box',
  Smartphone: 'Celular',
  Tablet: 'Tablet',
  Computer: 'Computador',
  GameConsole: 'Console',
  Automobile: 'Automóvel',
};

/** Returns a semantic SVG icon kind matching a Spotify Connect device type. */
export function spotifyDeviceIcon(type: string): SpotifyDeviceIconKind {
  return DEVICE_ICON_KINDS[type] ?? 'music';
}

/** Returns a human-readable Portuguese label for a Spotify Connect device type. */
export function spotifyDeviceLabel(type: string): string {
  return DEVICE_LABELS[type] ?? (type || 'Spotify Connect');
}

/** Formats the active output badge when playing via Spotify Connect or Follow mode, or null for local playback. */
export function formatSpotifyOutputBadge(output: PlaybackOutput): string | null {
  if (output.type === 'spotify') {
    return `${output.deviceName} · Spotify Connect`;
  }
  if (output.type === 'spotify_follow') {
    return output.deviceName ? `Acompanhando Spotify · ${output.deviceName}` : 'Acompanhando Spotify';
  }
  return null;
}

/** Formats a discrete stage badge indicating muted video is synced with Spotify audio. */
export function formatSpotifyVideoSyncBadge(output: PlaybackOutput): string | null {
  if (output.type === 'spotify') {
    return `${output.deviceName} · Vídeo sincronizado`;
  }
  if (output.type === 'spotify_follow') {
    return output.deviceName ? `${output.deviceName} · Vídeo sincronizado` : 'Spotify · Vídeo sincronizado';
  }
  return null;
}

/** Normalizes Spotify Connect API errors into actionable messages and error codes. */
export function describeSpotifyConnectError(err: unknown): { message: string; code?: string } {
  if (err instanceof ApiError) {
    if (err.code === 'PREMIUM_REQUIRED') {
      return {
        code: 'PREMIUM_REQUIRED',
        message: 'Conta Spotify Premium necessária para controlar dispositivos Spotify Connect.',
      };
    }
    if (err.code === 'NO_ACTIVE_DEVICE') {
      return {
        code: 'NO_ACTIVE_DEVICE',
        message: 'Nenhum dispositivo Spotify Connect ativo. Abra o Spotify na caixa de som ou TV e atualize.',
      };
    }
    if (err.code === 'INSUFFICIENT_SCOPE') {
      return {
        code: 'INSUFFICIENT_SCOPE',
        message: 'Permissão de playback ausente no token. Clique em Reconectar Spotify.',
      };
    }
    return { code: err.code, message: err.message };
  }
  return { message: err instanceof Error ? err.message : 'Erro ao comunicar com o Spotify Connect' };
}
