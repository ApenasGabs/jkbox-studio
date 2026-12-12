import { describe, expect, it } from 'vitest';
import { loadAlexaConfig } from '../src/config.js';

const TOKEN = 'x'.repeat(32);

describe('loadAlexaConfig (#157)', () => {
  it('stays disabled and silent when nothing is configured', () => {
    const cfg = loadAlexaConfig({});
    expect(cfg.enabled).toBe(false);
    expect(cfg.problems).toEqual([]);
    expect(cfg.port).toBe(3010);
    expect(cfg.verifySignature).toBe(true);
    expect(cfg.bitrateKbps).toBe(128);
  });

  it('enables with skill id, https public url and a long token', () => {
    const cfg = loadAlexaConfig({
      ALEXA_SKILL_ID: 'amzn1.ask.skill.abc',
      ALEXA_PUBLIC_URL: 'https://jkbox.example.ts.net/',
      RADIO_TOKEN: TOKEN,
      ALEXA_PORT: '3333',
      RADIO_BITRATE_KBPS: '192',
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.publicUrl).toBe('https://jkbox.example.ts.net');
    expect(cfg.port).toBe(3333);
    expect(cfg.bitrateKbps).toBe(192);
  });

  it('fails fast (disabled + reasons) on partial or unsafe configuration', () => {
    const cfg = loadAlexaConfig({ ALEXA_PUBLIC_URL: 'http://jkbox.local:3010', RADIO_TOKEN: 'curto' });
    expect(cfg.enabled).toBe(false);
    expect(cfg.problems).toEqual([
      'ALEXA_SKILL_ID ausente',
      'ALEXA_PUBLIC_URL precisa ser https:// (exigência da Alexa)',
      'RADIO_TOKEN precisa ter pelo menos 24 caracteres',
    ]);
  });

  it('falls back on invalid port/bitrate and honors ALEXA_VERIFY_SIGNATURE=false', () => {
    const cfg = loadAlexaConfig({ ALEXA_PORT: '99999', RADIO_BITRATE_KBPS: '100', ALEXA_VERIFY_SIGNATURE: 'false' });
    expect(cfg.port).toBe(3010);
    expect(cfg.bitrateKbps).toBe(128);
    expect(cfg.verifySignature).toBe(false);
  });
});
