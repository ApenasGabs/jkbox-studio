import type { ExplicitFilterConfig } from '../types.js';

export const DEFAULT_EXPLICIT_FILTER: ExplicitFilterConfig = {
  blockExplicit: false,
  hideExplicitWhenBlocked: false,
  autoRemoveQueuedOnBlock: false,
};

export interface ExplicitFilterPatch {
  blockExplicit?: boolean;
  hideExplicitWhenBlocked?: boolean;
  autoRemoveQueuedOnBlock?: boolean;
  removeQueued?: boolean;
  skipCurrentIfExplicit?: boolean;
}

export function normalizeExplicitFilter(raw: unknown): ExplicitFilterConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_EXPLICIT_FILTER };
  }
  const obj = raw as Record<string, unknown>;
  return {
    blockExplicit: typeof obj.blockExplicit === 'boolean' ? obj.blockExplicit : DEFAULT_EXPLICIT_FILTER.blockExplicit,
    hideExplicitWhenBlocked:
      typeof obj.hideExplicitWhenBlocked === 'boolean'
        ? obj.hideExplicitWhenBlocked
        : DEFAULT_EXPLICIT_FILTER.hideExplicitWhenBlocked,
    autoRemoveQueuedOnBlock:
      typeof obj.autoRemoveQueuedOnBlock === 'boolean'
        ? obj.autoRemoveQueuedOnBlock
        : DEFAULT_EXPLICIT_FILTER.autoRemoveQueuedOnBlock,
  };
}

export function mergeExplicitFilter(
  current: ExplicitFilterConfig,
  patch: Pick<ExplicitFilterPatch, 'blockExplicit' | 'hideExplicitWhenBlocked' | 'autoRemoveQueuedOnBlock'>,
): ExplicitFilterConfig {
  return normalizeExplicitFilter({
    blockExplicit: patch.blockExplicit !== undefined ? patch.blockExplicit : current.blockExplicit,
    hideExplicitWhenBlocked:
      patch.hideExplicitWhenBlocked !== undefined ? patch.hideExplicitWhenBlocked : current.hideExplicitWhenBlocked,
    autoRemoveQueuedOnBlock:
      patch.autoRemoveQueuedOnBlock !== undefined ? patch.autoRemoveQueuedOnBlock : current.autoRemoveQueuedOnBlock,
  });
}

export type ParseExplicitFilterResult =
  | { ok: true; patch: ExplicitFilterPatch }
  | { ok: false; error: string };

const ALLOWED_FILTER_KEYS = new Set([
  'blockExplicit',
  'hideExplicitWhenBlocked',
  'autoRemoveQueuedOnBlock',
  'removeQueued',
  'skipCurrentIfExplicit',
]);

export function parseExplicitFilterPatch(body: unknown): ParseExplicitFilterResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Corpo inválido' };
  }
  const raw = body as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => !ALLOWED_FILTER_KEYS.has(k));
  if (unknown.length > 0) {
    return { ok: false, error: `Campos não permitidos: ${unknown.join(', ')}` };
  }

  const patch: ExplicitFilterPatch = {};
  for (const key of [
    'blockExplicit',
    'hideExplicitWhenBlocked',
    'autoRemoveQueuedOnBlock',
    'removeQueued',
    'skipCurrentIfExplicit',
  ] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] !== 'boolean') {
      return { ok: false, error: `${key} deve ser booleano` };
    }
    patch[key] = raw[key];
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Informe ao menos uma configuração de filtro explícito para atualizar' };
  }

  return { ok: true, patch };
}

const CLEAN_MARKER_RE =
  /[\(\[]\s*(?:clean(?:\s+version)?|radio\s+edit|vers[aã]o\s+limpa|censored)\s*[\)\]]/i;
const EXPLICIT_BRACKET_RE =
  /[\(\[]\s*(?:explicit(?:\s+version)?|proibid[aã]o|18\+|\+18)\s*[\)\]]/i;
const EXPLICIT_WORD_RE = /(?:^|[\s\-–—])(?:proibid[aã]o|18\+|\+18)(?=$|[\s\-–—])/i;

/**
 * Extracts explicit/clean signals from a raw YouTube title before noise-stripping removes `(explicit)`/`(clean)`.
 * Returns `true` for explicit, `false` for clean/radio edit, or `undefined` when no marker is present.
 */
export function detectExplicitTitleMarker(rawTitle: string | null | undefined): boolean | undefined {
  const title = rawTitle?.trim();
  if (!title) return undefined;
  if (CLEAN_MARKER_RE.test(title)) return false;
  if (EXPLICIT_BRACKET_RE.test(title) || EXPLICIT_WORD_RE.test(title)) return true;
  return undefined;
}
