import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KioskRemoteControls } from '../components/KioskRemoteControls';
import { RemoteHostPanel, type RemoteHostPanelProps } from '../components/RemoteHostPanel';
import { Remote } from '../pages/Remote';
import { DEFAULT_GESTURE_SETTINGS } from './gestureEngine';
import { createStandbyWakeTrigger } from './kioskStandby';
import type { AppConfig, JukeboxState } from './types';

const baseConfig: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
  audioFormat: 'mp3',
  videoMode: 'cache',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  standby: false,
  spotify: { configured: false, connected: false, playbackAuthorized: false, playlistId: null, playlistUrl: null, redirectUri: '' },
  mdns: null,
};

const baseState: JukeboxState = {
  nowPlaying: {
    item: {
      id: 1,
      trackId: 't-1',
      requesterId: 'h-1',
      requesterName: 'Host',
      addedAt: 1,
      votes: 0,
      voters: [],
      pinnedByHost: false,
      boostChance: 0,
      track: {
        id: 't-1',
        source: 'youtube',
        sourceId: 'yt-1',
        title: 'Evidências',
        artist: 'Chitãozinho & Xororó',
        album: null,
        durationSec: 240,
        thumbnail: null,
        status: 'ready',
        progress: 1,
        error: null,
      },
    },
    startedAt: 1,
    positionSec: 10,
    paused: false,
  },
  queue: [],
};

describe('Standby UI — /remote (Host vs Convidado) e KioskRemoteControls (#156)', () => {
  it('exibe estado "Tela em standby" e botão "Ligar tela" apenas para o Host', () => {
    const normalHostHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialState={baseState}
        initialConfig={{ ...baseConfig, standby: false }}
        initialHostVerified={true}
        initialPowerStatus={{ standby: false, backend: 'dpms+backlight', panel: 'on', drm: 'On', lastError: null }}
        clientId="h-1"
      />,
    );
    expect(normalHostHtml).not.toContain('data-testid="remote-standby-status"');
    expect(normalHostHtml).not.toContain('Tela em standby');

    const standbyHostHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialState={baseState}
        initialConfig={{ ...baseConfig, standby: true }}
        initialHostVerified={true}
        initialPowerStatus={{ standby: true, backend: 'dpms+backlight', panel: 'off', drm: 'Standby', lastError: null }}
        clientId="h-1"
      />,
    );
    expect(standbyHostHtml).toContain('data-testid="remote-standby-status"');
    expect(standbyHostHtml).toContain('Tela em standby');
    expect(standbyHostHtml).toContain('data-testid="remote-header-wake-btn"');
    expect(standbyHostHtml).toContain('Ligar tela');
    // Busca/Acervo/Fila continuam operacionais em standby
    expect(standbyHostHtml).toContain('Buscar');

    const standbyGuestHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialState={baseState}
        initialConfig={{ ...baseConfig, standby: true }}
        initialHostVerified={false}
        clientId="g-1"
      />,
    );
    expect(standbyGuestHtml).toContain('data-testid="remote-standby-status"');
    expect(standbyGuestHtml).toContain('Tela em standby');
    expect(standbyGuestHtml).not.toContain('data-testid="remote-header-wake-btn"');
    expect(standbyGuestHtml).not.toContain('Ligar tela');
    expect(standbyGuestHtml).not.toContain('Desligar tela');
  });

  it('renderiza botão "Desligar tela" / "Ligar tela" (>=44px) e desabilita quando backend === "none" sem aviso falso de CEC', () => {
    const readyHtml = renderToStaticMarkup(
      <KioskRemoteControls
        onToast={() => {}}
        standby={false}
        powerStatus={{ standby: false, backend: 'dpms+backlight', panel: 'on', drm: 'On', lastError: null }}
        kioskSettings={{
          defaultStageView: 'cover',
          videoLyricsOverlay: false,
          reactionsEnabled: true,
          qrAddressMode: null,
          autoStandbyMinutes: 15,
          gesture: DEFAULT_GESTURE_SETTINGS,
        }}
      />,
    );
    expect(readyHtml).toContain('data-testid="kiosk-standby-toggle"');
    expect(readyHtml).toContain('Desligar tela');
    expect(readyHtml).toContain('min-h-11');
    expect(readyHtml).not.toContain('disabled=""');
    expect(readyHtml).not.toContain('data-testid="kiosk-power-unavailable-hint"');
    expect(readyHtml).toContain('Standby automático');
    expect(readyHtml).toContain('15 min sem tocar');

    const unavailableHtml = renderToStaticMarkup(
      <KioskRemoteControls
        onToast={() => {}}
        standby={false}
        powerStatus={{ standby: false, backend: 'none', panel: 'on', drm: 'unknown', lastError: 'no X11 display' }}
      />,
    );
    expect(unavailableHtml).toContain('data-testid="kiosk-standby-toggle"');
    expect(unavailableHtml).toContain('disabled=""');
    expect(unavailableHtml).toContain('data-testid="kiosk-power-unavailable-hint"');
    expect(unavailableHtml).toContain('nenhum backend DPMS/backlight/CEC detectado');
    expect(unavailableHtml).not.toContain('Sua TV não suporta CEC');
  });

  it('propaga standby e powerStatus pelo RemoteHostPanel', () => {
    const props: RemoteHostPanelProps = {
      config: baseConfig,
      playbackOutput: { type: 'local' },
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
      standby: true,
      powerStatus: { standby: true, backend: 'dpms', panel: 'off', drm: 'Standby', lastError: null },
    };
    const html = renderToStaticMarkup(<RemoteHostPanel {...props} />);
    expect(html).toContain('data-testid="kiosk-controls-standby-badge"');
    expect(html).toContain('Tela em standby');
    expect(html).toContain('Ligar tela');
  });
});

describe('createStandbyWakeTrigger — wake via API em entrada física do Kiosk (#156)', () => {
  it('chama wakeApi apenas quando em standby, aplica cooldown e permite retry em erro', async () => {
    let standby = false;
    let clock = 10_000;
    const wakeApi = vi.fn(async () => {
      standby = false;
      return { standby: false };
    });
    const onWakeResolved = vi.fn();

    const trigger = createStandbyWakeTrigger({
      isStandby: () => standby,
      wakeApi,
      onWakeResolved,
      cooldownMs: 1500,
      now: () => clock,
    });

    // Fora de standby não dispara chamada
    expect(trigger()).toBe(false);
    expect(wakeApi).not.toHaveBeenCalled();

    // Em standby: primeira entrada física acorda via API
    standby = true;
    expect(trigger()).toBe(true);
    expect(wakeApi).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(onWakeResolved).toHaveBeenCalledWith(false);

    // Cooldown evita spam se ainda marcado como standby localmente
    standby = true;
    clock += 500;
    expect(trigger()).toBe(false);
    expect(wakeApi).toHaveBeenCalledTimes(1);

    // Após cooldown, novo evento dispara novamente
    clock += 1500;
    expect(trigger()).toBe(true);
    expect(wakeApi).toHaveBeenCalledTimes(2);
    await Promise.resolve();

    // Em caso de falha de rede, libera retry imediato no próximo toque/tecla
    const failingWake = vi.fn(async () => {
      throw new Error('network');
    });
    const retryTrigger = createStandbyWakeTrigger({
      isStandby: () => true,
      wakeApi: failingWake,
      onWakeResolved: () => {},
      cooldownMs: 1500,
      now: () => clock,
    });
    expect(retryTrigger()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(retryTrigger()).toBe(true);
    expect(failingWake).toHaveBeenCalledTimes(2);
  });
});
