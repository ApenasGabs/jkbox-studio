import { ApiError } from './api';

const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  youtube: 'YouTube',
  spotify: 'Spotify',
  local: 'Acervo',
  deezer: 'Deezer',
};

const RAW_TECHNICAL_RE =
  /^(?:error|typeerror|syntaxerror|referenceerror|rangeerror):|\b(?:enoent|econnrefused|enotfound|etimedout|econnreset|spawn\s+\S+|yt-dlp|exit code|http error \d+|failed to fetch|networkerror|fetch failed|abort(?:ed|error))\b|\[youtube\]|\bconfirm you.?re not a bot\b|\bsign in to confirm\b/i;

const BOT_CHECK_RE = /confirm you.?re not a bot|sign in to confirm|--cookies-from-browser|use --cookies/i;
const UNAVAILABLE_RE =
  /video unavailable|private video|this video is not available|has been removed|members-only|not available in your country|copyright/i;
const RATE_LIMIT_RE = /429|too many requests|rate limit/i;
const AUTH_RE = /401|403|unauthorized|invalid_token|token expired|insufficient_scope/i;
const NETWORK_RE =
  /failed to fetch|fetch failed|networkerror|network is unreachable|econnrefused|econnreset|enotfound|etimedout|getaddrinfo|timed out|timeout|unable to download (?:webpage|api page)|http error 5\d\d/i;

export function formatSourceDisplayName(source: string): string {
  return SOURCE_DISPLAY_NAMES[source.toLowerCase()] ?? source;
}

/** Strips raw technical prefixes like `youtube: ERROR: [youtube] id:` from an error string. */
function stripTechnicalPrefixes(raw: string): string {
  return raw
    .replace(/^(?:youtube|spotify|local|deezer)\s*:\s*/i, '')
    .replace(/^ERROR\s*:\s*/i, '')
    .replace(/^\[[^\]]+\]\s*[A-Za-z0-9_-]{6,}:\s*/i, '')
    .replace(/^\[[^\]]+\]\s*/i, '')
    .trim();
}

/**
 * Converts a search-source failure into a human-friendly PT-BR message,
 * never leaking raw `youtube: ERROR: ...` stderr strings to guests or hosts.
 */
export function formatSearchSourceError(source: string, rawMessage: string): string {
  const sourceLabel = formatSourceDisplayName(source);
  const cleaned = stripTechnicalPrefixes(rawMessage);
  const combined = `${rawMessage} ${cleaned}`;

  if (BOT_CHECK_RE.test(combined)) {
    return sourceLabel === 'YouTube'
      ? 'O YouTube bloqueou a busca automática agora. Tente a aba Spotify ou Acervo.'
      : `O ${sourceLabel} bloqueou a busca automática agora. Tente novamente em instantes.`;
  }
  if (UNAVAILABLE_RE.test(combined)) {
    return `Esse conteúdo não está disponível no ${sourceLabel} (privado, removido ou bloqueado).`;
  }
  if (RATE_LIMIT_RE.test(combined)) {
    return `Muitas buscas seguidas no ${sourceLabel}. Aguarde alguns segundos e tente de novo.`;
  }
  if (AUTH_RE.test(combined)) {
    return sourceLabel === 'Spotify'
      ? 'A sessão do Spotify expirou. Peça ao Host para reconectar nas Configurações.'
      : `Sem autorização para consultar o ${sourceLabel} agora.`;
  }
  if (NETWORK_RE.test(combined)) {
    return `Sem resposta do ${sourceLabel} agora. Verifique a internet e tente novamente.`;
  }
  if (!cleaned || RAW_TECHNICAL_RE.test(rawMessage) || RAW_TECHNICAL_RE.test(cleaned)) {
    return `Não foi possível buscar no ${sourceLabel} agora. Tente novamente em instantes.`;
  }

  return cleaned;
}

/** Converts any thrown error into a concise human-readable PT-BR message. */
export function formatUserError(err: unknown, fallback = 'Algo deu errado. Tente novamente em instantes.'): string {
  if (err instanceof ApiError && err.status >= 500 && !err.message.trim()) {
    return 'O servidor não respondeu como esperado. Tente novamente em instantes.';
  }

  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  if (BOT_CHECK_RE.test(trimmed)) {
    return 'O YouTube pediu verificação automática agora. Tente outra versão ou peça ao Host para verificar o YouTube.';
  }
  if (UNAVAILABLE_RE.test(trimmed)) {
    return 'Essa faixa não está disponível no momento (removida, privada ou bloqueada).';
  }
  if (RATE_LIMIT_RE.test(trimmed)) {
    return 'Muitas solicitações seguidas. Aguarde alguns segundos e tente de novo.';
  }
  if (NETWORK_RE.test(trimmed)) {
    return 'Falha de conexão com a jukebox. Verifique o Wi-Fi e tente novamente.';
  }
  if (/^Erro\s+\d{3}$/i.test(trimmed)) {
    return fallback;
  }
  if (RAW_TECHNICAL_RE.test(trimmed)) {
    return fallback;
  }

  return stripTechnicalPrefixes(trimmed) || fallback;
}
