import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QueueList } from '../components/QueueList';
import { HostPinDialog, Remote } from '../pages/Remote';
import type { AppConfig, JukeboxState, SearchResult } from './types';

const CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: {
    configured: true,
    connected: true,
    playbackAuthorized: true,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
  const matches: ReactElement<Record<string, unknown>>[] = [];
  const visit = (cur: ReactNode) => {
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
      return;
    }
    if (!isValidElement(cur)) return;
    const el = cur as ReactElement<Record<string, unknown>>;
    if (predicate(el)) matches.push(el);
    if (el.props) {
      for (const value of Object.values(el.props)) {
        if (isValidElement(value) || Array.isArray(value)) visit(value as ReactNode);
      }
    }
  };
  visit(node);
  return matches;
}

function hasMinTouchClass(className: string): boolean {
  return /(?:^|\s)(?:min-h-11|min-h-\[44px\]|h-11|h-12|h-14|min-h-14|min-h-28)(?=\s|$)/.test(className);
}

describe('/remote a11y, microcopy & human errors (#99)', () => {
  it('uses short non-truncated search placeholder and SVG icons instead of control emojis', () => {
    const html = renderToStaticMarkup(
      <Remote initialView="search" initialConfig={CONFIG} initialHostVerified={true} clientId="host-1" />,
    );

    expect(html).toContain('placeholder="Música, artista ou link"');
    expect(html).not.toContain('Nome da música ou link do YouTube/Spotify');
    expect(html).not.toContain('🔎');
    expect(html).not.toContain('🎶');
    expect(html).not.toContain('🕘');
    expect(html).not.toContain('📚');
    expect(html).not.toContain('🔒');
    expect(html).not.toContain('🔓');
    expect(html).not.toContain('⚙︎');
  });

  it('separates redundant artist prefix from long titles and wraps up to 2 lines', () => {
    const longResult: SearchResult = {
      source: 'youtube',
      sourceId: 'yt-evid-long',
      title: 'Chitãozinho & Xororó - Evidências (Ao Vivo em São Paulo Especial 50 Anos)',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      cached: true,
    };

    const html = renderToStaticMarkup(
      <Remote initialView="search" initialResults={[longResult]} initialConfig={CONFIG} clientId="guest-1" />,
    );

    expect(html).toContain('line-clamp-2');
    expect(html).toContain('Evidências (Ao Vivo em São Paulo Especial 50 Anos)');
    expect(html).toContain('Chitãozinho &amp; Xororó · 4:39');
    expect(html).not.toContain('Chitãozinho &amp; Xororó - Evidências');
  });

  it('guarantees >=44px touch target utility classes on interactive controls in Remote and QueueList', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: {
          id: 1,
          trackId: 't-1',
          requesterId: 'guest-1',
          requesterName: 'Ana',
          addedAt: 1,
          votes: 0,
          voters: [],
          pinnedByHost: false,
          boostChance: 0,
          track: {
            id: 't-1',
            source: 'youtube',
            sourceId: 'yt-1',
            title: 'Chitãozinho & Xororó - Sinônimos',
            artist: '',
            album: null,
            durationSec: 240,
            thumbnail: null,
            status: 'ready',
            progress: 1,
            error: null,
          },
        },
        startedAt: 1,
        positionSec: 15,
        paused: false,
      },
      queue: [
        {
          id: 2,
          trackId: 't-2',
          requesterId: 'guest-2',
          requesterName: 'Bia',
          addedAt: 2,
          votes: 1,
          voters: ['guest-1'],
          pinnedByHost: false,
          boostChance: 25,
          track: {
            id: 't-2',
            source: 'youtube',
            sourceId: 'yt-2',
            title: 'Música com Erro',
            artist: 'Banda X',
            album: null,
            durationSec: 200,
            thumbnail: null,
            status: 'error',
            progress: 0,
            error: 'ERROR: [youtube] fail',
          },
        },
      ],
    };

    const queueTree = QueueList({
      queue: state.queue,
      downloads: {},
      clientId: 'guest-1',
      onVote: () => {},
      onRemove: () => {},
      onRetry: () => {},
      canRemove: () => true,
      canRetry: () => true,
      canManageFailed: true,
      onRetryAllFailed: () => {},
      onClearFailed: () => {},
      canReorder: true,
      onPlayNext: () => {},
      onMoveItem: () => {},
    });

    const queueButtons = findElements(queueTree, (el) => el.type === 'button');
    expect(queueButtons.length).toBeGreaterThan(0);
    for (const btn of queueButtons) {
      expect(hasMinTouchClass(String(btn.props.className ?? ''))).toBe(true);
    }

    for (const view of ['search', 'queue', 'lyrics', 'history'] as const) {
      const html = renderToStaticMarkup(
        <Remote
          initialView={view}
          initialState={state}
          initialConfig={CONFIG}
          initialHostVerified={true}
          initialResults={[
            {
              source: 'youtube',
              sourceId: 'yt-res-1',
              title: 'Chitãozinho & Xororó - Evidências',
              artist: 'Chitãozinho & Xororó',
              durationSec: 279,
              cached: true,
            },
          ]}
          initialHistory={state.queue}
          clientId="host-1"
          locationHref="http://127.0.0.1:3000/remote"
        />,
      );

      const tags = [...html.matchAll(/<(button|input|a)\b[^>]*>/g)].map((m) => m[0]);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        const classMatch = tag.match(/class="([^"]*)"/);
        expect(classMatch, `Expected class attribute on ${tag}`).not.toBeNull();
        expect(hasMinTouchClass(classMatch![1]), `Expected >=44px touch target class on ${tag}`).toBe(true);
      }
    }
  });

  it('keeps sticky header compact (no guest name input or tablist inside header) and enforces >= 8px gap on controls', () => {
    const html = renderToStaticMarkup(
      <Remote initialView="queue" initialConfig={CONFIG} initialHostVerified={true} clientId="host-1" />,
    );

    const headerMatch = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/);
    expect(headerMatch).not.toBeNull();
    const headerHtml = headerMatch![1];
    expect(headerHtml).not.toContain('Alterar seu nome de exibição');
    expect(headerHtml).not.toContain('role="tablist"');
    expect(html).toContain('gap-2');
    expect(html).toContain('aria-label="Abas do controle remoto"');
  });

  it('provides accessible labels on search and PIN inputs and avoids opaque + PL acronym in cards', () => {
    const searchHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={CONFIG}
        initialHostVerified={true}
        initialResults={[
          {
            source: 'youtube',
            sourceId: 'yt-1',
            title: 'Evidências',
            artist: 'Chitãozinho & Xororó',
            durationSec: 279,
            cached: true,
            trackId: 'tr-1',
          },
        ]}
        clientId="host-1"
      />,
    );
    expect(searchHtml).toContain('aria-label="Buscar música, artista ou link"');
    expect(searchHtml).not.toContain('>+ PL<');
    expect(searchHtml).toContain('aria-label="Mais ações para Evidências"');

    const pinDialogHtml = renderToStaticMarkup(
      <HostPinDialog
        pinInput=""
        pinError={null}
        pinBusy={false}
        returnFocusTo={null}
        onPinChange={() => {}}
        onSubmit={(e) => e.preventDefault()}
        onClose={() => {}}
      />,
    );
    expect(pinDialogHtml).toContain('aria-label="PIN do host"');
  });

  it('keeps sticky header above desktop static tab nav and uses SVG icon for Reagir trigger (#140)', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: {
          id: 1,
          trackId: 't-1',
          requesterId: 'guest-1',
          requesterName: 'Ana',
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
            durationSec: 279,
            thumbnail: null,
            status: 'ready',
            progress: 1,
            error: null,
          },
        },
        startedAt: 1,
        positionSec: 20,
        paused: false,
      },
      queue: [],
    };

    const html = renderToStaticMarkup(
      <Remote initialView="queue" initialState={state} initialConfig={CONFIG} initialHostVerified={true} clientId="host-1" />,
    );

    const headerTag = html.match(/<header\b[^>]*>/)?.[0] ?? '';
    expect(headerTag).toContain('sticky');
    expect(headerTag).toContain('top-0');
    expect(headerTag).toContain('z-30');
    expect(headerTag).toContain('sm:bg-ink');

    const navTag = html.match(/<nav\b[^>]*aria-label="Navegação principal"[^>]*>/)?.[0] ?? '';
    expect(navTag).toContain('fixed');
    expect(navTag).toContain('z-20');
    expect(navTag).toContain('sm:static');
    expect(navTag).toContain('sm:z-auto');

    const reactButton = html.match(/<button\b[^>]*aria-label="Reagir na TV"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(reactButton).toContain('<svg');
    expect(reactButton).not.toContain('🔥');
  });

  it('satisfies WCAG 2.5.3 Label in Name on the "Meus pedidos" name button and avoids dangling aria-controls (#173)', () => {
    const state: JukeboxState = {
      nowPlaying: null,
      queue: [
        {
          id: 71,
          trackId: 't-71',
          requesterId: 'host-1',
          requesterName: 'Gabs',
          addedAt: 1000,
          votes: 0,
          voters: [],
          pinnedByHost: false,
          boostChance: 0,
          track: {
            id: 't-71',
            source: 'youtube',
            sourceId: 'yt-71',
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
      ],
    };

    const hostNamedHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={CONFIG}
        initialHostVerified={true}
        initialName="Gabs"
        clientId="host-1"
      />,
    );
    const hostNamedBtn =
      hostNamedHtml.match(/<button\b[^>]*data-testid="my-orders-edit-name"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(hostNamedBtn).toContain('<span>Host · Gabs</span>');
    expect(hostNamedBtn).toContain('aria-label="Host · Gabs — editar seu nome"');

    const hostExpandedToggle =
      hostNamedHtml.match(/<button\b[^>]*data-testid="my-orders-toggle"[^>]*>/)?.[0] ?? '';
    expect(hostExpandedToggle).toContain('aria-expanded="true"');
    expect(hostExpandedToggle).toContain('aria-controls="my-orders-list"');
    expect(hostNamedHtml).toContain('<ul id="my-orders-list"');

    const hostUnnamedHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={CONFIG}
        initialHostVerified={true}
        initialName=""
        clientId="host-1"
      />,
    );
    const hostUnnamedBtn =
      hostUnnamedHtml.match(/<button\b[^>]*data-testid="my-orders-edit-name"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(hostUnnamedBtn).toContain('<span>Host</span>');
    expect(hostUnnamedBtn).toContain('aria-label="Host — editar seu nome"');

    const guestCollapsedHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={CONFIG}
        initialHostVerified={false}
        initialName="Ana"
        initialMyOrdersCollapsed={true}
        clientId="host-1"
      />,
    );
    const guestBtn =
      guestCollapsedHtml.match(/<button\b[^>]*data-testid="my-orders-edit-name"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(guestBtn).toContain('<span>Ana</span>');
    expect(guestBtn).toContain('aria-label="Ana — editar seu nome"');

    const collapsedToggle =
      guestCollapsedHtml.match(/<button\b[^>]*data-testid="my-orders-toggle"[^>]*>/)?.[0] ?? '';
    expect(collapsedToggle).toContain('aria-expanded="false"');
    expect(collapsedToggle).not.toContain('aria-controls=');
    expect(guestCollapsedHtml).not.toContain('id="my-orders-list"');
  });
});
