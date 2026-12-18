import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QrAccessCard } from '../components/QrAccessCard';
import { HostPanel, Kiosk, StageTabsControls, type HostPanelProps } from '../pages/Kiosk';
import type { AppConfig, Track } from './types';

const sampleConfig = {
  videoMode: 'cache',
  hostPinRequired: false,
  autoDjMode: 'off',
  spotify: { connected: false, configured: false },
} as unknown as AppConfig;

const sampleTrack = {
  id: 'track-1',
  title: 'Evidências',
  artist: 'Chitãozinho & Xororó',
  source: 'youtube',
  status: 'ready',
  durationSec: 270,
} as unknown as Track;

const baseHostProps: HostPanelProps = {
  panelRef: { current: null },
  remoteUrl: 'http://jkbox.local',
  accessTargets: {
    qrUrl: 'http://jkbox.local',
    activeMode: 'mdns',
    mdnsRemoteUrl: 'http://jkbox.local',
    ipRemoteUrl: 'http://198.51.100.10',
    alternateUrl: 'http://198.51.100.10',
    canToggleMode: true,
  },
  publicUrlWarning: null,
  onSelectQrMode: () => {},
  onToggleQrMode: () => {},
  config: sampleConfig,
  playbackOutput: { type: 'local' } as HostPanelProps['playbackOutput'],
  spotifyVolume: 80,
  onSpotifyVolumeChange: () => {},
  smartShuffleEnabled: false,
  smartShuffleBusy: false,
  onToggleSmartShuffle: () => {},
  gestureSettings: { enabled: false } as HostPanelProps['gestureSettings'],
  gestureStatus: 'off',
  gestureFps: 0,
  gestureDelegate: null,
  onGestureSettingsChange: () => {},
  onToast: () => {},
  currentTrack: sampleTrack,
  defaultView: 'cover',
  onDefaultViewChange: () => {},
  reactionsEnabled: true,
  onToggleReactions: () => {},
  onEditCurrentTrack: () => {},
  onAddCurrentToPlaylist: () => {},
  onOpenCatalog: () => {},
  onOpenPlaylistsTab: () => {},
  onDiscoverQueueVibe: () => {},
  onOpenGuestMode: () => {},
  reloadKey: 0,
  onCatalogChanged: () => {},
  onClose: () => {},
  onChanged: () => {},
  onMdnsUpdated: () => {},
  run: async (fn) => {
    await fn();
  },
};

describe('Kiosk layout & HostPanel (Story 2)', () => {
  it('renders StageTabsControls with min-h-11 touch targets, gap-2, and SVG MicIcon without raw emojis', () => {
    const html = renderToStaticMarkup(
      <StageTabsControls
        effectiveStageMode="video"
        hasVideoAvailable
        videoMode="cache"
        videoLyricsOverlay
        spotifyBadge={null}
        onSelectStageMode={() => {}}
        onToggleVideoLyrics={() => {}}
        onOpenSettings={() => {}}
        onAddPlaylist={() => {}}
      />,
    );

    expect(html).toContain('gap-2');
    expect(html).toContain('min-h-11');
    expect(html).toContain('Legenda ON');
    expect(html).toContain('<svg');
    expect(html).not.toContain('🎤');
  });

  it('renders HostPanel with 4 intent-grouped tabs and 44px touch targets', () => {
    const html = renderToStaticMarkup(<HostPanel {...baseHostProps} />);

    expect(html).toContain('role="tablist"');
    expect(html).toContain('grid-cols-4 gap-2');
    expect(html).toContain('Player &amp; Tela');
    expect(html).toContain('Música &amp; DJ');
    expect(html).toContain('Spotify');
    expect(html).toContain('Sistema &amp; Acesso');
    expect(html).toContain('min-h-11 min-w-11');
    expect(html).not.toContain('>✕<');
  });

  it('groups HostPanel sections by intent across all 4 tabs without raw emojis', () => {
    const playerHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="player" />);
    expect(playerHtml).toContain('Visualização padrão do palco');
    expect(playerHtml).toContain('Reações ao vivo');
    expect(playerHtml).toContain('Abrir modo convidado nesta tela');

    const musicHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="music" />);
    expect(musicHtml).toContain('Editar metadados da faixa atual (Evidências)');
    expect(musicHtml).toContain('+ Playlist na faixa atual (Evidências)');
    expect(musicHtml).not.toContain('✎');

    const spotifyHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="spotify" />);
    expect(spotifyHtml).toContain('Spotify');

    const systemHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="system" />);
    expect(systemHtml).toContain('QR Code do Controle Remoto');
  });

  it('renders QrAccessCard address mode toggle with gap-2 (>= 8px) and min-h-11 buttons', () => {
    const html = renderToStaticMarkup(
      <QrAccessCard
        heading="Peça sua música"
        targets={baseHostProps.accessTargets}
        qrSize={96}
        onSelectMode={() => {}}
        onToggleMode={() => {}}
      />,
    );

    expect(html).toContain('gap-2 rounded-lg');
    expect(html).toContain('min-h-11');
  });

  it('renders Kiosk directly without any blocking "Toque para iniciar a Jukebox" overlay', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.stubGlobal('window', {
      location: { origin: 'http://jkbox.local', search: '' },
      matchMedia: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const html = renderToStaticMarkup(<Kiosk />);
      expect(html).not.toContain('Toque para iniciar a Jukebox');
      expect(html).not.toContain('Pressione Enter, Espaço ou toque na tela');
      expect(html).toContain('data-testid="ambient-cover-glow"');
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
