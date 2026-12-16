import { useState } from 'react';
import {
  type PwaInstallOutcome,
  type PwaInstallSnapshot,
  usePwaInstall,
} from '../lib/pwa';
import { CheckIcon } from './Icons';

export interface PwaInstallPanelProps {
  onToast: (message: string, error?: boolean) => void;
  /** Only render for authenticated Hosts; Guests never see the install option. */
  allowed?: boolean;
  /** Optional compact variant for tight mobile headers/cards. */
  compact?: boolean;
  /** Demotes the install CTA to a secondary button so recurring controls keep visual priority. */
  secondary?: boolean;
  /** Overrides for deterministic SSR / unit tests. */
  initialSnapshot?: PwaInstallSnapshot;
  onPromptInstall?: () => Promise<PwaInstallOutcome>;
  onApplyUpdate?: () => boolean;
}

/**
 * Host-only PWA installation card rendered inside Settings (`⚙︎ Configurações` on `/remote` and
 * `⚙︎ Host` on Kiosk). Launches the native browser install dialog in 1 tap when available, or
 * unfolds clear platform-specific steps (iOS Safari / mobile menu).
 */
export function PwaInstallPanel({
  onToast,
  allowed = true,
  compact = false,
  secondary = false,
  initialSnapshot,
  onPromptInstall,
  onApplyUpdate,
}: PwaInstallPanelProps) {
  const { allowed: hookAllowed, snapshot, promptInstall, applyUpdate } = usePwaInstall({
    hasHostAccess: allowed,
    initialSnapshot,
  });
  const [busy, setBusy] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  if (!allowed || !hookAllowed) return null;

  const triggerInstall = onPromptInstall ?? promptInstall;
  const triggerUpdate = onApplyUpdate ?? applyUpdate;

  const handleInstallClick = async () => {
    if (busy || snapshot.installed) return;
    setBusy(true);
    try {
      const outcome = await triggerInstall();
      if (outcome === 'accepted') {
        setShowGuide(false);
        onToast('Instalando jkbox-studio! O ícone foi adicionado à sua tela inicial.');
      } else if (outcome === 'already-installed') {
        setShowGuide(false);
        onToast('O aplicativo já está instalado neste dispositivo.');
      } else if (outcome === 'manual') {
        setShowGuide((prev) => !prev);
      }
    } finally {
      setBusy(false);
    }
  };

  const badge = snapshot.installed
    ? { text: 'Instalado', cls: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30' }
    : snapshot.canPromptNatively
      ? { text: '1 toque', cls: 'bg-accent/25 text-purple-100 border border-accent/40' }
      : snapshot.isIos
        ? { text: 'iPhone / iPad', cls: 'bg-accent-2/20 text-cyan-200 border border-accent-2/35' }
        : { text: 'Web App', cls: 'bg-white/10 text-zinc-300 border border-white/10' };

  return (
    <section
      className={`glass flex flex-col gap-2.5 ${compact ? 'p-3' : 'p-4'}`}
      data-pwa-install-panel="true"
      aria-label="Instalação do aplicativo"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold sm:text-base">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0 text-purple-400"
              >
                <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
                <path d="M12 18h.01" />
                <path d="M12 7v6" />
                <path d="m9.5 10.5 2.5 2.5 2.5-2.5" />
              </svg>
              <span>Aplicativo no Celular</span>
            </h3>
            <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
              {badge.text}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-zinc-400">
            {snapshot.installed
              ? 'Executando como aplicativo instalado em tela cheia.'
              : 'Instale o painel Host na tela inicial em tela cheia (exclusivo para Host).'}
          </p>
        </div>

        {!snapshot.installed ? (
          <button
            type="button"
            disabled={busy}
            data-pwa-install-btn="true"
            onClick={() => void handleInstallClick()}
            className={`inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl px-4 py-2 text-xs font-semibold transition active:scale-95 disabled:opacity-50 sm:text-sm ${
              secondary
                ? 'border border-white/15 bg-white/10 text-zinc-100 hover:bg-white/20'
                : 'bg-accent font-bold text-white shadow-md shadow-accent/25 hover:brightness-110'
            }`}
          >
            {busy ? 'Instalando…' : 'Instalar'}
          </button>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200">
            <CheckIcon className="h-3.5 w-3.5" />
            <span>Instalado</span>
          </span>
        )}
      </div>

      {snapshot.swUpdateAvailable && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-accent-2/35 bg-accent-2/10 px-3 py-2 text-xs text-cyan-100">
          <span>Nova versão do aplicativo pronta para aplicar.</span>
          <button
            type="button"
            onClick={() => {
              if (!triggerUpdate()) window.location.reload();
            }}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-accent-2 px-3 py-2 text-xs font-bold text-zinc-950 transition hover:brightness-110"
          >
            Atualizar app
          </button>
        </div>
      )}

      {!snapshot.installed && showGuide && (
        <div
          role="region"
          aria-label="Como instalar o aplicativo"
          className="flex flex-col gap-2 rounded-xl border border-white/10 bg-black/35 p-3 text-xs text-zinc-200"
        >
          {snapshot.isIos ? (
            <>
              <p className="font-semibold text-white">Como instalar no iPhone / iPad (Safari):</p>
              <ol className="list-decimal space-y-1 pl-4 text-zinc-300">
                <li>
                  Toque no botão <strong>Compartilhar</strong>{' '}
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="inline-block h-3.5 w-3.5 align-text-bottom text-accent-2"
                  >
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>{' '}
                  na barra do Safari.
                </li>
                <li>
                  Role as opções e toque em <strong>Adicionar à Tela de Início</strong> (+).
                </li>
                <li>
                  Confirme tocando em <strong>Adicionar</strong> no canto superior direito.
                </li>
              </ol>
            </>
          ) : (
            <>
              <p className="font-semibold text-white">Como concluir a instalação no navegador:</p>
              <ol className="list-decimal space-y-1 pl-4 text-zinc-300">
                <li>
                  Toque no menu do navegador (<strong>⋮</strong> no canto superior direito).
                </li>
                <li>
                  Selecione <strong>Instalar aplicativo</strong> ou <strong>Adicionar à tela inicial</strong>.
                </li>
                <li>
                  Confirme tocando em <strong>Instalar</strong>.
                </li>
              </ol>
              {!snapshot.isSecureContext && (
                <p className="rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-200">
                  Dica: para instalação automática com 1 toque (WebAPK), acesse a Jukebox via endereço HTTPS; na rede local HTTP, use &ldquo;Adicionar à tela inicial&rdquo; no menu <strong>⋮</strong>.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
