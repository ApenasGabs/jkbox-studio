import { type FormEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { getHostPin } from '../lib/api';
import type { MediaStatus } from '../lib/types';
import { useModalDialog } from '../lib/useModalDialog';
import { BackspaceIcon, CloseIcon } from './Icons';

export interface YoutubeRemoteLoginModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted: (status: MediaStatus) => void;
  onToast: (message: string, error?: boolean) => void;
}

interface RemoteLoginStatusPayload {
  active: boolean;
  phase: 'idle' | 'starting' | 'ready' | 'completing' | 'done' | 'error';
  url: string | null;
  message: string | null;
  viewport: { width: number; height: number };
}

interface RemoteLoginFramePayload {
  data: string;
  width: number;
  height: number;
  url: string | null;
}

/** Appends `?youtubeLogin=1` to a `/remote` URL so scanning the TV QR opens interactive login directly (#125). */
export function buildYoutubeLoginQrUrl(remoteUrl: string): string {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return '/remote?youtubeLogin=1';
  try {
    const parsed = new URL(trimmed);
    parsed.searchParams.set('youtubeLogin', '1');
    return parsed.toString();
  } catch {
    const sep = trimmed.includes('?') ? '&' : '?';
    return `${trimmed}${sep}youtubeLogin=1`;
  }
}

/** Reads and removes `?youtubeLogin=1` from the current URL so refreshes do not re-trigger the modal (#125). */
export function takeYoutubeLoginParamFromUrl(href?: string): boolean {
  const target = href ?? (typeof window !== 'undefined' ? window.location.href : '');
  if (!target) return false;
  try {
    const parsed = new URL(target);
    const val = parsed.searchParams.get('youtubeLogin');
    if (val !== '1' && val !== 'true') return false;
    if (!href && typeof window !== 'undefined' && window.history?.replaceState) {
      parsed.searchParams.delete('youtubeLogin');
      const next = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      window.history.replaceState(window.history.state, '', next);
    }
    return true;
  } catch {
    return false;
  }
}

const KEY_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-semibold text-zinc-100 transition hover:bg-white/15 disabled:opacity-50';

/**
 * Interactive Google/YouTube login mirror inside `/remote` (#125): streams the TV's real Chromium
 * login window over `/ws/youtube-login` so the Host can tap, type email/password and approve 2FA
 * right from their phone without a keyboard/mouse on the TV.
 */
export function YoutubeRemoteLoginModal({ open, onClose, onCompleted, onToast }: YoutubeRemoteLoginModalProps) {
  const [status, setStatus] = useState<RemoteLoginStatusPayload>({
    active: false,
    phase: 'starting',
    url: null,
    message: 'Conectando ao navegador da TV…',
    viewport: { width: 460, height: 740 },
  });
  const [frame, setFrame] = useState<RemoteLoginFramePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [textInput, setTextInput] = useState('');
  const [maskInput, setMaskInput] = useState(false);
  const [tapDot, setTapDot] = useState<{ leftPct: number; topPct: number; id: number } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const completedRef = useRef(false);

  const send = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const handleClose = useCallback(() => {
    if (!completedRef.current) {
      send({ type: 'cancel' });
    }
    onClose();
  }, [onClose, send]);

  const dialogRef = useModalDialog({ open, onClose: handleClose });

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    completedRef.current = false;
    setError(null);
    setFrame(null);
    setTextInput('');
    setStatus({
      active: true,
      phase: 'starting',
      url: null,
      message: 'Abrindo tela de login do Google na TV…',
      viewport: { width: 460, height: 740 },
    });

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws/youtube-login`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', pin: getHostPin() }));
    };

    ws.onmessage = (event) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === 'auth_ok') {
        ws.send(JSON.stringify({ type: 'start' }));
      } else if (msg.type === 'status' && msg.status && typeof msg.status === 'object') {
        setStatus(msg.status as RemoteLoginStatusPayload);
      } else if (msg.type === 'frame' && msg.frame && typeof msg.frame === 'object') {
        setFrame(msg.frame as RemoteLoginFramePayload);
        setError(null);
      } else if (msg.type === 'completed' && msg.mediaStatus && typeof msg.mediaStatus === 'object') {
        completedRef.current = true;
        const mediaStatus = msg.mediaStatus as MediaStatus;
        onCompleted(mediaStatus);
        onClose();
      } else if (msg.type === 'error' && typeof msg.message === 'string') {
        setError(msg.message);
      }
    };

    ws.onclose = (ev) => {
      if (ev.code === 4403) {
        setError('PIN do Host inválido ou bloqueado. Desbloqueie o modo Host no /remote e tente novamente.');
      }
    };

    ws.onerror = () => {
      setError('Falha na conexão em tempo real com a jukebox.');
    };

    return () => {
      wsRef.current = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    };
  }, [open, onClose, onCompleted]);

  if (!open) return null;

  const handleScreenClick = (e: MouseEvent<HTMLImageElement>) => {
    const img = imgRef.current;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const vpWidth = frame?.width ?? status.viewport.width;
    const vpHeight = frame?.height ?? status.viewport.height;
    send({ type: 'click', x: Math.round(relX * vpWidth), y: Math.round(relY * vpHeight) });
    setTapDot({ leftPct: relX * 100, topPct: relY * 100, id: Date.now() });
    inputRef.current?.focus();
  };

  const submitText = (e: FormEvent) => {
    e.preventDefault();
    if (!textInput) {
      send({ type: 'key', key: 'Enter' });
      return;
    }
    send({ type: 'type', text: textInput });
    setTextInput('');
  };

  const submitTextAndEnter = () => {
    if (textInput) {
      send({ type: 'type', text: textInput });
      setTextInput('');
    }
    send({ type: 'key', key: 'Enter' });
  };

  const busy = status.phase === 'starting' || status.phase === 'completing';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/85 sm:items-center sm:p-4"
      onClick={handleClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="youtube-remote-login-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[95dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-white/15 bg-panel shadow-lg outline-none sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <h2 id="youtube-remote-login-title" className="truncate text-sm font-bold text-white">
              Entrar no YouTube pelo celular
            </h2>
            <p className="truncate text-[11px] text-zinc-400">
              {status.message ?? 'Sessão direta no navegador da TV (use uma conta secundária)'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Fechar login do YouTube"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3">
          {error && (
            <div role="alert" className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
              {error}
            </div>
          )}

          <div className="relative mx-auto w-full max-w-[360px] overflow-hidden rounded-2xl border border-white/15 bg-black/60">
            {frame ? (
              <div className="relative select-none">
                <img
                  ref={imgRef}
                  src={`data:image/jpeg;base64,${frame.data}`}
                  alt="Tela ao vivo de login do Google na TV"
                  onClick={handleScreenClick}
                  draggable={false}
                  className="block w-full cursor-pointer object-contain"
                />
                {tapDot && (
                  <span
                    key={tapDot.id}
                    aria-hidden="true"
                    style={{ left: `${tapDot.leftPct}%`, top: `${tapDot.topPct}%` }}
                    className="pointer-events-none absolute -ml-3 -mt-3 h-6 w-6 animate-ping rounded-full bg-accent/70"
                  />
                )}
              </div>
            ) : (
              <div className="flex aspect-[460/620] flex-col items-center justify-center gap-2 p-6 text-center text-xs text-zinc-300">
                <span className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                <p>{error ? 'Não foi possível espelhar a tela da TV.' : 'Aguardando a tela de login do Google na TV…'}</p>
              </div>
            )}
          </div>

          <form onSubmit={submitText} className="flex flex-col gap-2">
            <div className="flex gap-1.5">
              <input
                ref={inputRef}
                type={maskInput ? 'password' : 'text'}
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={maskInput ? 'Digite a senha e toque em Enviar' : 'Digite e-mail, código ou texto para a TV'}
                aria-label="Texto para enviar ao campo focado no login do Google"
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/15 bg-black/40 px-3 text-sm text-white placeholder:text-zinc-500"
              />
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-accent px-3.5 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
              >
                Enviar
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMaskInput((v) => !v)}
                aria-pressed={maskInput}
                className={`${KEY_BUTTON} ${maskInput ? 'border-accent/50 bg-accent/20 text-purple-100' : ''}`}
              >
                {maskInput ? 'Senha oculta' : 'Modo senha'}
              </button>
              <button type="button" disabled={busy} onClick={submitTextAndEnter} className={KEY_BUTTON}>
                Enter ↵
              </button>
              <button type="button" disabled={busy} onClick={() => send({ type: 'key', key: 'Tab' })} className={KEY_BUTTON}>
                Tab
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label="Apagar caractere"
                title="Apagar (Backspace)"
                onClick={() => send({ type: 'key', key: 'Backspace' })}
                className={KEY_BUTTON}
              >
                <BackspaceIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => send({ type: 'scroll', x: 230, y: 370, deltaY: 320 })}
                className={KEY_BUTTON}
              >
                ↓ Rolar
              </button>
              <button type="button" disabled={busy} onClick={() => send({ type: 'back' })} className={KEY_BUTTON}>
                ← Voltar
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label="Recarregar página de login"
                title="Recarregar"
                onClick={() => send({ type: 'reload' })}
                className={KEY_BUTTON}
              >
                ↻
              </button>
            </div>
          </form>

          <p className="text-[11px] leading-relaxed text-zinc-400">
            Toque no campo desejado na tela acima, digite pelo teclado do celular e toque em <strong>Enviar</strong>. Ao terminar o login no Google (inclusive 2FA), esta janela fecha sozinha e libera os downloads.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/10 px-4 py-3">
          <button
            type="button"
            onClick={handleClose}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 px-3.5 text-xs font-semibold text-zinc-200 hover:bg-white/10"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={status.phase === 'completing'}
            onClick={() => {
              onToast('Validando sessão do YouTube…');
              send({ type: 'finish' });
            }}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-3.5 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
          >
            {status.phase === 'completing' ? 'Validando…' : 'Já concluí, validar agora'}
          </button>
        </div>
      </div>
    </div>
  );
}
