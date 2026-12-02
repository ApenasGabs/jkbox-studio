import type { CoverReviewResult } from './types';

/** Toast text for a cover review (#85); `scope` names what was reviewed ("no acervo", 'em "Radio"'). */
export function coverReviewMessage({ checked, updated, failed }: CoverReviewResult, scope: string): string {
  if (checked === 0) return `Nenhuma faixa para revisar ${scope}`;
  const parts = [updated > 0 ? `${updated} capa(s) corrigida(s)` : 'Todas as capas já estavam corretas'];
  if (failed > 0) parts.push(`${failed} sem capa oficial encontrada`);
  return `${parts.join(' · ')} ${scope}`;
}
