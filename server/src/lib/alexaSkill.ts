/**
 * Pure Alexa skill handler for the JKBox radio (#157): request envelope in → response envelope out.
 * Live-stream semantics: Play always (re)starts the continuous MP3; pause/stop stop the Echo player.
 */

export interface AlexaSkillContext {
  /** Public HTTPS stream URL (already carrying the radio token). */
  streamUrl: string;
  /** "Artista — Título" of what is on air, if anything (used for speech and Echo Show metadata). */
  nowPlayingLabel: () => string | null;
  /** Skip the current track; returns false when skipping is not allowed right now. */
  skip: () => boolean;
  now?: () => number;
  log?: (message: string) => void;
}

interface SpeechOutput {
  type: 'PlainText';
  text: string;
}

export interface AlexaResponseEnvelope {
  version: '1.0';
  response: {
    outputSpeech?: SpeechOutput;
    reprompt?: { outputSpeech: SpeechOutput };
    directives?: Record<string, unknown>[];
    shouldEndSession?: boolean;
  };
}

export const RADIO_TITLE = 'JKBox Rádio';

const speech = (text: string): SpeechOutput => ({ type: 'PlainText', text });
const empty = (): AlexaResponseEnvelope => ({ version: '1.0', response: {} });

function playDirective(ctx: AlexaSkillContext): Record<string, unknown> {
  const label = ctx.nowPlayingLabel();
  return {
    type: 'AudioPlayer.Play',
    playBehavior: 'REPLACE_ALL',
    audioItem: {
      stream: {
        url: ctx.streamUrl,
        token: `jkbox-radio-${(ctx.now ?? Date.now)()}`,
        offsetInMilliseconds: 0,
      },
      metadata: {
        title: RADIO_TITLE,
        ...(label ? { subtitle: label } : {}),
      },
    },
  };
}

/** Starting playback: no `shouldEndSession` (keeps the Echo AudioPlayer happy, same as AlexaAudio). */
function play(ctx: AlexaSkillContext, text?: string): AlexaResponseEnvelope {
  return {
    version: '1.0',
    response: {
      ...(text ? { outputSpeech: speech(text) } : {}),
      directives: [playDirective(ctx)],
    },
  };
}

function stop(): AlexaResponseEnvelope {
  return { version: '1.0', response: { directives: [{ type: 'AudioPlayer.Stop' }], shouldEndSession: true } };
}

function say(text: string, endSession = true): AlexaResponseEnvelope {
  return {
    version: '1.0',
    response: {
      outputSpeech: speech(text),
      ...(endSession ? {} : { reprompt: { outputSpeech: speech(text) } }),
      shouldEndSession: endSession,
    },
  };
}

const HELP =
  'Eu toco ao vivo o que está tocando na sua JKBox. Diga "tocar" para começar, "parar" para desligar, ou "próxima" para pular a música.';
const UNSUPPORTED = 'Na rádio da JKBox isso não está disponível. Use a fila da JKBox para escolher as músicas.';

export function handleAlexaRequest(envelope: Record<string, unknown>, ctx: AlexaSkillContext): AlexaResponseEnvelope {
  const request = (envelope.request ?? {}) as { type?: string; intent?: { name?: string }; error?: unknown };
  const type = request.type ?? '';
  const log = ctx.log ?? (() => undefined);

  if (type === 'LaunchRequest') {
    const label = ctx.nowPlayingLabel();
    return play(ctx, label ? `Tocando a rádio da JKBox: ${label}.` : 'Tocando a rádio da JKBox.');
  }

  if (type === 'IntentRequest') {
    switch (request.intent?.name) {
      case 'PlayRadioIntent':
      case 'AMAZON.ResumeIntent':
      case 'AMAZON.StartOverIntent':
        return play(ctx);
      case 'AMAZON.PauseIntent':
      case 'AMAZON.StopIntent':
      case 'AMAZON.CancelIntent':
        return stop();
      case 'AMAZON.NextIntent':
        return ctx.skip() ? empty() : say('Agora não dá para pular por aqui. Use o controle da JKBox.');
      case 'NowPlayingIntent': {
        const label = ctx.nowPlayingLabel();
        return say(label ? `Está tocando ${label}.` : 'Nada está tocando na JKBox agora.');
      }
      case 'AMAZON.HelpIntent':
        return say(HELP, false);
      case 'AMAZON.PreviousIntent':
      case 'AMAZON.ShuffleOnIntent':
      case 'AMAZON.ShuffleOffIntent':
      case 'AMAZON.LoopOnIntent':
      case 'AMAZON.LoopOffIntent':
      case 'AMAZON.RepeatIntent':
      case 'AMAZON.FallbackIntent':
      default:
        return say(UNSUPPORTED);
    }
  }

  // Physical/touch controls on the Echo (no speech allowed in these responses).
  if (type === 'PlaybackController.PlayCommandIssued') return { version: '1.0', response: { directives: [playDirective(ctx)] } };
  if (type === 'PlaybackController.PauseCommandIssued') return { version: '1.0', response: { directives: [{ type: 'AudioPlayer.Stop' }] } };
  if (type === 'PlaybackController.NextCommandIssued') {
    ctx.skip();
    return empty();
  }

  if (type === 'AudioPlayer.PlaybackFailed' || type === 'System.ExceptionEncountered') {
    log(`[alexa] ${type}: ${JSON.stringify(request.error ?? null)}`);
    return empty();
  }

  // SessionEndedRequest, AudioPlayer.PlaybackStarted/Stopped/Finished/NearlyFinished, other controller events.
  return empty();
}
