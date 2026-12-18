import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AmbientCoverGlow } from './AmbientCoverGlow';

describe('AmbientCoverGlow', () => {
  it('renders decorative dark scrim and fallback glow without an img when src is empty', () => {
    const html = renderToStaticMarkup(<AmbientCoverGlow src={null} />);

    expect(html).toContain('data-testid="ambient-cover-glow"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('pointer-events-none');
    expect(html).not.toContain('<img');
  });

  it('renders blurred cover image with controlled opacity, scrim, and reduced-motion support', () => {
    const html = renderToStaticMarkup(
      <AmbientCoverGlow src="https://example.com/cover.jpg" intensity="vivid" />,
    );

    expect(html).toContain('data-intensity="vivid"');
    expect(html).toContain('<img');
    expect(html).toContain('src="https://example.com/cover.jpg"');
    expect(html).toContain('alt=""');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('blur-3xl');
    expect(html).toContain('opacity-40');
    expect(html).toContain('motion-reduce:transition-none');
  });

  it('uses subtle and stage opacities to preserve WCAG AA contrast on overlaid text', () => {
    const subtleHtml = renderToStaticMarkup(
      <AmbientCoverGlow src="https://example.com/cover.jpg" intensity="subtle" />,
    );
    const stageHtml = renderToStaticMarkup(<AmbientCoverGlow src="https://example.com/cover.jpg" />);

    expect(subtleHtml).toContain('opacity-20');
    expect(stageHtml).toContain('opacity-30');
    expect(stageHtml).toContain('data-intensity="stage"');
  });
});
