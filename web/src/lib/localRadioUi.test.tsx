import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KioskRemoteControls } from '../components/KioskRemoteControls';

const DEFAULT_GESTURE = {
  enabled: false,
  resolution: '240p' as const,
  hudMode: 'skeleton' as const,
  dwellMs: 360,
  minHandScale: 0.18,
  longRange: false,
};

describe('Rádio local (Alexa) — UI do painel Player & TV (#163)', () => {
  it('renderiza o switch Rádio local (Alexa), slider e botões ±0,5s com estado persistido', () => {
    const html = renderToStaticMarkup(
      <KioskRemoteControls
        onToast={() => {}}
        kioskSettings={{
          defaultStageView: 'cover',
          videoLyricsOverlay: false,
          reactionsEnabled: true,
          qrAddressMode: null,
          autoStandbyMinutes: 0,
          localRadioMode: true,
          localRadioDelaySec: 6.5,
          gesture: { ...DEFAULT_GESTURE },
        }}
      />,
    );

    expect(html).toContain('data-testid="kiosk-local-radio-toggle"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('Rádio local (Alexa)');
    expect(html).toContain('Ligado');
    expect(html).toContain('data-testid="kiosk-local-radio-delay-dec"');
    expect(html).toContain('data-testid="kiosk-local-radio-delay-inc"');
    expect(html).toContain('data-testid="kiosk-local-radio-delay-slider"');
    expect(html).toContain('data-testid="kiosk-local-radio-delay-value"');
    expect(html).toContain('6,5 s');
  });

  it('exibe estado desligado por padrão quando localRadioMode é false', () => {
    const html = renderToStaticMarkup(
      <KioskRemoteControls
        onToast={() => {}}
        kioskSettings={{
          defaultStageView: 'cover',
          videoLyricsOverlay: false,
          reactionsEnabled: true,
          qrAddressMode: null,
          autoStandbyMinutes: 0,
          localRadioMode: false,
          localRadioDelaySec: 5,
          gesture: { ...DEFAULT_GESTURE },
        }}
      />,
    );

    expect(html).toContain('data-testid="kiosk-local-radio-toggle"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Desligado');
    expect(html).toContain('5,0 s');
  });
});
