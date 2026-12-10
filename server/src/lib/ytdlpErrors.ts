/** Categories of yt-dlp failures that change what the user (or the Host) can do about them. */
export type YtdlpErrorKind = 'bot_check' | 'outdated' | 'missing' | 'unavailable' | 'network' | 'unknown';

const PATTERNS: ReadonlyArray<readonly [YtdlpErrorKind, RegExp]> = [
  ['missing', /falha ao executar yt-dlp.*ENOENT|spawn \S*yt-dlp\S* ENOENT/i],
  ['bot_check', /confirm you.?re not a bot|sign in to confirm|--cookies-from-browser|use --cookies/i],
  [
    'outdated',
    /nsig extraction failed|signature extraction failed|unable to extract (?:player|initial data)|confirm you are on the latest version|requested format is not available/i,
  ],
  [
    'unavailable',
    /video unavailable|private video|this video is not available|has been removed|members-only|sign in to confirm your age|not available in your country|copyright/i,
  ],
  [
    'network',
    /unable to download (?:webpage|api page)|temporary failure in name resolution|getaddrinfo|timed out|connection (?:reset|refused)|network is unreachable|http error 5\d\d/i,
  ],
];

const MESSAGES: Record<YtdlpErrorKind, string> = {
  bot_check:
    'O YouTube bloqueou o download de músicas novas agora. O acervo continua tocando normalmente; o Host pode liberar novos downloads em Config → Acervo.',
  outdated: 'O YouTube mudou e o yt-dlp desta jukebox está desatualizado. Atualize o sistema em Config → Acervo.',
  missing: 'O yt-dlp não está instalado nesta jukebox. Reinicie o serviço com internet para instalá-lo automaticamente.',
  unavailable: 'Este vídeo não está disponível (privado, removido ou bloqueado na região).',
  network: 'Sem conexão com o YouTube agora. Verifique a internet da jukebox e tente de novo.',
  unknown: 'Não foi possível acessar o YouTube agora. Tente de novo em instantes.',
};

const RAW_STDERR_OR_URL_RE =
  /https?:\/\/\S+|^\s*ERROR:|\[youtube\]|yt-dlp|spawn\s+\S*yt-dlp|ENOENT|exit code|saiu com código/i;

/**
 * Ensures any persisted or runtime yt-dlp error string is 100% human PT-BR,
 * stripping raw stderr lines and FAQ URLs.
 */
export const sanitizeYtdlpError = (raw: string | null | undefined): string | null => {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (PATTERNS.some(([, re]) => re.test(trimmed)) || RAW_STDERR_OR_URL_RE.test(trimmed)) {
    return ytdlpErrorMessage(classifyYtdlpError(trimmed));
  }
  return trimmed.replace(/\bAcervo & Rede\b/g, 'Acervo').replace(/https?:\/\/\S+/g, '').trim() || ytdlpErrorMessage('unknown');
};

/** Classifies raw yt-dlp stderr into an actionable category. */
export const classifyYtdlpError = (raw: string): YtdlpErrorKind =>
  PATTERNS.find(([, re]) => re.test(raw))?.[0] ?? 'unknown';

/** Human, PT-BR message for a yt-dlp failure category (never the raw stderr). */
export const ytdlpErrorMessage = (kind: YtdlpErrorKind): string => MESSAGES[kind];

/** yt-dlp failure with a friendly `message`, its `kind`, and the raw stderr line kept in `detail` for logs. */
export class YtdlpError extends Error {
  readonly kind: YtdlpErrorKind;
  readonly detail: string;

  constructor(detail: string, kind: YtdlpErrorKind = classifyYtdlpError(detail)) {
    super(ytdlpErrorMessage(kind));
    this.name = 'YtdlpError';
    this.kind = kind;
    this.detail = detail;
  }
}
