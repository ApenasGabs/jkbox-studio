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

  it('renders HostPanel with 4 unified pillars in desktop sidebar and 44px touch targets', () => {
    const html = renderToStaticMarkup(<HostPanel {...baseHostProps} downloadsActive={2} />);

    expect(html).toContain('role="tablist"');
    expect(html).toContain('Palco &amp; Festa');
    expect(html).toContain('DJ &amp; Acervo');
    expect(html).toContain('Fontes');
    expect(html).toContain('Acesso &amp; Sistema');
    expect(html).toContain('data-testid="sidebar-downloads-badge"');
    expect(html).toContain('min-h-11 min-w-11');
    expect(html).not.toContain('>✕<');
  });

  it('groups HostPanel sections by intent across all 4 unified pillars without raw emojis', () => {
    const stageHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="stage" />);
    expect(stageHtml).toContain('Áudio e visualização da TV');
    expect(stageHtml).toContain('Visualização padrão do palco');
    expect(stageHtml).toContain('Reações ao vivo na TV');
    expect(stageHtml).toContain('Modo convidado nesta tela');

    const djHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="dj" downloadsActive={3} />);
    expect(djHtml).toContain('Auto-DJ e Mistura IA');
    expect(djHtml).toContain('Fila de downloads');
    expect(djHtml).toContain('data-testid="dj-downloads-badge"');
    expect(djHtml).toContain('Gerenciar playlists');
    expect(djHtml).toContain('Sincronizar capas e letras');
    expect(djHtml).toContain('Editar faixa atual');
    expect(djHtml).toContain('+ Playlist na faixa atual');
    expect(djHtml).not.toContain('✎');

    const sourcesHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="sources" />);
    expect(sourcesHtml).toContain('Spotify Connect');
    expect(sourcesHtml).toContain('YouTube &amp; Downloads');
    expect(sourcesHtml).toContain('Qualidade de mídia');
    expect(sourcesHtml).toContain('Motor de extração (yt-dlp)');

    const systemHtml = renderToStaticMarkup(<HostPanel {...baseHostProps} initialTab="system" />);
    expect(systemHtml).toContain('data-testid="system-access-compact-strip"');
    expect(systemHtml).toContain('QR da TV');
    expect(systemHtml).toContain('Proteção por PIN');
    expect(systemHtml).toContain('Alterar PIN');
    expect(systemHtml).toContain('Endereço na rede (.local)');
    expect(systemHtml).toContain('Instalar como aplicativo (PWA)');
    expect(systemHtml).toContain('Status do servidor Host');
    expect(systemHtml).toContain('Atualização do sistema');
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
