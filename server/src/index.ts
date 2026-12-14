import fs from 'node:fs';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createJukebox } from './container.js';
import { normalizePublicUrlForPort, startPort80CompatServers } from './lib/port80Compat.js';
import { attachRealtime } from './realtime.js';
import { createAlexaApp, listenAlexaApp, nowPlayingLabel, radioSnapshot, RADIO_PATH, SKILL_PATH } from './alexaApp.js';
import { AlexaRequestVerifier } from './lib/alexaVerify.js';
import { RadioService } from './services/radio.js';
import { scanLibrary } from './services/library.js';
import { HostAuth, memorySettings } from './services/hostAuth.js';
import { MdnsService } from './services/mdns.js';
import { resolveInstalledVersion, SystemUpdateService } from './services/systemUpdate.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const writeStdout = (message: string): void => {
  process.stdout.write(`${message}\n`);
};

async function main() {
  const config = loadConfig();
  const jukebox = createJukebox(config);

  try {
    console.log(`[jkbox] yt-dlp ${await jukebox.media.version()}`);
  } catch (err) {
    console.warn(`[jkbox] AVISO: yt-dlp indisponível — ${(err as Error).message}`);
  }

  const imported = await scanLibrary(jukebox.tracks, config.musicDir);
  if (imported > 0) console.log(`[jkbox] ${imported} arquivo(s) importado(s) do acervo local`);
  void jukebox.autocategorizeLibrary().catch((err) => {
    console.warn(`[jkbox] falha na auto-categorização inicial: ${(err as Error).message}`);
  });
  void jukebox.revalidateYoutubeSpotifyUris().catch((err) => {
    console.warn(`[jkbox] falha no backfill de spotifyUri: ${(err as Error).message}`);
  });
  if (config.coverBackfill) {
    // Soft background backfill: repair playlist-contaminated covers and cache remote album art on disk (#124).
    setTimeout(() => {
      void jukebox
        .reviewLibraryCovers()
        .then(({ updated, downloaded, failed }) => {
          if (updated + downloaded + failed > 0) {
            writeStdout(
              `[jkbox] capas revisadas no boot: ${updated} atualizadas, ${downloaded} baixadas localmente, ${failed} sem capa oficial`,
            );
          }
        })
        .catch((err) => console.warn(`[jkbox] falha na revisão inicial de capas: ${(err as Error).message}`));
    }, 15_000).unref();
  }
  if (config.lyricsPrefetch) {
    // Soft backfill: wait for startup to settle, then cache lyrics for offline parties (#64).
    setTimeout(() => {
      void jukebox
        .prefetchMissingLyrics()
        .then(({ found, empty, transient }) => {
          if (found + empty + transient > 0) {
            console.log(`[jkbox] letras pré-baixadas: ${found} encontradas, ${empty} sem letra, ${transient} falhas de rede`);
          }
        })
        .catch((err) => console.warn(`[jkbox] falha na pré-busca de letras: ${(err as Error).message}`));
    }, 30_000).unref();
  }
  jukebox.downloads.resumeInterrupted();
  jukebox.queue.advanceIfIdle();
  jukebox.syncStartupPlayback();
  jukebox.startSpotifyImport(config.spotify.importIntervalSec);

  const configuredPort = config.port;
  const listeners = await startPort80CompatServers({
    port: configuredPort,
    legacyRedirectPort: config.legacyRedirectPort,
    kioskPreferPort80: config.kioskPreferPort80,
    log: writeStdout,
    warn: console.warn,
  });

  config.port = listeners.effectivePort;
  config.publicUrl = normalizePublicUrlForPort(config.publicUrl, configuredPort, listeners.effectivePort);

  const mdns = new MdnsService({
    port: listeners.effectivePort,
    defaultHostname: config.mdnsHostname,
    enabled: config.mdnsEnabled,
    hostnameHelper: config.hostnameHelper,
    settings: jukebox.settings,
  });

  const hostAuth = new HostAuth(config.hostPin, jukebox.settings ?? memorySettings(), config.hostPinAuto);
  const hostStatus = hostAuth.status();
  if (hostStatus.source === 'auto') {
    writeStdout(`[jkbox] PIN do Host gerado automaticamente: ${hostStatus.pin} (edite em ⚙︎ Host)`);
  } else if (hostStatus.source === 'none') {
    console.warn('[jkbox] AVISO: PIN do Host desativado — qualquer celular terá controle total');
  }

  const installedVersion = resolveInstalledVersion({
    envVersion: process.env.JKBOX_VERSION,
    versionFile: config.versionFile,
    fallbackVersion: pkg.version,
  });
  const systemUpdate = new SystemUpdateService({
    repo: config.updateRepo,
    fallbackVersion: pkg.version,
    versionFile: config.versionFile,
  });

  const app = createApp({ config, jukebox, mdns, hostAuth, systemUpdate, version: installedVersion });
  listeners.attachApp(app);
  attachRealtime(listeners.primaryServer, jukebox, { mdns, hostAuth });
  mdns.start();
  writeStdout(`[jkbox] ouvindo em http://0.0.0.0:${listeners.primaryPort}`);
  writeStdout(`[jkbox] dados em ${config.dataDir}`);
  writeStdout(
    `[jkbox] Spotify: ${jukebox.spotify.configured ? (jukebox.spotify.connected ? 'conectado' : 'configurado (aguardando login)') : 'desativado'}`,
  );

  const alexa = await startAlexaRadio(config, jukebox);
  jukebox.startHealthMonitor(5 * 60 * 1000, () => ({
    alexaEnabled: Boolean(alexa),
  }));

  const shutdown = () => {
    writeStdout('[jkbox] encerrando...');
    alexa?.radio.stop();
    alexa?.server.close();
    mdns.stop();
    jukebox.stop();
    void listeners.closeAll().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

/** Alexa "modo rádio" (#157): optional, isolated listener on ALEXA_PORT. Never crashes the Jukebox. */
async function startAlexaRadio(config: ReturnType<typeof loadConfig>, jukebox: ReturnType<typeof createJukebox>) {
  const alexaConfig = config.alexa;
  if (!alexaConfig.enabled) {
    if (alexaConfig.problems.length > 0) {
      console.error(`[jkbox] Rádio Alexa DESATIVADA — configuração incompleta: ${alexaConfig.problems.join('; ')}`);
    }
    return null;
  }
  if (!alexaConfig.verifySignature) {
    console.warn('[jkbox] AVISO: ALEXA_VERIFY_SIGNATURE=false — use só para depuração local, nunca exposto no túnel');
  }
  const { queue } = jukebox;
  const radio = new RadioService({
    current: () => radioSnapshot(queue.state(), jukebox.playbackOutput),
    subscribe: (onChange) => {
      let lastPaused: boolean | null = null;
      const onProgress = (_positionSec: number, paused: boolean) => {
        if (paused !== lastPaused) {
          lastPaused = paused;
          onChange();
        }
      };
      queue.on('change', onChange);
      queue.on('started', onChange);
      queue.on('ended', onChange);
      queue.on('progress', onProgress);
      return () => {
        queue.off('change', onChange);
        queue.off('started', onChange);
        queue.off('ended', onChange);
        queue.off('progress', onProgress);
      };
    },
    bitrateKbps: alexaConfig.bitrateKbps,
    log: writeStdout,
  });
  const app = createAlexaApp({
    config: alexaConfig,
    radio,
    verifier: new AlexaRequestVerifier({ skillId: alexaConfig.skillId, verifySignature: alexaConfig.verifySignature }),
    skill: {
      nowPlayingLabel: () => nowPlayingLabel(queue.state()),
      skip: () => {
        if (jukebox.playbackOutput.type === 'spotify_follow' || !queue.state().nowPlaying) return false;
        queue.skip();
        return true;
      },
    },
    log: writeStdout,
  });
  try {
    const server = await listenAlexaApp(app, alexaConfig.port, writeStdout);
    writeStdout(
      `[jkbox] Rádio Alexa ouvindo em :${alexaConfig.port} (${RADIO_PATH}, ${SKILL_PATH}) — público: ${alexaConfig.publicUrl}`,
    );
    return { radio, server };
  } catch (err) {
    console.error(`[jkbox] Rádio Alexa não iniciou na porta ${alexaConfig.port}: ${(err as Error).message}`);
    radio.stop();
    return null;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
