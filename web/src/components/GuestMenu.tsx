import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CloseIcon, DownloadIcon, LockIcon, MenuIcon, UserIcon } from './Icons';

export const GUEST_DEFAULT_NAME = 'Convidado';
export const GUEST_NAME_MAX_LENGTH = 40;
export const GUEST_MENU_PANEL_ID = 'guest-menu-panel';
export const GUEST_MENU_INPUT_ID = 'guest-menu-name-input';

/** Trims and caps a guest display name to the allowed max length. */
export function normalizeGuestName(raw: string): string {
  return raw.trim().slice(0, GUEST_NAME_MAX_LENGTH);
}

/** Formats a guest name for display, falling back to "Convidado" when blank. */
export function formatGuestDisplayName(name: string): string {
  const trimmed = name.trim();
  return trimmed || GUEST_DEFAULT_NAME;
}

/** Normalizes and persists a guest name to storage, marking the first-order prompt as satisfied when non-empty. */
export function persistGuestName(
  rawName: string,
  deps: {
    setStorageName: (value: string) => void;
    markPrompted?: () => void;
  },
): string {
  const normalized = normalizeGuestName(rawName);
  deps.setStorageName(normalized);
  if (normalized && deps.markPrompted) {
    deps.markPrompted();
  }
  return normalized;
}

/** Handles Escape key dismissal for the guest menu. Returns true when handled. */
export function handleGuestMenuKeyDown(
  event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'>,
  onClose: () => void,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  event.preventDefault();
  event.stopPropagation();
  onClose();
  return true;
}

/** Returns true if a pointer/mouse target lies outside the guest menu container. */
export function isOutsideGuestMenu(
  container: { contains: (node: Node | null) => boolean } | null,
  target: EventTarget | null,
): boolean {
  if (!container) return false;
  return !container.contains(target as Node | null);
}

export interface GuestMenuProps {
  name: string;
  onSaveName: (nextName: string) => void;
  connected: boolean;
  canEnterHostMode?: boolean;
  onEnterHostMode?: (trigger: HTMLButtonElement | null) => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  initialOpen?: boolean;
}

export function GuestMenu({
  name,
  onSaveName,
  connected,
  canEnterHostMode = false,
  onEnterHostMode,
  canInstallPwa = false,
  onInstallPwa,
  initialOpen = false,
}: GuestMenuProps) {
  const [open, setOpen] = useState(initialOpen);
  const [draft, setDraft] = useState(name);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(name);
  }, [name]);

  const closeMenu = useCallback((returnFocus = true) => {
    setOpen(false);
    if (returnFocus) {
      queueMicrotask(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  const openMenu = useCallback(() => {
    setDraft(name);
    setOpen(true);
  }, [name]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    inputRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      handleGuestMenuKeyDown(event, () => closeMenu(true));
    };

    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (isOutsideGuestMenu(containerRef.current, event.target)) {
        closeMenu(false);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, closeMenu]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeGuestName(draft);
    setDraft(normalized);
    onSaveName(normalized);
    closeMenu(true);
  };

  const handleClear = () => {
    setDraft('');
    if (name.trim()) {
      onSaveName('');
    }
    inputRef.current?.focus();
  };

  const displayName = formatGuestDisplayName(name);
  const hasClearableName = Boolean(name.trim() || draft.trim());

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="guest-menu-trigger"
        aria-label="Menu do convidado"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? GUEST_MENU_PANEL_ID : undefined}
        title="Menu do convidado: editar seu nome e opções"
        onClick={() => (open ? closeMenu(true) : openMenu())}
        className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
          open
            ? 'border-accent/60 bg-accent/20 text-white'
            : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
        }`}
      >
        <MenuIcon className="h-4 w-4" />
      </button>

      {open && (
        <div
          id={GUEST_MENU_PANEL_ID}
          role="dialog"
          aria-label="Menu do convidado"
          data-testid="guest-menu-panel"
          className="absolute right-0 top-full z-40 mt-2 flex w-[min(calc(100vw-2rem),20rem)] flex-col gap-3 rounded-2xl border border-white/15 bg-panel p-4 text-left shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-bold text-white">
                <UserIcon className="h-4 w-4 text-purple-300" />
                <span>Menu do convidado</span>
              </div>
              <p className="mt-0.5 truncate text-xs text-zinc-400">
                Nome atual:{' '}
                <strong data-testid="guest-menu-current-name" className="font-semibold text-zinc-100">
                  {displayName}
                </strong>
              </p>
            </div>
            <button
              type="button"
              data-testid="guest-menu-close"
              aria-label="Fechar menu do convidado"
              onClick={() => closeMenu(true)}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="flex flex-col gap-2">
            <label htmlFor={GUEST_MENU_INPUT_ID} className="text-xs font-semibold text-zinc-200">
              Seu nome
            </label>
            <input
              ref={inputRef}
              id={GUEST_MENU_INPUT_ID}
              data-testid="guest-menu-name-input"
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={GUEST_NAME_MAX_LENGTH}
              placeholder={GUEST_DEFAULT_NAME}
              autoComplete="nickname"
              className="min-h-11 w-full rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-400 outline-none focus:border-accent focus:ring-2 focus:ring-accent"
            />
            <p className="text-[11px] text-zinc-400">
              Seu nome aparece na fila para identificar seus pedidos.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                data-testid="guest-menu-save-btn"
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Salvar
              </button>
              <button
                type="button"
                data-testid="guest-menu-clear-btn"
                onClick={handleClear}
                disabled={!hasClearableName}
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Limpar
              </button>
            </div>
          </form>

          <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
            <div
              data-testid="guest-menu-connection"
              className="flex items-center justify-between gap-2 rounded-xl bg-white/5 px-3 py-2 text-xs"
            >
              <span className="text-zinc-400">Conexão</span>
              <span className={`inline-flex items-center gap-1.5 font-semibold ${connected ? 'text-emerald-400' : 'text-red-400'}`}>
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-400'}`} />
                {connected ? 'ao vivo' : 'reconectando'}
              </span>
            </div>

            {canEnterHostMode && onEnterHostMode && (
              <button
                type="button"
                data-testid="guest-menu-host-btn"
                onClick={() => {
                  closeMenu(false);
                  onEnterHostMode(triggerRef.current);
                }}
                className="inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <LockIcon className="h-4 w-4 text-zinc-300" />
                <span>Entrar no modo Host</span>
              </button>
            )}

            {canInstallPwa && onInstallPwa && (
              <button
                type="button"
                data-testid="guest-menu-install-btn"
                onClick={() => {
                  closeMenu(false);
                  onInstallPwa();
                }}
                className="inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <DownloadIcon className="h-4 w-4 text-zinc-300" />
                <span>Instalar app</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
