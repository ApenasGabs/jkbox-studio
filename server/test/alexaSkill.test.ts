import { describe, expect, it, vi } from 'vitest';
import { handleAlexaRequest, RADIO_TITLE, type AlexaSkillContext } from '../src/lib/alexaSkill.js';

const ctx = (overrides: Partial<AlexaSkillContext> = {}): AlexaSkillContext => ({
  streamUrl: 'https://jkbox.example.ts.net/radio/live.mp3?token=t',
  nowPlayingLabel: () => 'Artista — Música',
  skip: () => true,
  now: () => 1234,
  ...overrides,
});
const intent = (name: string) => ({ request: { type: 'IntentRequest', intent: { name } } });

describe('handleAlexaRequest (#157)', () => {
  it('LaunchRequest plays the live stream with metadata and without shouldEndSession', () => {
    const res = handleAlexaRequest({ request: { type: 'LaunchRequest' } }, ctx());
    expect(res.response.shouldEndSession).toBeUndefined();
    expect(res.response.outputSpeech?.text).toBe('Tocando a rádio da JKBox: Artista — Música.');
    expect(res.response.directives).toEqual([
      {
        type: 'AudioPlayer.Play',
        playBehavior: 'REPLACE_ALL',
        audioItem: {
          stream: { url: 'https://jkbox.example.ts.net/radio/live.mp3?token=t', token: 'jkbox-radio-1234', offsetInMilliseconds: 0 },
          metadata: { title: RADIO_TITLE, subtitle: 'Artista — Música' },
        },
      },
    ]);
  });

  it('LaunchRequest with nothing playing still starts the radio', () => {
    const res = handleAlexaRequest({ request: { type: 'LaunchRequest' } }, ctx({ nowPlayingLabel: () => null }));
    expect(res.response.outputSpeech?.text).toBe('Tocando a rádio da JKBox.');
    expect((res.response.directives?.[0]?.audioItem as { metadata: object }).metadata).toEqual({ title: RADIO_TITLE });
  });

  it.each(['PlayRadioIntent', 'AMAZON.ResumeIntent', 'AMAZON.StartOverIntent'])('%s plays silently', (name) => {
    const res = handleAlexaRequest(intent(name), ctx());
    expect(res.response.outputSpeech).toBeUndefined();
    expect(res.response.directives?.[0]?.type).toBe('AudioPlayer.Play');
  });

  it.each(['AMAZON.PauseIntent', 'AMAZON.StopIntent', 'AMAZON.CancelIntent'])('%s stops the player', (name) => {
    const res = handleAlexaRequest(intent(name), ctx());
    expect(res.response.directives).toEqual([{ type: 'AudioPlayer.Stop' }]);
    expect(res.response.shouldEndSession).toBe(true);
  });

  it('NextIntent skips; explains when skipping is not allowed', () => {
    const skip = vi.fn(() => true);
    expect(handleAlexaRequest(intent('AMAZON.NextIntent'), ctx({ skip })).response).toEqual({});
    expect(skip).toHaveBeenCalledOnce();
    const denied = handleAlexaRequest(intent('AMAZON.NextIntent'), ctx({ skip: () => false }));
    expect(denied.response.outputSpeech?.text).toMatch(/não dá para pular/);
  });

  it('NowPlayingIntent tells what is on air', () => {
    expect(handleAlexaRequest(intent('NowPlayingIntent'), ctx()).response.outputSpeech?.text).toBe(
      'Está tocando Artista — Música.',
    );
    expect(
      handleAlexaRequest(intent('NowPlayingIntent'), ctx({ nowPlayingLabel: () => null })).response.outputSpeech?.text,
    ).toBe('Nada está tocando na JKBox agora.');
  });

  it('HelpIntent keeps the session open with a reprompt', () => {
    const res = handleAlexaRequest(intent('AMAZON.HelpIntent'), ctx());
    expect(res.response.shouldEndSession).toBe(false);
    expect(res.response.reprompt?.outputSpeech.text).toBeTruthy();
  });

  it.each(['AMAZON.PreviousIntent', 'AMAZON.ShuffleOnIntent', 'AMAZON.LoopOnIntent', 'AMAZON.FallbackIntent', 'Unknown'])(
    '%s answers as unsupported',
    (name) => {
      expect(handleAlexaRequest(intent(name), ctx()).response.outputSpeech?.text).toMatch(/não está disponível/);
    },
  );

  it('maps Echo hardware buttons without speech', () => {
    expect(
      handleAlexaRequest({ request: { type: 'PlaybackController.PlayCommandIssued' } }, ctx()).response.directives?.[0]?.type,
    ).toBe('AudioPlayer.Play');
    expect(handleAlexaRequest({ request: { type: 'PlaybackController.PauseCommandIssued' } }, ctx()).response).toEqual({
      directives: [{ type: 'AudioPlayer.Stop' }],
    });
    const skip = vi.fn(() => true);
    expect(handleAlexaRequest({ request: { type: 'PlaybackController.NextCommandIssued' } }, ctx({ skip })).response).toEqual({});
    expect(skip).toHaveBeenCalledOnce();
  });

  it('acknowledges AudioPlayer events, session end and errors with an empty response', () => {
    const log = vi.fn();
    for (const type of ['AudioPlayer.PlaybackStarted', 'AudioPlayer.PlaybackNearlyFinished', 'SessionEndedRequest']) {
      expect(handleAlexaRequest({ request: { type } }, ctx({ log }))).toEqual({ version: '1.0', response: {} });
    }
    handleAlexaRequest({ request: { type: 'AudioPlayer.PlaybackFailed', error: { type: 'MEDIA_ERROR_UNKNOWN' } } }, ctx({ log }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('MEDIA_ERROR_UNKNOWN'));
  });
});
