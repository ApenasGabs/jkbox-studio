export type AmbientGlowIntensity = 'subtle' | 'stage' | 'vivid';

interface AmbientCoverGlowProps {
  src?: string | null;
  intensity?: AmbientGlowIntensity;
  className?: string;
}

const INTENSITY_OPACITY: Record<AmbientGlowIntensity, string> = {
  subtle: 'opacity-20',
  stage: 'opacity-30',
  vivid: 'opacity-40',
};

/**
 * Projects a soft, diffused ambient halo behind the stage from the current cover art.
 * Always pairs with a dark scrim so overlaid text maintains WCAG AA contrast, and
 * disables animated transitions when `prefers-reduced-motion: reduce` is active.
 */
export function AmbientCoverGlow({ src, intensity = 'stage', className = '' }: AmbientCoverGlowProps) {
  const normalizedSrc = src?.trim() || null;
  const opacityClass = INTENSITY_OPACITY[intensity];

  return (
    <div
      data-testid="ambient-cover-glow"
      data-intensity={intensity}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 30% 24%, color-mix(in srgb, var(--jk-amber) 14%, transparent), transparent 58%), radial-gradient(circle at 76% 68%, color-mix(in srgb, var(--color-accent) 16%, transparent), transparent 62%)',
        }}
      />
      {normalizedSrc ? (
        <img
          src={normalizedSrc}
          alt=""
          aria-hidden="true"
          decoding="async"
          referrerPolicy="no-referrer"
          className={`h-full w-full scale-125 object-cover blur-3xl transition-opacity duration-700 motion-reduce:transition-none ${opacityClass}`}
        />
      ) : null}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(7, 8, 12, 0.52) 0%, rgba(7, 8, 12, 0.72) 55%, rgba(7, 8, 12, 0.94) 100%)',
        }}
      />
    </div>
  );
}
