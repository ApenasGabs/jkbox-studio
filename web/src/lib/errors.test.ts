import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { formatSearchSourceError, formatSourceDisplayName, formatUserError } from './errors';

describe('errors helpers (#99)', () => {
  it('maps source identifiers to human display names', () => {
    expect(formatSourceDisplayName('youtube')).toBe('YouTube');
    expect(formatSourceDisplayName('spotify')).toBe('Spotify');
    expect(formatSourceDisplayName('local')).toBe('Acervo');
    expect(formatSourceDisplayName('deezer')).toBe('Deezer');
  });

  it('converts raw yt-dlp / bot check / technical errors into human PT-BR messages', () => {
    expect(
      formatSearchSourceError('youtube', "ERROR: [youtube] ePjtnSPFWK8: Sign in to confirm you're not a bot"),
    ).toBe('O YouTube bloqueou a busca automática agora. Tente a aba Spotify ou Acervo.');

    expect(formatSearchSourceError('youtube', 'ERROR: [youtube] xyz123: Video unavailable')).toBe(
      'Esse conteúdo não está disponível no YouTube (privado, removido ou bloqueado).',
    );

    expect(formatSearchSourceError('spotify', 'ECONNREFUSED 127.0.0.1:443')).toBe(
      'Sem resposta do Spotify agora. Verifique a internet e tente novamente.',
    );

    expect(formatSearchSourceError('spotify', 'HTTP 401 unauthorized')).toBe(
      'A sessão do Spotify expirou. Peça ao Host para reconectar nas Configurações.',
    );

    expect(formatSearchSourceError('youtube', 'spawn yt-dlp ENOENT')).toBe(
      'Não foi possível buscar no YouTube agora. Tente novamente em instantes.',
    );
  });

  it('preserves friendly PT-BR messages without leaking technical prefixes', () => {
    expect(
      formatSearchSourceError(
        'youtube',
        'youtube: O YouTube bloqueou o download de músicas novas agora.',
      ),
    ).toBe('O YouTube bloqueou o download de músicas novas agora.');
  });

  it('normalizes general thrown errors via formatUserError', () => {
    expect(formatUserError(new Error('Failed to fetch'))).toBe(
      'Falha de conexão com a jukebox. Verifique o Wi-Fi e tente novamente.',
    );
    expect(formatUserError(new ApiError('PIN incorreto', 403))).toBe('PIN incorreto');
    expect(formatUserError(new ApiError('', 500))).toBe(
      'O servidor não respondeu como esperado. Tente novamente em instantes.',
    );
    expect(formatUserError(new Error('TypeError: Cannot read properties of undefined'))).toBe(
      'Algo deu errado. Tente novamente em instantes.',
    );
  });
});
