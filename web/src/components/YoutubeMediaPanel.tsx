import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ApiError, api } from '../lib/api';
import type { MediaStatus, YoutubeHealth } from '../lib/types';

export interface YoutubeMediaPanelProps {
  onToast: (message: string, error?: boolean) => void;
  reloadKey?: number;
  /** Optional initial state (tests / SSR). */
  initialStatus?: MediaStatus | null;
  /** When provided (on `/remote`), opens the interactive phone login modal instead of TV-only login (#125). */
  onOpenRemoteLogin?: () => void;
  /** Overridable transport for tests. */
  fetchStatus?: () => Promise<MediaStatus>;
  runCheck?: () => Promise<MediaStatus>;
  startTvLogin?: (options?: { remote?: boolean }) => Promise<MediaStatus>;
  finishTvLogin?: () => Promise<MediaStatus>;
  logoutTv?: () => Promise<MediaStatus>;
  uploadCookies?: (content: string) => Promise<MediaStatus>;
  removeCookies?: () => Promise<MediaStatus>;
}

const HEALTH_LABEL: Record<YoutubeHealth, string> = {
  ok: 'Funcionando',
  bot_check: 'Bloqueado pelo YouTube',
  outdated: 'yt-dlp desatualizado',
  missing: 'yt-dlp não instalado',
  unavailable: 'Vídeo de teste indisponível',
  network: 'Sem conexão',
  unknown: 'Falha desconhecida',
};

export const youtubeHealthLabel = (status: MediaStatus | null): string =>
  status?.youtube ? HEALTH_LABEL[status.youtube.status] : 'Não testado';

export const formatYoutubeAccountLabel = (status: MediaStatus | null): string => {
  const login = status?.kioskLogin;
  if (login?.connected) {
    return login.account ? `Conectado ao YouTube ✓ (conta ${login.account})` : 'Conectado ao YouTube ✓ (na TV)';
  }
  if (status?.cookies.present) {
    return 'Configurados via cookies.txt';
  }
  return 'Não conectada';
};

const formatDateTime = (ts: number | null): string | null =>
  ts ? new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null;

const BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-2 disabled:opacity-50';

/**
 * Host card that diagnoses yt-dlp/YouTube across layers (#92, #105):
 * 1) Automatic PO token (bgutil-ytdlp-pot-provider),
 * 2) TV login directly in the Kiosk Chromium profile without a PC,
 * 3) Manual Netscape `cookies.txt` upload under a collapsed "Avançado" section.
 */
export function YoutubeMediaPanel({
  onToast,
  reloadKey = 0,
  initialStatus,
  onOpenRemoteLogin,
  fetchStatus = () => api.mediaStatus(),
  runCheck = () => api.checkMedia(),
  startTvLogin = (opts) => api.startYoutubeTvLogin(opts),
  finishTvLogin = () => api.finishYoutubeTvLogin(),
  logoutTv = () => api.logoutYoutubeTv(),
  uploadCookies = (content) => api.uploadYoutubeCookies(content),
  removeCookies = () => api.removeYoutubeCookies(),
}: YoutubeMediaPanelProps) {
  const [status, setStatus] = useState<MediaStatus | null>(initialStatus ?? null);
  const [loading, setLoading] = useState(initialStatus === undefined);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState<'check' | 'tv-start' | 'tv-finish' | 'tv-logout' | 'upload' | 'remove' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const handleError = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.status === 403) {
        setLocked(true);
        return;
      }
      onToast(err instanceof Error ? err.message : fallback, true);
    },
    [onToast],
  );

  useEffect(() => {
    if (initialStatus !== undefined && reloadKey === 0) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    fetchStatus()
      .then((next) => {
        if (cancelled) return;
        setLocked(false);
        setStatus(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 403) setLocked(true);
        else setLoadError(err instanceof Error ? err.message : 'Falha ao carregar o diagnóstico do YouTube');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  const check = async () => {
    setBusy('check');
    try {
      const next = await runCheck();
      setStatus(next);
      onToast(next.youtube?.status === 'ok' ? 'YouTube funcionando ✓' : youtubeHealthLabel(next), next.youtube?.status !== 'ok');
    } catch (err) {
      handleError(err, 'Falha ao testar o YouTube');
    } finally {
      setBusy(null);
    }
  };

  const onStartTvLogin = async () => {
    if (onOpenRemoteLogin) {
      onOpenRemoteLogin();
      return;
    }
    setBusy('tv-start');
    try {
      const next = await startTvLogin({ remote: true });
      setStatus(next);
      onToast('QR Code exibido na TV — escaneie com o celular do Host para fazer login pelo /remote');
    } catch (err) {
      handleError(err, 'Falha ao abrir login na TV');
    } finally {
      setBusy(null);
    }
  };

  const onFinishTvLogin = async () => {
    setBusy('tv-finish');
    try {
      const next = await finishTvLogin();
      setStatus(next);
      if (next.youtube?.status === 'ok') {
        onToast('Login concluído — YouTube liberado ✓');
      } else if (next.kioskLogin?.connected) {
        onToast(`Conta conectada, mas o YouTube respondeu: ${youtubeHealthLabel(next)}`, true);
      } else {
        onToast('Nenhuma sessão detectada na TV. Conclua o login na tela da TV e tente novamente.', true);
      }
    } catch (err) {
      handleError(err, 'Falha ao concluir o login na TV');
    } finally {
      setBusy(null);
    }
  };

  const onLogoutTv = async () => {
    if (!window.confirm('Sair da conta do YouTube conectada na TV desta jukebox?')) return;
    setBusy('tv-logout');
    try {
      const next = await logoutTv();
      setStatus(next);
      onToast('Conta do YouTube desconectada da TV');
    } catch (err) {
      handleError(err, 'Falha ao sair da conta do YouTube');
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy('upload');
    try {
      const next = await uploadCookies(await file.text());
      setStatus(next);
      onToast(
        next.youtube?.status === 'ok'
          ? 'Cookies salvos — YouTube liberado ✓'
          : `Cookies salvos, mas o YouTube ainda responde: ${youtubeHealthLabel(next)}`,
        next.youtube?.status !== 'ok',
      );
    } catch (err) {
      handleError(err, 'Falha ao enviar os cookies');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm('Remover os cookies do YouTube desta jukebox? Downloads podem voltar a ser bloqueados.')) return;
    setBusy('remove');
    try {
      setStatus(await removeCookies());
      onToast('Cookies do YouTube removidos');
    } catch (err) {
      handleError(err, 'Falha ao remover os cookies');
    } finally {
      setBusy(null);
    }
  };

  const health = status?.youtube?.status ?? null;
  const healthy = health === 'ok';
  const poTokenActive = Boolean(status?.poToken?.active);
  const poTokenVersion = status?.poToken?.version ?? null;
  const tvConnected = Boolean(status?.kioskLogin?.connected);
  const tvLoginOpen = Boolean(status?.kioskLogin?.loginOpen);
  const cookiesDate = formatDateTime(status?.cookies.updatedAt ?? null);
  const checkedAt = formatDateTime(status?.youtube?.checkedAt ?? null);

  return (
    <section className="glass flex flex-col gap-3 p-4" aria-labelledby="youtube-media-title" data-youtube-media-panel="true">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="youtube-media-title" className="font-semibold">
          YouTube (downloads)
        </h3>
        {!locked && !loading && (
          <span
            role="status"
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              healthy ? 'bg-emerald-500/15 text-emerald-200' : health ? 'bg-amber-500/15 text-amber-100' : 'bg-white/10 text-zinc-300'
            }`}
          >
            {healthy ? '● ' : health ? '▲ ' : '○ '}
            {youtubeHealthLabel(status)}
          </span>
        )}
      </div>

      {locked ? (
        <p className="text-xs text-zinc-400">Desbloqueie o PIN do Host para ver o diagnóstico do YouTube.</p>
      ) : loading ? (
        <p className="text-xs text-zinc-400" aria-live="polite">
          Carregando diagnóstico…
        </p>
      ) : loadError ? (
        <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-200">{loadError}</p>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-lg bg-black/25 px-3 py-2">
              <dt className="text-[11px] text-zinc-400">Token automático</dt>
              <dd className="mt-0.5 font-semibold text-zinc-100">
                <span className={poTokenActive ? 'text-emerald-300' : 'text-zinc-300'}>
                  Token automático: {poTokenActive ? 'ativo' : 'inativo'}
                </span>
                {poTokenVersion ? <span className="ml-1 font-mono text-[11px] text-zinc-400">(v{poTokenVersion})</span> : null}
              </dd>
            </div>
            <div className="rounded-lg bg-black/25 px-3 py-2">
              <dt className="text-[11px] text-zinc-400">Conta conectada</dt>
              <dd className="mt-0.5 font-semibold text-zinc-100">{formatYoutubeAccountLabel(status)}</dd>
            </div>
            <div className="rounded-lg bg-black/25 px-3 py-2">
              <dt className="text-[11px] text-zinc-400">Último teste</dt>
              <dd className="mt-0.5 font-semibold text-zinc-100">{checkedAt ?? 'Ainda não testado'}</dd>
            </div>
            <div className="rounded-lg bg-black/25 px-3 py-2">
              <dt className="text-[11px] text-zinc-400">Versão do yt-dlp</dt>
              <dd className="mt-0.5 font-mono font-semibold text-zinc-100">{status?.ytdlpVersion ?? 'indisponível'}</dd>
            </div>
          </dl>

          {status?.youtube && !healthy && status.youtube.message && (
            <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
              {status.youtube.message}
            </p>
          )}
          {checkedAt && <p className="text-[11px] text-zinc-400">Último teste: {checkedAt}</p>}

          <p className="text-xs text-zinc-400">
            Se o YouTube pedir confirmação de robô na festa, toque em{' '}
            <strong className="font-semibold text-zinc-200">
              {onOpenRemoteLogin ? 'Entrar no YouTube pelo celular' : 'Entrar no YouTube pela TV'}
            </strong>
            . Recomendamos usar uma <strong className="font-semibold text-zinc-200">conta secundária</strong> do Google/YouTube.
          </p>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void check()}
              disabled={busy !== null}
              className={`${BUTTON} bg-white/10 text-zinc-100 hover:bg-white/20`}
            >
              {busy === 'check' ? 'Testando…' : 'Testar YouTube agora'}
            </button>
            <button
              type="button"
              onClick={() => void onStartTvLogin()}
              disabled={busy !== null}
              className={`${BUTTON} bg-accent text-white hover:brightness-110`}
            >
              {busy === 'tv-start'
                ? 'Abrindo…'
                : onOpenRemoteLogin
                  ? 'Entrar no YouTube pelo celular'
                  : 'Entrar no YouTube pela TV'}
            </button>
            {tvLoginOpen && (
              <button
                type="button"
                onClick={() => void onFinishTvLogin()}
                disabled={busy !== null}
                className={`${BUTTON} bg-emerald-600 text-white hover:brightness-110`}
              >
                {busy === 'tv-finish' ? 'Validando…' : 'Concluir login na TV'}
              </button>
            )}
            {tvConnected && (
              <button
                type="button"
                onClick={() => void onLogoutTv()}
                disabled={busy !== null}
                className={`${BUTTON} border border-white/15 text-zinc-200 hover:bg-white/10`}
              >
                {busy === 'tv-logout' ? 'Saindo…' : 'Sair'}
              </button>
            )}
          </div>

          <details className="rounded-xl border border-white/10 bg-black/20 px-3 py-1 text-xs text-zinc-300">
            <summary className="min-h-11 cursor-pointer py-3 leading-5 font-semibold text-zinc-200">
              Avançado (enviar cookies.txt manual)
            </summary>
            <div className="flex flex-col gap-2.5 pb-3 pt-1">
              <p className="text-zinc-400">
                Cookies manuais:{' '}
                <strong className="text-zinc-200">
                  {status?.cookies.present ? `Configurados${cookiesDate ? ` · ${cookiesDate}` : ''}` : 'Não configurados'}
                </strong>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  disabled={busy !== null}
                  className={`${BUTTON} bg-white/10 text-zinc-100 hover:bg-white/20`}
                >
                  {busy === 'upload' ? 'Enviando…' : status?.cookies.present ? 'Trocar cookies.txt' : 'Enviar cookies.txt'}
                </button>
                {status?.cookies.present && (
                  <button
                    type="button"
                    onClick={() => void remove()}
                    disabled={busy !== null}
                    className={`${BUTTON} border border-white/15 text-zinc-200 hover:bg-white/10`}
                  >
                    {busy === 'remove' ? 'Removendo…' : 'Remover cookies'}
                  </button>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  accept=".txt,text/plain"
                  className="sr-only"
                  aria-label="Arquivo cookies.txt do YouTube"
                  onChange={(event) => void onFile(event)}
                />
              </div>
              <ol className="ml-4 list-decimal space-y-1 text-zinc-400">
                <li>Num navegador de computador, entre no YouTube com uma conta secundária.</li>
                <li>Instale a extensão “Get cookies.txt LOCALLY” e exporte os cookies de youtube.com.</li>
                <li>Envie o arquivo aqui. Ele fica só nesta jukebox, legível apenas pelo serviço.</li>
              </ol>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
