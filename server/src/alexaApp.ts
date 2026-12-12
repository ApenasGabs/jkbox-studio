import crypto from 'node:crypto';
import http from 'node:http';
import express, { type Request, type Response } from 'express';
import type { AlexaConfig } from './config.js';
import { handleAlexaRequest, type AlexaSkillContext } from './lib/alexaSkill.js';
import { AlexaRequestVerifier, AlexaVerificationError } from './lib/alexaVerify.js';
import type { RadioListener, RadioNowPlaying, RadioService } from './services/radio.js';
import type { JukeboxState, PlaybackOutput } from './types.js';

/**
 * Dedicated listener for the Alexa "modo rádio" (#157). This is the ONLY port meant to be published
 * through the tunnel: it serves the radio stream and the skill endpoint, never the Jukebox API.
 */

export const RADIO_PATH = '/radio/live.mp3';
export const SKILL_PATH = '/alexa';

export function radioStreamUrl(config: Pick<AlexaConfig, 'publicUrl' | 'radioToken'>): string {
  return `${config.publicUrl}${RADIO_PATH}?token=${encodeURIComponent(config.radioToken)}`;
}

/**
 * What the radio should broadcast. MVP re-broadcasts only the LOCAL output (kiosk is the clock);
 * Spotify outputs have no local audio file, so the radio stays silent there.
 */
export function radioSnapshot(state: JukeboxState, output: PlaybackOutput): RadioNowPlaying | null {
  if (output.type !== 'local') return null;
  const np = state.nowPlaying;
  const track = np?.item.track;
  if (!np || !track || track.status !== 'ready' || !track.filePath) return null;
  return { key: String(np.item.id), filePath: track.filePath, positionSec: np.positionSec, paused: np.paused };
}

export function nowPlayingLabel(state: JukeboxState): string | null {
  const track = state.nowPlaying?.item.track;
  if (!track) return null;
  const title = track.title?.trim();
  const artist = track.artist?.trim();
  if (!title) return null;
  return artist ? `${artist} — ${title}` : title;
}

export function tokenMatches(expected: string, provided: unknown): boolean {
  if (typeof provided !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(a, b);
}

export interface AlexaAppDeps {
  config: AlexaConfig;
  radio: Pick<RadioService, 'addListener'>;
  verifier: Pick<AlexaRequestVerifier, 'verify'>;
  skill: Omit<AlexaSkillContext, 'streamUrl'>;
  log?: (message: string) => void;
}

export function createAlexaApp(deps: AlexaAppDeps): express.Express {
  const { config, radio, verifier } = deps;
  const log = deps.log ?? ((m: string) => void process.stdout.write(`${m}\n`));
  const app = express();
  app.disable('x-powered-by');

  const stream = (req: Request, res: Response) => {
    if (!tokenMatches(config.radioToken, req.query.token)) {
      return void res.status(401).type('text/plain').send('token inválido');
    }
    res.status(200).set({
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return void res.end();
    res.flushHeaders();
    radio.addListener(res as unknown as RadioListener);
  };
  app.get(RADIO_PATH, stream);
  app.head(RADIO_PATH, stream);

  app.post(SKILL_PATH, express.raw({ type: () => true, limit: '64kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    let envelope: Record<string, unknown>;
    try {
      envelope = await verifier.verify(raw, {
        certChainUrl: req.get('SignatureCertChainUrl') ?? undefined,
        signature256: req.get('Signature-256') ?? undefined,
      });
    } catch (err) {
      if (err instanceof AlexaVerificationError) {
        log(`[alexa] requisição rejeitada: ${err.message}`);
        return void res.status(400).json({ error: 'requisição Alexa inválida' });
      }
      log(`[alexa] erro na verificação: ${(err as Error).message}`);
      return void res.status(500).json({ error: 'erro interno' });
    }
    res.json(handleAlexaRequest(envelope, { ...deps.skill, streamUrl: radioStreamUrl(config), log }));
  });

  app.use((_req, res) => void res.status(404).type('text/plain').send('não encontrado'));
  return app;
}

export function listenAlexaApp(
  app: express.Express,
  port: number,
  log: (message: string) => void = (m) => void process.stdout.write(`${m}\n`),
): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    // Node's default requestTimeout only bounds receiving the request, so long MP3 responses are unaffected
    // while slow-body uploads to POST /alexa stay protected.
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      // Runtime errors on this optional listener must never crash the Jukebox process.
      server.on('error', (err) => log(`[alexa] erro no servidor da rádio: ${err.message}`));
      resolve(server);
    });
  });
}
