import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteHostTab } from '../lib/remoteRole';
import {
  CloseIcon,
  DownloadIcon,
  EditIcon,
  LockIcon,
  MenuIcon,
  SettingsIcon,
  SlidersIcon,
  SpeakerIcon,
  SparkleIcon,
  UnlockIcon,
  UserIcon,
} from './Icons';

export const GUEST_DEFAULT_NAME = 'Convidado';
export const GUEST_NAME_MAX_LENGTH = 40;
export const REMOTE_MENU_PANEL_ID = 'remote-menu-panel';
export const REMOTE_MENU_INPUT_ID = 'remote-menu-name-input';
export const GUEST_MENU_PANEL_ID = REMOTE_MENU_PANEL_ID;
export const GUEST_MENU_INPUT_ID = REMOTE_MENU_INPUT_ID;

/** Trims and caps a display name to the allowed max length. */
export function normalizeGuestName(raw: string): string {
  return raw.trim().slice(0, GUEST_NAME_MAX_LENGTH);
}

/** Formats a display name, falling back to "Convidado" when blank. */
export function formatGuestDisplayName(name: string): string {
  const trimmed = name.trim();
  return trimmed || GUEST_DEFAULT_NAME;
}

/** Normalizes and persists a name to storage, marking the first-order prompt as satisfied when non-empty. */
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

/** Handles Escape key dismissal for the remote hamburger menu. Returns true when handled. */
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

/** Returns true if a pointer/mouse target lies outside the menu container. */
export function isOutsideGuestMenu(
  container: { contains: (node: Node | null) => boolean } | null,
  target: EventTarget | null,
): boolean {
  if (!container) return false;
  return !container.contains(target as Node | null);
}

export interface RemoteSettingsMenuProps {
  name: string;
  onSaveName: (nextName: string) => void;
  connected: boolean;
  /** True when the user has Host permissions (canEditMetadata). */
  isHost?: boolean;
  /** True when the Host PIN is currently unlocked. */
  hostVerified?: boolean;
  /** True when the user can enter Host mode via PIN. */
  canEnterHostMode?: boolean;
  onEnterHostMode?: (trigger: HTMLButtonElement | null) => void;
  /** True when an authenticated Host can lock back to Guest mode. */
  canLockHostMode?: boolean;
  onLockHostMode?: () => void;
  /** Opens the Host settings modal directly on the chosen tab. */
  onOpenHostTab?: (tab: RemoteHostTab, trigger: HTMLButtonElement | null) => void;
  /** Active download count (Host only). */
  downloadsActive?: number;
  /** Active Spotify Connect device label (Host only). */
  spotifyBadge?: string | null;
  /** Whether the TV screen is currently in standby (Host only hint). */
  standby?: boolean;
  /** Whether local radio mode is enabled (Host only hint). */
  localRadioMode?: boolean;
  /** Host-only PWA install option (follows canOfferPwaInstall policy). */
  canInstallPwa?: boolean;
  onInstallPwa?: (trigger: HTMLButtonElement | null) => void;
  initialOpen?: boolean;
  initialEditingName?: boolean;
}

export type GuestMenuProps = RemoteSettingsMenuProps;

export function RemoteSettingsMenu({
  name,
  onSaveName,
  connected,
  isHost = false,
  hostVerified = false,
  canEnterHostMode = false,
  onEnterHostMode,
  canLockHostMode = false,
  onLockHostMode,
  onOpenHostTab,
  downloadsActive = 0,
  spotifyBadge = null,
  standby = false,
  localRadioMode = false,
  canInstallPwa = false,
  onInstallPwa,
  initialOpen = false,
  initialEditingName = false,
}: RemoteSettingsMenuProps) {
  const [open, setOpen] = useState(initialOpen);
  const [editingName, setEditingName] = useState(initialEditingName);
  const [draft, setDraft] = useState(name);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const editTriggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const shouldFocusInputRef = useRef(false);

  useEffect(() => {
    setDraft(name);
  }, [name]);

  const closeMenu = useCallback(
    (returnFocus = true) => {
      shouldFocusInputRef.current = false;
      setEditingName(false);
      setDraft(name);
      setOpen(false);
      if (returnFocus) {
        queueMicrotask(() => {
          triggerRef.current?.focus();
        });
      }
    },
    [name],
  );

  const openMenu = useCallback(() => {
    shouldFocusInputRef.current = false;
    setDraft(name);
    setEditingName(false);
    setOpen(true);
  }, [name]);

  const startEditingName = useCallback(() => {
    setDraft(name);
    shouldFocusInputRef.current = true;
    setEditingName(true);
  }, [name]);

  const cancelEditingName = useCallback(() => {
    shouldFocusInputRef.current = false;
    setDraft(name);
    setEditingName(false);
    queueMicrotask(() => {
      editTriggerRef.current?.focus();
    });
  }, [name]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    if (!editingName) {
      panelRef.current?.focus({ preventScroll: true });
    }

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

  useEffect(() => {
    if (!open || !editingName || !shouldFocusInputRef.current) return;
    shouldFocusInputRef.current = false;
    inputRef.current?.focus();
  }, [open, editingName]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeGuestName(draft);
    setDraft(normalized);
    onSaveName(normalized);
    setEditingName(false);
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
  const showDownloadsBadge = isHost && downloadsActive > 0;
  const showSpotifyDot = isHost && Boolean(spotifyBadge) && !showDownloadsBadge;
  const triggerAriaLabel = showDownloadsBadge
    ? `Menu e configurações (${downloadsActive} ${downloadsActive === 1 ? 'download ativo' : 'downloads ativos'})`
    : 'Menu e configurações';

  const playerHint = standby
    ? 'Tela em standby'
    : localRadioMode
      ? 'Rádio local ativo'
      : 'Standby, Rádio local';

  const triggerToneClass = open
    ? 'border-[color:var(--jk-amber)]/60 bg-[color:var(--jk-amber)]/15 text-white'
    : isHost && spotifyBadge
      ? 'border-[color:var(--jk-emerald)]/45 bg-[color:var(--jk-emerald)]/15 text-emerald-100 hover:bg-[color:var(--jk-emerald)]/25'
      : isHost
        ? 'border-[color:var(--jk-emerald)]/40 bg-[color:var(--jk-emerald)]/12 text-emerald-100 hover:bg-[color:var(--jk-emerald)]/22'
        : 'border-[color:var(--jk-hairline)] bg-white/[0.06] text-zinc-100 hover:bg-white/[0.12] hover:text-white';

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="remote-menu-trigger"
        aria-label={triggerAriaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? REMOTE_MENU_PANEL_ID : undefined}
        title={
          isHost
            ? 'Menu e configurações do Host: perfil, Palco & Festa, DJ & Acervo, Fontes e Acesso & Sistema'
            : 'Menu e configurações: editar seu nome e opções'
        }
        onClick={() => (open ? closeMenu(true) : openMenu())}
        className={`inline-flex min-h-11 min-w-11 max-w-[190px] items-center justify-center gap-2 rounded-full border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${triggerToneClass}`}
      >
        <UserIcon className="h-4 w-4 shrink-0" />
        <span className="truncate">{displayName}</span>
        {isHost && (
          <span className="rounded-full bg-[color:var(--jk-emerald)]/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-200">
            Host
          </span>
        )}
        {showDownloadsBadge && (
          <span
            data-testid="remote-menu-trigger-downloads"
            className="jk-font-mono inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[color:var(--jk-amber)] px-1.5 text-[11px] font-bold tabular-nums text-[color:var(--jk-amber-ink)]"
          >
            {downloadsActive}
          </span>
        )}
        {showSpotifyDot && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[color:var(--jk-emerald)]" />}
        <MenuIcon className="h-3.5 w-3.5 shrink-0 opacity-75" />
      </button>

      {open && (
        <div
          ref={panelRef}
          id={REMOTE_MENU_PANEL_ID}
          role="dialog"
          aria-label="Menu e configurações"
          tabIndex={-1}
          data-testid="remote-menu-panel"
          className="absolute right-0 top-full z-40 mt-2 flex max-h-[calc(100dvh-5rem)] w-[min(calc(100vw-2rem),21rem)] flex-col gap-3 overflow-y-auto rounded-2xl border border-white/15 bg-panel p-4 text-left shadow-lg focus:outline-none"
        >
          <div className="flex items-center justify-between gap-2">
            {!editingName ? (
              <div
                data-testid="remote-menu-profile-readonly"
                className="flex min-w-0 flex-1 items-center justify-between gap-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <UserIcon className="h-4 w-4 shrink-0 text-[color:var(--jk-amber)]" />
                  <strong data-testid="remote-menu-current-name" className="truncate text-sm font-semibold text-zinc-100">
                    {displayName}
                  </strong>
                  <span
                    data-testid="remote-menu-role-badge"
                    className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide leading-none ${
                      isHost
                        ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                        : 'border border-white/15 bg-white/10 text-zinc-300'
                    }`}
                  >
                    {isHost ? 'Host' : 'Convidado'}
                  </span>
                </div>
                <button
                  ref={editTriggerRef}
                  type="button"
                  data-testid="remote-menu-edit-name-btn"
                  aria-label="Editar nome"
                  onClick={startEditingName}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold leading-none text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <EditIcon className="h-3.5 w-3.5 shrink-0 text-[color:var(--jk-amber)]" aria-hidden="true" />
                  <span>Editar</span>
                </button>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <UserIcon className="h-4 w-4 shrink-0 text-[color:var(--jk-amber)]" />
                <span className="truncate text-sm font-bold text-white">Editar nome</span>
                <span
                  data-testid="remote-menu-role-badge"
                  className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide leading-none ${
                    isHost
                      ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                      : 'border border-white/15 bg-white/10 text-zinc-300'
                  }`}
                >
                  {isHost ? 'Host' : 'Convidado'}
                </span>
              </div>
            )}
            <button
              type="button"
              data-testid="remote-menu-close"
              aria-label="Fechar menu"
              onClick={() => closeMenu(true)}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>

          {editingName && (
            <form onSubmit={handleSubmit} data-testid="remote-menu-name-form" className="flex flex-col gap-2">
              <label htmlFor={REMOTE_MENU_INPUT_ID} className="text-xs font-semibold text-zinc-200">
                Seu nome
              </label>
              <input
                ref={inputRef}
                id={REMOTE_MENU_INPUT_ID}
                data-testid="remote-menu-name-input"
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
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="submit"
                  data-testid="remote-menu-save-btn"
                  className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-white transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  Salvar
                </button>
                <button
                  type="button"
                  data-testid="remote-menu-clear-btn"
                  onClick={handleClear}
                  disabled={!hasClearableName}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Limpar
                </button>
                <button
                  type="button"
                  data-testid="remote-menu-cancel-btn"
                  onClick={cancelEditingName}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {isHost && onOpenHostTab && (
            <div
              data-testid="remote-menu-host-section"
              className="flex flex-col gap-1.5 border-t border-[color:var(--jk-hairline)] pt-3"
            >
              <p className="px-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
                Configurações · Host
              </p>

              <button
                type="button"
                data-remote-settings-btn="true"
                data-testid="remote-menu-tab-stage"
                onClick={() => {
                  closeMenu(false);
                  onOpenHostTab('stage', triggerRef.current);
                }}
                className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-left text-xs font-semibold leading-none text-zinc-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <SlidersIcon className="h-4 w-4 shrink-0 text-[color:var(--jk-amber)]" />
                  <span className="truncate">Palco &amp; Festa</span>
                </span>
                <span className="shrink-0 text-[11px] font-normal text-zinc-400">{playerHint}</span>
              </button>

              <button
                type="button"
                data-testid="remote-menu-tab-dj"
                onClick={() => {
                  closeMenu(false);
                  onOpenHostTab('dj', triggerRef.current);
                }}
                className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-left text-xs font-semibold leading-none text-zinc-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <SparkleIcon className="h-4 w-4 shrink-0 text-[color:var(--jk-amber)]" />
                  <span>DJ &amp; Acervo</span>
                </span>
                {downloadsActive > 0 && (
                  <span
                    data-testid="remote-downloads-badge"
                    className="jk-font-mono inline-flex items-center gap-1 rounded-full bg-[color:var(--jk-amber)] px-2 py-0.5 text-[11px] font-bold leading-none tabular-nums text-[color:var(--jk-amber-ink)]"
                  >
                    <DownloadIcon className="h-3 w-3 shrink-0" />
                    <span>{downloadsActive} baixando</span>
                  </span>
                )}
              </button>

              <button
                type="button"
                data-testid="remote-menu-tab-sources"
                onClick={() => {
                  closeMenu(false);
                  onOpenHostTab('sources', triggerRef.current);
                }}
                className={`inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold leading-none transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  spotifyBadge
                    ? 'bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25'
                    : 'bg-white/[0.04] text-zinc-100 hover:bg-white/10'
                }`}
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <SpeakerIcon className={`h-4 w-4 shrink-0 ${spotifyBadge ? 'text-emerald-300' : 'text-zinc-300'}`} />
                  <span>Fontes</span>
                </span>
                {spotifyBadge && (
                  <span className="max-w-[9rem] truncate rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold leading-none text-emerald-200">
                    {spotifyBadge}
                  </span>
                )}
              </button>

              <button
                type="button"
                data-testid="remote-menu-tab-system"
                onClick={() => {
                  closeMenu(false);
                  onOpenHostTab('system', triggerRef.current);
                }}
                className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-left text-xs font-semibold leading-none text-zinc-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <SettingsIcon className="h-4 w-4 shrink-0 text-cyan-300" />
                  <span>Acesso &amp; Sistema</span>
                </span>
              </button>

              {canInstallPwa && onInstallPwa && (
                <button
                  type="button"
                  data-testid="remote-menu-install-btn"
                  onClick={() => {
                    closeMenu(false);
                    onInstallPwa(triggerRef.current);
                  }}
                  className="inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-left text-xs font-semibold leading-none text-zinc-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <DownloadIcon className="h-4 w-4 shrink-0 text-zinc-300" />
                  <span>Instalar app na tela inicial</span>
                </button>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
            <div
              data-testid="remote-menu-connection"
              className="flex items-center justify-between gap-2 px-1 py-1 text-xs"
            >
              <span className="text-zinc-400">Conexão</span>
              <span className={`inline-flex items-center gap-1.5 font-semibold ${connected ? 'text-emerald-400' : 'text-red-400'}`}>
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-400'}`} />
                {connected ? 'ao vivo' : 'reconectando'}
              </span>
            </div>

            {canLockHostMode && onLockHostMode && (
              <button
                type="button"
                data-testid="remote-menu-host-btn"
                data-host-state={hostVerified ? 'unlocked' : 'locked'}
                aria-label="Bloquear modo Host"
                onClick={() => {
                  closeMenu(true);
                  onLockHostMode();
                }}
                className="inline-flex min-h-11 w-full items-center justify-start gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <UnlockIcon className="h-4 w-4 text-emerald-300" />
                <span>Bloquear modo Host</span>
              </button>
            )}

            {!canLockHostMode && canEnterHostMode && onEnterHostMode && (
              <button
                type="button"
                data-testid="remote-menu-host-btn"
                data-host-state="locked"
                aria-label="Entrar no modo Host"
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
          </div>
        </div>
      )}
    </div>
  );
}

/** Backwards-compatible alias for the unified remote hamburger menu. */
export const GuestMenu = RemoteSettingsMenu;
