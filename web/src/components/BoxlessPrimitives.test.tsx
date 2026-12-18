import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DisclosureRow,
  SegmentedPills,
  SettingSectionHeader,
  StatusPill,
} from './BoxlessPrimitives';
import { DiscIcon, LockIcon, SettingsIcon, SparkleIcon } from './Icons';

describe('Palco Vivo v2 Design Tokens (ADR-0001)', () => {
  it('defines dark-only v2 tokens, glass surface, and typography fallbacks in index.css', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');

    expect(css).toContain('color-scheme: dark');
    expect(css).toContain('--jk-ink: #07080c');
    expect(css).toContain('--jk-vinyl: #050506');
    expect(css).toContain('--jk-amber: #f5a524');
    expect(css).toContain('--jk-amber-ink: #050506');
    expect(css).toContain('--jk-emerald: #22c55e');
    expect(css).toContain('rgba(14, 16, 23, 0.78)');
    expect(css).toContain('rgba(255, 255, 255, 0.08)');
    expect(css).toContain('Space Grotesk');
    expect(css).toContain('Plus Jakarta Sans');
    expect(css).toContain('JetBrains Mono');
    expect(css).toContain('.jk-glass');
  });
});

describe('Boxless Primitives & Optical Icon Alignment', () => {
  it('renders SettingSectionHeader with display typography, hairline divider, and aligned icon', () => {
    const html = renderToStaticMarkup(
      <SettingSectionHeader
        id="sec-palco"
        title="Palco & Festa"
        description="Ajuste o visual da TV e regras da fila."
        icon={<SparkleIcon />}
        action={<StatusPill variant="live">Ao vivo</StatusPill>}
      />,
    );

    expect(html).toContain('id="sec-palco"');
    expect(html).toContain('jk-font-display');
    expect(html).toContain('border-b border-[color:var(--jk-hairline)]');
    expect(html).toContain('inline-flex h-5 w-5 shrink-0 items-center justify-center');
    expect(html).toContain('text-zinc-400');
    expect(html).toContain('Ao vivo');
  });

  it('renders StatusPill with inline-flex optical alignment and 14px icon sizing', () => {
    const amberHtml = renderToStaticMarkup(
      <StatusPill variant="amber" icon={<LockIcon />}>
        Modo Host
      </StatusPill>,
    );
    const liveHtml = renderToStaticMarkup(
      <StatusPill variant="live" icon={<DiscIcon />}>
        Spotify ativo
      </StatusPill>,
    );

    expect(amberHtml).toContain('inline-flex items-center gap-1.5');
    expect(amberHtml).toContain('leading-none');
    expect(amberHtml).toContain('h-3.5 w-3.5 shrink-0');
    expect(amberHtml).toContain('bg-[color:var(--jk-amber)]');
    expect(amberHtml).toContain('text-[color:var(--jk-amber-ink)]');

    expect(liveHtml).toContain('bg-[color:var(--jk-emerald)]');
    expect(liveHtml).toContain('Spotify ativo');
  });

  it('renders DisclosureRow with >=44x44px touch target, aria-expanded, and chevron alignment', () => {
    const expandableHtml = renderToStaticMarkup(
      <DisclosureRow
        title="Controle por gestos"
        description="Ativar câmera no Kiosk"
        icon={<SettingsIcon />}
        value={<StatusPill variant="neutral">Desligado</StatusPill>}
        expanded={true}
      />,
    );
    const linkHtml = renderToStaticMarkup(
      <DisclosureRow title="Abrir guia" href="/docs/guide" icon={<DiscIcon />} />,
    );

    expect(expandableHtml).toContain('min-h-11 min-w-11');
    expect(expandableHtml).toContain('aria-expanded="true"');
    expect(expandableHtml).toContain('rotate-180');
    expect(expandableHtml).toContain('inline-flex shrink-0 items-center gap-2 leading-none');

    expect(linkHtml).toContain('<a ');
    expect(linkHtml).toContain('href="/docs/guide"');
    expect(linkHtml).toContain('min-h-11 min-w-11');
    expect(linkHtml).not.toContain('aria-expanded');
  });

  it('renders SegmentedPills with >=44x44px buttons, tablist/group semantics, and aligned icons', () => {
    const html = renderToStaticMarkup(
      <SegmentedPills
        ariaLabel="Pilares de configuração"
        role="tablist"
        value="dj"
        onChange={() => {}}
        options={[
          { value: 'palco', label: 'Palco', icon: <SparkleIcon /> },
          { value: 'dj', label: 'DJ & Acervo', icon: <DiscIcon />, badge: 2 },
        ]}
      />,
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Pilares de configuração"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('min-h-11 min-w-11');
    expect(html).toContain('h-4 w-4 shrink-0');
    expect(html).toContain('bg-[color:var(--jk-amber)]');
    expect(html).toContain('jk-font-mono');
  });
});
