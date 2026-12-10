import { describe, expect, it } from 'vitest';
import { sanitizeYtdlpError } from '../src/lib/ytdlpErrors.js';

describe('sanitizeYtdlpError', () => {
  it('returns null for empty values', () => {
    expect(sanitizeYtdlpError(null)).toBeNull();
    expect(sanitizeYtdlpError(undefined)).toBeNull();
    expect(sanitizeYtdlpError('   ')).toBeNull();
  });

  it('translates raw yt-dlp bot_check stderr with FAQ URLs into friendly PT-BR without URLs', () => {
    const raw =
      "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication. See https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp for how to manually pass cookies.";
    const clean = sanitizeYtdlpError(raw);
    expect(clean).toBeTruthy();
    expect(clean).not.toContain('https://');
    expect(clean).not.toContain('ERROR:');
    expect(clean).not.toContain('--cookies');
    expect(clean).toContain('Config → Acervo');
  });

  it('normalizes legacy Acervo & Rede references to Acervo', () => {
    const clean = sanitizeYtdlpError(
      'O YouTube bloqueou o download de músicas novas agora. O acervo continua tocando normalmente; o Host pode liberar novos downloads em Config → Acervo & Rede.',
    );
    expect(clean).toContain('Config → Acervo');
    expect(clean).not.toContain('Acervo & Rede');
  });
});
