import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import {
  describeSpotifyConnectError,
  formatSpotifyOutputBadge,
  formatSpotifyVideoSyncBadge,
  spotifyDeviceDisambiguator,
  spotifyDeviceIcon,
  spotifyDeviceLabel,
} from './spotifyConnect';

describe('spotifyConnect helpers', () => {
  it('maps Spotify device types to icons and Portuguese labels', () => {
    expect(spotifyDeviceIcon('Speaker')).toBe('speaker');
    expect(spotifyDeviceIcon('TV')).toBe('tv');
    expect(spotifyDeviceIcon('Computer')).toBe('laptop');
    expect(spotifyDeviceIcon('Smartphone')).toBe('smartphone');
    expect(spotifyDeviceIcon('Unknown')).toBe('music');

    expect(spotifyDeviceLabel('Speaker')).toBe('Caixa Wi-Fi');
    expect(spotifyDeviceLabel('TV')).toBe('TV');
    expect(spotifyDeviceLabel('CastAudio')).toBe('Chromecast Audio');
  });

  it('formats output badge for Spotify Connect and Spotify Follow modes', () => {
    expect(formatSpotifyOutputBadge({ type: 'local' })).toBeNull();
    expect(
      formatSpotifyOutputBadge({ type: 'spotify', deviceId: 'dev-1', deviceName: 'Sala' }),
    ).toBe('Sala · Spotify Connect');
    expect(
      formatSpotifyOutputBadge({ type: 'spotify_follow', deviceName: 'Echo da Sala' }),
    ).toBe('Acompanhando Spotify · Echo da Sala');
    expect(
      formatSpotifyOutputBadge({ type: 'spotify_follow', deviceName: null }),
    ).toBe('Acompanhando Spotify');
    expect(formatSpotifyVideoSyncBadge({ type: 'local' })).toBeNull();
    expect(
      formatSpotifyVideoSyncBadge({ type: 'spotify', deviceId: 'dev-2', deviceName: 'Home Theater 2' }),
    ).toBe('Home Theater 2 · Vídeo sincronizado');
    expect(
      formatSpotifyVideoSyncBadge({ type: 'spotify_follow', deviceName: 'Echo da Sala' }),
    ).toBe('Echo da Sala · Vídeo sincronizado');
    expect(
      formatSpotifyVideoSyncBadge({ type: 'spotify_follow', deviceName: null }),
    ).toBe('Spotify · Vídeo sincronizado');
  });

  it('describes Spotify Connect API errors clearly', () => {
    expect(describeSpotifyConnectError(new ApiError('raw', 403, 'PREMIUM_REQUIRED'))).toEqual({
      code: 'PREMIUM_REQUIRED',
      message: 'Conta Spotify Premium necessária para controlar dispositivos Spotify Connect.',
    });
    expect(describeSpotifyConnectError(new ApiError('raw', 404, 'NO_ACTIVE_DEVICE'))).toEqual({
      code: 'NO_ACTIVE_DEVICE',
      message: 'Nenhum dispositivo Spotify Connect ativo. Abra o Spotify na caixa de som ou TV e atualize.',
    });
    expect(describeSpotifyConnectError(new ApiError('raw', 403, 'INSUFFICIENT_SCOPE'))).toEqual({
      code: 'INSUFFICIENT_SCOPE',
      message: 'Permissão de playback ausente no token. Clique em Reconectar Spotify.',
    });
    expect(describeSpotifyConnectError(new Error('Falha de rede'))).toEqual({
      message: 'Falha de rede',
    });
  });

  it('diferencia dispositivos Spotify Connect homônimos por sufixo de ID ou índice', () => {
    const unique = {
      id: 'abc1234',
      name: 'Sala',
      type: 'Speaker',
      isActive: false,
      isRestricted: false,
      volumePercent: 50,
      supportsVolume: true,
    };
    const fire1 = { ...unique, id: 'dev-fire-ef56', name: 'Amazon FireTV Stick 4K', type: 'TV', volumePercent: 0 };
    const fire2 = { ...unique, id: 'dev-fire-ab12', name: 'Amazon FireTV Stick 4K', type: 'TV', volumePercent: 0 };
    const list = [unique, fire1, fire2];

    expect(spotifyDeviceDisambiguator(unique, list)).toBeNull();
    expect(spotifyDeviceDisambiguator(fire1, list)).toBe('#ef56');
    expect(spotifyDeviceDisambiguator(fire2, list)).toBe('#ab12');
  });
});
