import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { formatPlaybackToggleLabel, GestureControlPanel, toggleActivePlayback } from '../components/HostControls';
import { RemoteHostPanel, type RemoteHostPanelProps } from '../components/RemoteHostPanel';
import { ToastBanner } from '../components/Toast';
import { DEFAULT_GESTURE_SETTINGS } from './gestureEngine';
import { Remote } from '../pages/Remote';
import { api } from './api';
import { activateHostPin, buildHostControllerUrl, takePinFromUrl } from './hostPin';
import { REMOTE_HOST_TABS, resolveRemoteRole } from './remoteRole';
import type { AppConfig, JukeboxState } from './types';
import {
  handleModalKeyDown,
  isTopModalStackToken,
  pushModalStackToken,
  removeModalStackToken,
  resolveModalTabTarget,
} from './useModalDialog';

function fakeEnv(href: string) {
  const replaceState = vi.fn();
  return { env: { location: { href }, history: { replaceState, state: { k: 1 } } }, replaceState };
}

describe('takePinFromUrl (?pin= do QR do Controlador Principal)', () => {
  it('lê o PIN e limpa ?pin= da barra de endereço preservando outros parâmetros e o hash', () => {
    const { env, replaceState } = fakeEnv('http://jkbox.local:8080/remote?pin=4321&spotify=ok#fila');
    expect(takePinFromUrl(env)).toBe('4321');
    expect(replaceState).toHaveBeenCalledWith({ k: 1 }, '', '/remote?spotify=ok#fila');
  });

  it('remove o parâmetro mesmo vazio e retorna null', () => {
    const { env, replaceState } = fakeEnv('http://jkbox.local/remote?pin=%20');
    expect(takePinFromUrl(env)).toBeNull();
    expect(replaceState).toHaveBeenCalledWith({ k: 1 }, '', '/remote');
  });

  it('não mexe no histórico quando não há ?pin=', () => {
    const { env, replaceState } = fakeEnv('http://jkbox.local/remote');
    expect(takePinFromUrl(env)).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('activateHostPin', () => {
  it('salva o PIN apenas quando o servidor valida', async () => {
    let stored = 'old';
    const deps = { getPin: () => stored, setPin: (pin: string) => void (stored = pin), verify: vi.fn() };
    deps.verify.mockResolvedValueOnce({ ok: true });
    expect(await activateHostPin('1234', deps)).toBe(true);
    expect(deps.verify).toHaveBeenCalledWith('1234');
    expect(stored).toBe('1234');

    deps.verify.mockResolvedValueOnce({ ok: false });
    expect(await activateHostPin('9999', deps)).toBe(false);
    expect(stored).toBe('1234');

    deps.verify.mockRejectedValueOnce(new Error('offline'));
    expect(await activateHostPin('0000', deps)).toBe(false);
    expect(stored).toBe('1234');
  });
});

describe('buildHostControllerUrl', () => {
  it('aponta o QR exclusivo para /remote?pin=<PIN>', () => {
    expect(buildHostControllerUrl('http://jkbox.local:8080/remote', '0042')).toBe('http://jkbox.local:8080/remote?pin=0042');
    expect(buildHostControllerUrl('/remote?x=1', '12 34')).toBe('/remote?x=1&pin=12%2034');
  });
});

describe('Host vs Convidado no /remote', () => {
  it('convidado nunca recebe poderes de Host enquanto o PIN é exigido', () => {
    expect(resolveRemoteRole(null, true)).toBe('guest');
    expect(resolveRemoteRole({ hostPinRequired: true }, false)).toBe('guest');
    expect(resolveRemoteRole({ hostPinRequired: true }, true)).toBe('host');
    // PIN explicitamente desativado pelo Host no painel ⚙︎ Host.
    expect(resolveRemoteRole({ hostPinRequired: false }, false)).toBe('host');
  });

  const config: AppConfig = {
    publicUrl: null,
    hostPinRequired: true,
    audioFormat: 'mp3',
    videoMode: 'off',
    autoDjEnabled: true,
    autoDjMode: 'vibe',
    playbackOutput: { type: 'local' },
    spotify: { configured: true, connected: true, playbackAuthorized: true, playlistUrl: null, redirectUri: 'http://x/cb' },
    mdns: null,
  } as unknown as AppConfig;

  const baseProps: RemoteHostPanelProps = {
    config,
    playbackOutput: { type: 'local' } as RemoteHostPanelProps['playbackOutput'],
    paused: false,
    currentTitle: 'Evidências',
    spotifyVolume: 80,
    onSpotifyVolumeChange: () => {},
    playlists: [],
    reloadKey: 0,
    mdns: null,
    onMdnsUpdated: () => {},
    onToast: () => {},
    onConfigChanged: () => {},
    onCatalogChanged: () => {},
    onPlaylistsChanged: () => {},
    onOpenCatalog: () => {},
    onOpenPlaylistsTab: () => {},
    onDiscoverVibe: () => {},
    onAddCurrentToPlaylist: () => {},
    onClose: () => {},
  };

  it('organiza o painel do Controlador Principal nos 4 pilares unificados (Palco & Festa, DJ & Acervo, Fontes, Acesso & Sistema)', () => {
    const html = renderToStaticMarkup(<RemoteHostPanel {...baseProps} downloadsActive={2} />);
    for (const tab of REMOTE_HOST_TABS) {
      expect(html).toContain(tab.label.replace('&', '&amp;'));
      expect(html).toContain(tab.mobileLabel);
    }
    expect(html).not.toContain('data-testid="host-panel-play-pause"');
    expect(html).not.toContain('Pular faixa');
    expect(html).not.toContain('+ Playlist na faixa atual');
    expect(html).toContain('Volume do player local da TV');
    for (const view of ['Capa', 'Letra', 'Clipe', 'Cinema']) expect(html).toContain(`>${view}<`);
    expect(html).toContain('Reações ao vivo na TV');
    expect(html).toContain('data-testid="sidebar-downloads-badge"');
    expect(html).toContain('data-testid="mobile-pillar-downloads-badge"');
  });

  it('expõe Auto-DJ e Fila de downloads em DJ & Acervo, Spotify + YouTube em Fontes e QR + PIN + disclosures em Acesso & Sistema', () => {
    const dj = renderToStaticMarkup(<RemoteHostPanel {...baseProps} initialTab="dj" downloadsActive={1} />);
    for (const mode of ['Seguir clima atual', 'Travar em Categoria/Subcategoria', 'Travar em Playlist Interna', 'Aleatório']) {
      expect(dj).toContain(mode);
    }
    expect(dj).toContain('aria-label="Ativar Auto-DJ"');
    expect(dj).toContain('Completar fila na vibe atual');
    expect(dj).toContain('Fila de downloads');
    expect(dj).toContain('data-testid="dj-downloads-badge"');
    expect(dj).toContain('Gerenciar playlists');
    expect(dj).toContain('Sincronizar capas e letras');

    const sources = renderToStaticMarkup(<RemoteHostPanel {...baseProps} initialTab="sources" />);
    expect(sources).toContain('Spotify Connect');
    expect(sources).toContain('Vincular');
    expect(sources).toContain('Sincronizar fila');
    expect(sources).toContain('Importar da playlist');
    expect(sources).toContain('Desconectar');
    expect(sources).toContain('YouTube &amp; Downloads');
    expect(sources).toContain('Qualidade de mídia');
    expect(sources).toContain('Motor de extração (yt-dlp)');

    const system = renderToStaticMarkup(<RemoteHostPanel {...baseProps} initialTab="system" />);
    expect(system).toContain('data-testid="system-access-compact-strip"');
    expect(system).toContain('QR da TV');
    expect(system).toContain('Proteção por PIN');
    expect(system).toContain('Alterar PIN');
    expect(system).toContain('Endereço na rede (.local)');
    expect(system).toContain('Instalar como aplicativo (PWA)');
    expect(system).toContain('Status do servidor Host');
    expect(system).toContain('Atualização do sistema');
    expect(system).toContain('Modo Debug');
  });

  it('expõe visualização padrão do palco, legenda no clipe, gestos da TV e atalho da faixa atual na aba Palco & Festa', () => {
    const html = renderToStaticMarkup(
      <RemoteHostPanel
        {...baseProps}
        onEditCurrentTrack={() => {}}
        kioskSettings={{
          defaultStageView: 'video-lyrics',
          videoLyricsOverlay: true,
          reactionsEnabled: true,
          qrAddressMode: 'mdns',
          gesture: {
            enabled: true,
            resolution: '480p',
            hudMode: 'skeleton',
            dwellMs: 360,
            minHandScale: 0.18,
          },
        }}
      />,
    );
    expect(html).toContain('Visualização padrão do palco');
    expect(html).toContain('Clipe + Letra');
    expect(html).toContain('Legenda sobre o clipe');
    expect(html).toContain('data-testid="sidebar-edit-current-track"');
    expect(html).toContain('Controle por gestos (Webcam)');
  });

  it('exibe controles de sincronia e rebusca de letra na aba Letra apenas para o Host autenticado', () => {
    const nowPlayingState: JukeboxState = {
      nowPlaying: {
        item: {
          id: 1,
          trackId: 't-1',
          requesterId: 'c-1',
          requesterName: 'Host',
          addedAt: 1,
          votes: 0,
          voters: [],
          pinnedByHost: false,
          boostChance: 0,
          track: {
            id: 't-1',
            source: 'youtube',
            sourceId: 'abc12345678',
            title: 'Evidências',
            artist: 'Chitãozinho & Xororó',
            album: null,
            durationSec: 260,
            thumbnail: null,
            status: 'ready',
            progress: 1,
            error: null,
          },
        },
        startedAt: 1,
        positionSec: 12,
        paused: false,
      },
      queue: [],
    };

    const hostLyrics = renderToStaticMarkup(
      <Remote
        locationHref="https://jkbox.example.com/remote"
        initialView="lyrics"
        initialState={nowPlayingState}
        initialConfig={config}
        initialHostVerified={true}
      />,
    );
    expect(hostLyrics).toContain('Sincronia da letra:');
    expect(hostLyrics).toContain('-0.5s');
    expect(hostLyrics).toContain('+0.5s');
    expect(hostLyrics).toContain('Rebuscar');

    const guestLyrics = renderToStaticMarkup(
      <Remote
        locationHref="https://jkbox.example.com/remote"
        initialView="lyrics"
        initialState={nowPlayingState}
        initialConfig={config}
        initialHostVerified={false}
      />,
    );
    expect(guestLyrics).not.toContain('Sincronia da letra:');
    expect(guestLyrics).not.toContain('data-testid="remote-card-play-pause"');
    expect(guestLyrics).not.toContain('data-testid="remote-card-skip"');

    expect(hostLyrics).toContain('data-testid="remote-card-play-pause"');
    expect(hostLyrics).toContain('data-testid="remote-card-skip"');
    expect(hostLyrics).toContain('min-h-[44px] min-w-[44px]');
  });

  it('atua na saída ativa ao pausar/retomar (Spotify Connect vs TV local)', async () => {
    const pauseSpy = vi.spyOn(api, 'spotifyPause').mockResolvedValue({ ok: true, paused: true });
    const resumeSpy = vi.spyOn(api, 'spotifyResume').mockResolvedValue({ ok: true, paused: false });
    const kioskSpy = vi.fn().mockResolvedValue({ ok: true });

    const spotifyOutput = { type: 'spotify' as const, deviceId: 'dev-1', deviceName: 'Home Theater 2' };
    expect(formatPlaybackToggleLabel(spotifyOutput, false)).toBe('Pausar (Spotify · Home Theater 2)');
    expect(formatPlaybackToggleLabel({ type: 'local' }, true)).toBe('Tocar (TV · Player local)');

    await toggleActivePlayback(spotifyOutput, false, kioskSpy);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    await toggleActivePlayback(spotifyOutput, true, kioskSpy);
    expect(resumeSpy).toHaveBeenCalledTimes(1);

    await toggleActivePlayback({ type: 'local' }, false, kioskSpy);
    expect(kioskSpy).toHaveBeenCalledWith({ action: 'pause' });
    await toggleActivePlayback({ type: 'local' }, true, kioskSpy);
    expect(kioskSpy).toHaveBeenCalledWith({ action: 'play' });

    pauseSpy.mockRestore();
    resumeSpy.mockRestore();
  });

  it('fecha modais com Esc e prende Tab/Shift+Tab dentro do diálogo', () => {
    const makeBtn = () => ({ focus: vi.fn(), hasAttribute: () => false, getAttribute: () => null, closest: () => null }) as unknown as HTMLElement;
    const first = makeBtn();
    const middle = makeBtn();
    const last = makeBtn();
    const dialog = {
      contains: (el: unknown) => el === first || el === middle || el === last || el === dialog,
      querySelectorAll: () => [first, middle, last],
      focus: vi.fn(),
    } as unknown as HTMLElement;

    expect(resolveModalTabTarget(dialog, [first, middle, last], last, false)).toBe(first);
    expect(resolveModalTabTarget(dialog, [first, middle, last], middle, false)).toBeNull();
    expect(resolveModalTabTarget(dialog, [first, middle, last], first, true)).toBe(last);
    expect(resolveModalTabTarget(dialog, [first, middle, last], dialog, true)).toBe(last);

    const onClose = vi.fn();
    const escBlocked = {
      key: 'Escape',
      shiftKey: false,
      defaultPrevented: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    expect(handleModalKeyDown(escBlocked, { dialog, activeElement: first, closeDisabled: true, onClose })).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    const escAllowed = { ...escBlocked, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(handleModalKeyDown(escAllowed, { dialog, activeElement: first, closeDisabled: false, onClose })).toBe(true);
    expect(escAllowed.preventDefault).toHaveBeenCalledTimes(1);
    expect(escAllowed.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    const tabAtEnd = {
      key: 'Tab',
      shiftKey: false,
      defaultPrevented: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    expect(handleModalKeyDown(tabAtEnd, { dialog, activeElement: last, onClose })).toBe(true);
    expect(tabAtEnd.preventDefault).toHaveBeenCalledTimes(1);
    expect((first as unknown as { focus: ReturnType<typeof vi.fn> }).focus).toHaveBeenCalledTimes(1);
  });

  it('mantém pilha de modais para que Esc feche apenas o modal do topo', () => {
    const settingsToken = pushModalStackToken();
    const confirmToken = pushModalStackToken();

    expect(isTopModalStackToken(settingsToken)).toBe(false);
    expect(isTopModalStackToken(confirmToken)).toBe(true);

    const closeSettings = vi.fn();
    const closeConfirm = vi.fn();
    const event = {
      key: 'Escape',
      shiftKey: false,
      defaultPrevented: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };

    if (isTopModalStackToken(settingsToken)) {
      handleModalKeyDown(event, { dialog: null, activeElement: null, onClose: closeSettings });
    }
    if (isTopModalStackToken(confirmToken)) {
      handleModalKeyDown(event, { dialog: null, activeElement: null, onClose: closeConfirm });
    }

    expect(closeConfirm).toHaveBeenCalledTimes(1);
    expect(closeSettings).not.toHaveBeenCalled();

    removeModalStackToken(confirmToken);
    expect(isTopModalStackToken(settingsToken)).toBe(true);

    const nextEvent = {
      key: 'Escape',
      shiftKey: false,
      defaultPrevented: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    if (isTopModalStackToken(settingsToken)) {
      handleModalKeyDown(nextEvent, { dialog: null, activeElement: null, onClose: closeSettings });
    }
    expect(closeSettings).toHaveBeenCalledTimes(1);

    removeModalStackToken(settingsToken);
  });

  it('expõe volume da saída ativa, atalho de saída e estado claro do ícone Host no player principal', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: {
          id: 10,
          trackId: 't-10',
          requesterId: 'host-1',
          requesterName: 'Host',
          addedAt: 1,
          votes: 0,
          voters: [],
          pinnedByHost: false,
          boostChance: 0,
          track: {
            id: 't-10',
            source: 'youtube',
            sourceId: 'yt-10',
            title: 'Evidências',
            artist: 'Chitãozinho & Xororó',
            album: null,
            durationSec: 279,
            thumbnail: null,
            status: 'ready',
            progress: 1,
            error: null,
          },
        },
        startedAt: 1,
        positionSec: 12,
        paused: false,
      },
      queue: [],
    };

    const lockedHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={config}
        initialHostVerified={false}
        initialMenuOpen={true}
        clientId="g-1"
      />,
    );
    expect(lockedHtml).toContain('data-host-state="locked"');
    expect(lockedHtml).not.toContain('data-testid="remote-output-shortcut"');

    const spotifyConfig: AppConfig = {
      ...config,
      playbackOutput: { type: 'spotify', deviceId: 'dev-1', deviceName: 'todo lugar' },
    };
    const unlockedHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={spotifyConfig}
        initialHostVerified={true}
        initialMenuOpen={true}
        clientId="h-1"
      />,
    );
    expect(unlockedHtml).toContain('data-host-state="unlocked"');
    expect(unlockedHtml).toContain('M8 11V6a4 4 0 0 1 7.2-2.4');
    expect(unlockedHtml).toContain('data-testid="remote-now-playing-controls"');
    expect(unlockedHtml).toContain('aria-label="Controles do Host na faixa atual"');
    expect(unlockedHtml).toContain('data-testid="remote-output-shortcut"');
    expect(unlockedHtml).toContain('todo lugar');
    expect(unlockedHtml).toContain('Volume da saída Spotify Connect');
    expect(unlockedHtml).toContain('Diminuir volume da saída ativa');
    expect(unlockedHtml).toContain('Aumentar volume da saída ativa');
  });

  it('recolhe visualização padrão do palco e gestos em acordeões, rebaixa Instalar, consolida Onde tocar e limpa microcopy (#128)', () => {
    const playerHtml = renderToStaticMarkup(
      <RemoteHostPanel
        {...baseProps}
        kioskSettings={{
          defaultStageView: 'video-lyrics',
          videoLyricsOverlay: true,
          reactionsEnabled: true,
          qrAddressMode: 'mdns',
          gesture: { ...DEFAULT_GESTURE_SETTINGS, enabled: true, dwellMs: 560 },
        }}
      />,
    );

    // Acordeões recolhidos por padrão
    expect(playerHtml).toContain('data-stage-default-accordion="true"');
    expect(playerHtml).toContain('aria-expanded="false"');
    expect(playerHtml).not.toContain('Modo Longa Distância (~2m+)');

    // Boxless First: zero cards .glass aninhados dentro do diálogo Host
    expect(playerHtml).not.toContain('class="glass');

    // Seletor Modo no topo de Palco & Festa (antes de pillar-stage-audio) e no topo de Fontes (acima de SpotifyAccountPanel)
    expect(playerHtml).toContain('aria-label="Modo"');
    expect(playerHtml.indexOf('data-testid="playback-mode-selector"')).toBeLessThan(
      playerHtml.indexOf('id="pillar-stage-audio"'),
    );
    const sourcesHtml = renderToStaticMarkup(<RemoteHostPanel {...baseProps} initialTab="sources" />);
    expect(sourcesHtml).toContain('aria-label="Modo"');
    expect(sourcesHtml.indexOf('data-testid="playback-mode-selector"')).toBeLessThan(
      sourcesHtml.indexOf('>Spotify</h3>'),
    );
    expect(sourcesHtml).not.toContain('class="glass');

    // 4ª aba (Acesso & Sistema) com strip compacto QR+PIN, disclosures limpos e zero cards .glass aninhados
    expect(REMOTE_HOST_TABS.find((t) => t.id === 'system')?.label).toBe('Acesso & Sistema');
    const systemHtml = renderToStaticMarkup(<RemoteHostPanel {...baseProps} initialTab="system" />);
    expect(systemHtml).toContain('data-testid="disclosure-pwa"');
    expect(systemHtml).not.toContain('class="glass');
    expect(systemHtml).not.toContain('Explorar catálogo');

    // Microcopy limpa (sem jargões técnicos nem emoji ↗)
    for (const html of [playerHtml, sourcesHtml, systemHtml]) {
      expect(html).not.toContain('./data/music');
      expect(html).not.toContain('Dwell');
      expect(html).not.toContain('560 ms');
      expect(html).not.toContain('Mini-HUD');
      expect(html).not.toContain('↗');
    }
    expect(playerHtml).not.toContain('Kiosk');

    // Gestos expandido (ex: no Kiosk) continua usando "Tempo de resposta" em segundos e "Privacidade na TV"
    const expandedGesturesHtml = renderToStaticMarkup(
      <GestureControlPanel
        settings={{ ...DEFAULT_GESTURE_SETTINGS, enabled: true, dwellMs: 560 }}
        onChange={() => {}}
      />,
    );
    expect(expandedGesturesHtml).toContain('Privacidade na TV');
    expect(expandedGesturesHtml).toContain('Tempo de resposta');
    expect(expandedGesturesHtml).toContain('0,56 s');
    expect(expandedGesturesHtml).not.toContain('Dwell');
    expect(expandedGesturesHtml).not.toContain('560 ms');
    expect(expandedGesturesHtml).not.toContain('Mini-HUD');

    // Toast posicionado na base acima da barra mobile para não cobrir o logo do cabeçalho
    const toastHtml = renderToStaticMarkup(<ToastBanner text="Salvo" />);
    expect(toastHtml).toContain('bottom-20');
    expect(toastHtml).toContain('pointer-events-none');
    expect(toastHtml).not.toContain('top-4');
  });
});
