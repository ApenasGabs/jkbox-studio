import { describe, expect, it } from 'vitest';
import {
  appendPlaybackClockSample,
  clampLocalRadioDelaySec,
  formatLocalRadioDelaySec,
  resolveDelayedPlaybackState,
  stepLocalRadioDelaySec,
  type PlaybackClockSample,
} from './localRadioDelay';

interface FakeTrack {
  id: string;
  title: string;
}

describe('localRadioDelay — cálculo do tempo exibido e transições atrasadas (#163)', () => {
  it('normaliza e ajusta o atraso em passos de 0,5 s dentro de [0, 15]', () => {
    expect(clampLocalRadioDelaySec(-2)).toBe(0);
    expect(clampLocalRadioDelaySec(18)).toBe(15);
    expect(clampLocalRadioDelaySec(6.24)).toBe(6);
    expect(clampLocalRadioDelaySec(6.26)).toBe(6.5);
    expect(clampLocalRadioDelaySec(Number.NaN)).toBe(5);

    expect(stepLocalRadioDelaySec(5, 0.5)).toBe(5.5);
    expect(stepLocalRadioDelaySec(5, -0.5)).toBe(4.5);
    expect(stepLocalRadioDelaySec(0, -0.5)).toBe(0);
    expect(stepLocalRadioDelaySec(15, 0.5)).toBe(15);
    expect(formatLocalRadioDelaySec(5.5)).toBe('5,5 s');
  });

  it('segura em 0:00 (holdingStart) no início da faixa até alcançar o atraso, sem tempo negativo', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const history: PlaybackClockSample<FakeTrack>[] = [];
    appendPlaybackClockSample(history, { atMs: 0, queueId: 1, item: t1, positionSec: 0, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 2000, queueId: 1, item: t1, positionSec: 2, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 6000, queueId: 1, item: t1, positionSec: 6, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 10000, queueId: 1, item: t1, positionSec: 10, paused: false, durationSec: 180 });

    // t = 2s com atraso de 6s -> segura em 0s pausado (capa / 1º quadro)
    const early = resolveDelayedPlaybackState(history, 2000, 6);
    expect(early).toEqual({
      queueId: 1,
      item: t1,
      positionSec: 0,
      paused: true,
      holdingStart: true,
    });

    // t = 6s -> exatamente na borda, ainda 0s
    const edge = resolveDelayedPlaybackState(history, 6000, 6);
    expect(edge.positionSec).toBe(0);

    // t = 10s -> exibe 10 - 6 = 4s tocando
    const playing = resolveDelayedPlaybackState(history, 10000, 6);
    expect(playing).toEqual({
      queueId: 1,
      item: t1,
      positionSec: 4,
      paused: false,
      holdingStart: false,
    });
  });

  it('suporta abertura do Kiosk no meio da faixa (positionSec > delaySec)', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const history: PlaybackClockSample<FakeTrack>[] = [];
    appendPlaybackClockSample(history, { atMs: 60000, queueId: 1, item: t1, positionSec: 60, paused: false, durationSec: 180 });

    const resolved = resolveDelayedPlaybackState(history, 60000, 6);
    expect(resolved).toEqual({
      queueId: 1,
      item: t1,
      positionSec: 54,
      paused: false,
      holdingStart: false,
    });
  });

  it('mantém a faixa anterior na TV durante o atraso após troca de faixa ou skip', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const t2: FakeTrack = { id: 't2', title: 'Track 2' };
    const history: PlaybackClockSample<FakeTrack>[] = [];

    // Track 1 toca até t = 50s (skip em 50s)
    appendPlaybackClockSample(history, { atMs: 44000, queueId: 1, item: t1, positionSec: 44, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 49900, queueId: 1, item: t1, positionSec: 49.9, paused: false, durationSec: 180 });
    // Em t = 50s, áudio pula para Track 2
    appendPlaybackClockSample(history, { atMs: 50000, queueId: 2, item: t2, positionSec: 0, paused: false, durationSec: 200 });
    appendPlaybackClockSample(history, { atMs: 53000, queueId: 2, item: t2, positionSec: 3, paused: false, durationSec: 200 });
    appendPlaybackClockSample(history, { atMs: 58000, queueId: 2, item: t2, positionSec: 8, paused: false, durationSec: 200 });

    // Em t = 53s (atraso 6s -> relógio de t=47s): TV ainda mostra Track 1 em 47s!
    const beforeEchoSwitch = resolveDelayedPlaybackState(history, 53000, 6);
    expect(beforeEchoSwitch.queueId).toBe(1);
    expect(beforeEchoSwitch.item).toBe(t1);
    expect(beforeEchoSwitch.positionSec).toBeCloseTo(47, 2);
    expect(beforeEchoSwitch.paused).toBe(false);

    // Em t = 58s (atraso 6s -> relógio de t=52s): Echo já trocou, TV mostra Track 2 em 2s!
    const afterEchoSwitch = resolveDelayedPlaybackState(history, 58000, 6);
    expect(afterEchoSwitch.queueId).toBe(2);
    expect(afterEchoSwitch.item).toBe(t2);
    expect(afterEchoSwitch.positionSec).toBeCloseTo(2, 2);
    expect(afterEchoSwitch.paused).toBe(false);
    expect(afterEchoSwitch.holdingStart).toBe(false);
  });

  it('atrasa pausa e retomada sem voltar no tempo ao despausar', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const history: PlaybackClockSample<FakeTrack>[] = [];

    appendPlaybackClockSample(history, { atMs: 54000, queueId: 1, item: t1, positionSec: 54, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 60000, queueId: 1, item: t1, positionSec: 60, paused: true, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 62000, queueId: 1, item: t1, positionSec: 60, paused: true, durationSec: 180 });

    // t = 62s (2s após pausa): TV continua avançando até 56s
    const stillPlaying = resolveDelayedPlaybackState(history, 62000, 6);
    expect(stillPlaying.paused).toBe(false);
    expect(stillPlaying.positionSec).toBeCloseTo(56, 2);

    appendPlaybackClockSample(history, { atMs: 66000, queueId: 1, item: t1, positionSec: 60, paused: true, durationSec: 180 });
    // t = 66s (6s após pausa): TV pausa em 60s
    const pausedOnEcho = resolveDelayedPlaybackState(history, 66000, 6);
    expect(pausedOnEcho.paused).toBe(true);
    expect(pausedOnEcho.positionSec).toBe(60);

    // Despausa em t = 100s
    appendPlaybackClockSample(history, { atMs: 100000, queueId: 1, item: t1, positionSec: 60, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 102000, queueId: 1, item: t1, positionSec: 62, paused: false, durationSec: 180 });

    // t = 102s (2s após despausar): Echo ainda em silêncio, TV segue pausada em 60s (não volta para 56s!)
    const waitingResume = resolveDelayedPlaybackState(history, 102000, 6);
    expect(waitingResume.paused).toBe(true);
    expect(waitingResume.positionSec).toBe(60);

    appendPlaybackClockSample(history, { atMs: 108000, queueId: 1, item: t1, positionSec: 68, paused: false, durationSec: 180 });
    // t = 108s (8s após despausar): TV retomou e está em 62s
    const resumed = resolveDelayedPlaybackState(history, 108000, 6);
    expect(resumed.paused).toBe(false);
    expect(resumed.positionSec).toBeCloseTo(62, 2);
  });

  it('mantém a última faixa até o atraso terminar quando a fila esvazia', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const history: PlaybackClockSample<FakeTrack>[] = [];
    appendPlaybackClockSample(history, { atMs: 174000, queueId: 1, item: t1, positionSec: 174, paused: false, durationSec: 180 });
    appendPlaybackClockSample(history, { atMs: 180000, queueId: null, item: null, positionSec: 0, paused: true });
    appendPlaybackClockSample(history, { atMs: 187000, queueId: null, item: null, positionSec: 0, paused: true });

    const stillFinishing = resolveDelayedPlaybackState(history, 183000, 6);
    expect(stillFinishing.queueId).toBe(1);
    expect(stillFinishing.positionSec).toBeCloseTo(177, 2);

    const idle = resolveDelayedPlaybackState(history, 187000, 6);
    expect(idle.queueId).toBeNull();
    expect(idle.item).toBeNull();
  });

  it('poda amostras antigas fora da janela mantendo âncora para o atraso máximo', () => {
    const t1: FakeTrack = { id: 't1', title: 'Track 1' };
    const history: PlaybackClockSample<FakeTrack>[] = [];
    for (let s = 0; s <= 30; s++) {
      appendPlaybackClockSample(history, { atMs: s * 1000, queueId: 1, item: t1, positionSec: s, paused: false }, 20000);
    }
    expect(history[0].atMs).toBe(10000);
    expect(history[history.length - 1].atMs).toBe(30000);
  });
});
