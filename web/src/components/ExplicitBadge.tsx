import type { ExplicitSource } from '../lib/types';

export type ExplicitBadgeVariant = 'default' | 'blocked';

export interface ExplicitBadgeProps {
  variant?: ExplicitBadgeVariant;
  size?: 'xs' | 'sm';
  className?: string;
  title?: string;
}

const VARIANT_CLASSES: Record<ExplicitBadgeVariant, string> = {
  default: 'border-amber-400/45 bg-amber-500/15 text-amber-300',
  blocked: 'border-red-400/45 bg-red-500/15 text-red-300',
};

const SIZE_CLASSES: Record<'xs' | 'sm', string> = {
  xs: 'h-4 min-w-4 px-1 text-[10px]',
  sm: 'h-[18px] min-w-[18px] px-1 text-[11px]',
};

/**
 * Compact square `E` badge for explicit content (Design System v2: JetBrains Mono Bold).
 */
export function ExplicitBadge({
  variant = 'default',
  size = 'sm',
  className = '',
  title = 'Conteúdo explícito',
}: ExplicitBadgeProps) {
  return (
    <span
      role="img"
      aria-label="Conteúdo explícito"
      title={title}
      data-testid="explicit-badge"
      className={`jk-font-mono inline-flex shrink-0 items-center justify-center rounded-[4px] border font-bold leading-none select-none ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
    >
      E
    </span>
  );
}

const SOURCE_LABELS: Record<ExplicitSource, string> = {
  manual: 'Trava manual',
  spotify: 'Detectado via Spotify',
  deezer: 'Detectado via Deezer',
  itunes: 'Detectado via iTunes',
  youtube: 'Detectado via YouTube',
  lyrics: 'Detectado na letra',
  unknown: 'Sem tag nas bases',
};

export function formatExplicitSourceLabel(source: ExplicitSource | null | undefined): string {
  if (!source) return 'Sem tag nas bases';
  return SOURCE_LABELS[source] ?? 'Sem tag nas bases';
}
