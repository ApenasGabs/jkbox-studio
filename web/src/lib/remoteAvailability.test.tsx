import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SourceBadge } from '../components/SourceBadge';
import { Remote } from '../pages/Remote';
import type { AppConfig, SearchResult } from './types';

const SPOTIFY_CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: false,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: false,
  playbackOutput: { type: 'spotify', deviceId: 'spk-sala', deviceName: 'Caixa da Sala' },
  spotify: {
    configured: true,
    connected: true,
    playbackAuthorized: true,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

const result = (sourceId: string, title: string, playable?: boolean): SearchResult => ({
  source: 'youtube',
  sourceId,
  title,
  artist: 'Banda Teste',
  durationSec: 180,
  thumbnail: null,
  ...(playable === undefined ? {} : { playable }),
});

describe('active output availability on /remote (#94)', () => {
  it('SourceBadge flags only results the active output cannot play', () => {
    const html = renderToStaticMarkup(<SourceBadge source="youtube" cached unavailable />);
    expect(html).toContain('Indisponível no Spotify');
    expect(html).toContain('flex-wrap items-center');
    expect(html.match(/whitespace-nowrap/g)).toHaveLength(3);
    expect(renderToStaticMarkup(<SourceBadge source="youtube" />)).not.toContain('Indisponível no Spotify');
  });

  it('renders the badge on search cards without a Spotify match and no confirmation dialog upfront', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={SPOTIFY_CONFIG}
        initialHostVerified={false}
        initialResults={[
          result('yt-gold-label', '[FREE] Tokio DK x JS da Torre x Leviano Type Beat - GOLD LABEL', false),
          result('yt-matched01', 'One More Time', true),
          result('yt-unknown01', 'Ainda não verificada'),
        ]}
        clientId="guest-me"
      />,
    );
    expect(html.match(/Indisponível no Spotify/g)).toHaveLength(1);
    expect(html).toContain('GOLD LABEL');
    expect(html).not.toContain('role="dialog"');
  });
});
