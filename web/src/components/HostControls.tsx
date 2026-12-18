import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { coverReviewMessage } from '../lib/coverReview';
import {
  applyLongRangeToggle,
  GESTURE_RESOLUTION_PRESETS,
  type GestureHudMode,
  type GestureResolutionId,
  type GestureSettings,
} from '../lib/gestureEngine';
import type {
  AppConfig,
  AutoDjMode,
  CatalogAlbum,
  CatalogArtist,
  CatalogCategory,
  CoverReviewRequest,
  ExplicitLibraryStats,
  GuestLimitsConfig,
  GuestLimitsPatch,
  KioskControl,
  PlaybackOutput,
  PlaylistSummary,
  SpotifyStatus,
} from '../lib/types';
import { formatRateLimitDuration, useSpotifyRateLimitCountdown } from '../lib/useSpotifyRateLimit';
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, ImageIcon, LibraryIcon, MicIcon, SparkleIcon } from './Icons';

/** Shared Host controls used by the Kiosk (`⚙︎ Host`) and the Main Controller (`/remote`). */
export type RunFn = <T>(action: () => Promise<T>, ok?: string | ((result: T) => string)) => Promise<void>;

/** Human-readable name of the active playback output (`Spotify · <device>`, `Acompanhar Spotify` or `TV · Player local`). */
export function formatPlaybackOutputLabel(playbackOutput: PlaybackOutput): string {
  if (playbackOutput.type === 'spotify') return `Spotify · ${playbackOutput.deviceName}`;
  if (playbackOutput.type === 'spotify_follow') {
    return playbackOutput.deviceName ? `Acompanhar Spotify · ${playbackOutput.deviceName}` : 'Acompanhar Spotify';
  }
  return 'TV · Player local';
}

/** Label for the single Host play/pause control reflecting the active output and current pause state. */
export function formatPlaybackToggleLabel(playbackOutput: PlaybackOutput, paused: boolean): string {
  const outputLabel = formatPlaybackOutputLabel(playbackOutput);
  if (playbackOutput.type === 'spotify_follow') {
    return `${outputLabel} (somente leitura)`;
  }
  return paused ? `Tocar (${outputLabel})` : `Pausar (${outputLabel})`;
}

/** Toggles play/pause on whichever output is currently active (Spotify Connect or local TV player). */
export function toggleActivePlayback(
  playbackOutput: PlaybackOutput,
  paused: boolean,
  sendKioskControl: (control: KioskControl) => Promise<unknown> = api.kioskControl,
): Promise<unknown> {
  if (playbackOutput.type === 'spotify_follow') {
    return Promise.resolve();
  }
  if (playbackOutput.type === 'spotify') {
    return paused ? api.spotifyResume() : api.spotifyPause();
  }
  return sendKioskControl({ action: paused ? 'play' : 'pause' });
}

export function makeRun(onToast: (message: string, error?: boolean) => void): RunFn {
  return async (action, ok) => {
    try {
      const result = await action();
      const text = typeof ok === 'function' ? ok(result) : ok;
      if (text) onToast(text);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };
}

export const AUTO_DJ_MODES: { id: AutoDjMode; label: string; hint: string }[] = [
  { id: 'vibe', label: 'Seguir clima atual', hint: 'Mesma subcategoria → categoria → afinidade segura (Gospel isolado).' },
  { id: 'category', label: 'Travar em Categoria/Subcategoria', hint: 'Toca apenas faixas da categoria/subcategoria selecionada.' },
  { id: 'playlist', label: 'Travar em Playlist Interna', hint: 'Toca apenas faixas prontas da playlist interna selecionada.' },
  { id: 'random', label: 'Aleatório', hint: 'Sorteia qualquer faixa em cache evitando repetições recentes.' },
];

interface AutoDjPanelProps {
  config: AppConfig | null;
  playlists: PlaylistSummary[];
  reloadKey?: number;
  onDiscoverQueueVibe: () => void;
  onToast: (message: string, error?: boolean) => void;
  onChanged: () => void;
  run: RunFn;
}

/** Auto-DJ on/off + mode (vibe, category/subcategory lock, internal playlist lock, random). */
export function AutoDjPanel({ config, playlists, reloadKey, onDiscoverQueueVibe, onToast, onChanged, run }: AutoDjPanelProps) {
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [pickingCategory, setPickingCategory] = useState(false);
  const [pickingPlaylist, setPickingPlaylist] = useState(false);
  const activeMode: AutoDjMode = config?.autoDjMode ?? 'vibe';
  const showCategoryPicker = activeMode === 'category' || pickingCategory;
  const showPlaylistPicker = activeMode === 'playlist' || pickingPlaylist;
  const activeCategoryName = config?.autoDjCategory ?? '';
  const activeSubcategoryName = config?.autoDjSubgenre ?? '';
  const activePlaylistId = config?.autoDjPlaylistId ?? '';
  const activeCategoryObj = categories.find((c) => c.name.toLowerCase() === activeCategoryName.toLowerCase());

  useEffect(() => {
    const controller = new AbortController();
    api
      .catalogCategories(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setCategories(res.categories);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [reloadKey]);

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">Auto-DJ</h3>
          <p className="text-xs text-zinc-400">
            Quando a fila esvaziar, escolhe automaticamente a próxima faixa em cache sem repetir as últimas tocadas.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Ativar Auto-DJ"
          aria-checked={Boolean(config?.autoDjEnabled)}
          disabled={!config}
          onClick={() => {
            if (!config) return;
            const next = !config.autoDjEnabled;
            void run(
              () => api.updateAutoDjConfig({ enabled: next }),
              next ? 'Auto-DJ ativado' : 'Auto-DJ desativado',
            ).then(onChanged);
          }}
          className="inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
              config?.autoDjEnabled ? 'bg-accent' : 'bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                config?.autoDjEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </span>
        </button>
      </div>

      <div className="flex flex-col gap-2" role="group" aria-label="Modo do Auto-DJ">
        {AUTO_DJ_MODES.map((option) => {
          const selected =
            (pickingCategory && option.id === 'category') ||
            (pickingPlaylist && option.id === 'playlist') ||
            (!pickingCategory && !pickingPlaylist && activeMode === option.id);
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={selected}
              disabled={!config}
              onClick={() => {
                if (!config) return;
                if (option.id === 'category') {
                  const targetCat = activeCategoryName || categories[0]?.name || '';
                  if (!targetCat) {
                    setPickingPlaylist(false);
                    setPickingCategory(true);
                    onToast('Nenhuma categoria no acervo ainda — auto-categorize ou edite uma faixa.', true);
                    return;
                  }
                  void run(async () => {
                    await api.updateAutoDjConfig({
                      mode: 'category',
                      category: targetCat,
                      subgenre: activeCategoryName ? activeSubcategoryName || null : null,
                    });
                    setPickingPlaylist(false);
                    setPickingCategory(true);
                    onChanged();
                  }, `Auto-DJ travado em ${targetCat}`);
                  return;
                }
                if (option.id === 'playlist') {
                  const targetPlaylist =
                    playlists.find((p) => p.id === activePlaylistId) ?? playlists[0] ?? null;
                  if (!targetPlaylist) {
                    setPickingCategory(false);
                    setPickingPlaylist(true);
                    onToast('Nenhuma playlist interna criada ainda — crie uma abaixo.', true);
                    return;
                  }
                  void run(async () => {
                    await api.updateAutoDjConfig({
                      mode: 'playlist',
                      playlistId: targetPlaylist.id,
                    });
                    setPickingCategory(false);
                    setPickingPlaylist(true);
                    onChanged();
                  }, `Auto-DJ travado na playlist ${targetPlaylist.name}`);
                  return;
                }
                void run(async () => {
                  await api.updateAutoDjConfig({ mode: option.id });
                  setPickingCategory(false);
                  setPickingPlaylist(false);
                  onChanged();
                }, `Modo Auto-DJ: ${option.label}`);
              }}
              className={`flex flex-col rounded-xl border px-3 py-2 text-left transition ${
                selected
                  ? 'border-accent bg-accent/20 text-white'
                  : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10'
              } disabled:opacity-50`}
            >
              <span className="text-xs font-semibold">{option.label}</span>
              <span className="text-[11px] text-zinc-400">{option.hint}</span>
            </button>
          );
        })}
      </div>

      {showPlaylistPicker && (
        <div className="flex flex-col gap-2 rounded-xl bg-black/20 p-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Playlist interna travada
          </span>
          {playlists.length === 0 ? (
            <p className="text-xs text-zinc-400">
              Nenhuma playlist criada ainda. Use a seção &ldquo;Playlists internas&rdquo; abaixo para criar.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {playlists.map((pl) => {
                const active = activePlaylistId === pl.id;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      void run(
                        () =>
                          api.updateAutoDjConfig({
                            mode: 'playlist',
                            playlistId: pl.id,
                          }),
                        `Auto-DJ travado na playlist ${pl.name}`,
                      ).then(onChanged);
                    }}
                    className={`min-h-11 rounded-full border px-3 py-2 text-xs font-medium transition ${
                      active
                        ? 'border-accent bg-accent text-white'
                        : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
                    }`}
                  >
                    {pl.name} ({pl.trackCount})
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showCategoryPicker && (
        <div className="flex flex-col gap-2 rounded-xl bg-black/20 p-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Categoria travada
            </span>
            {categories.length === 0 ? (
              <p className="text-xs text-zinc-400">
                Nenhuma categoria encontrada. Use &ldquo;Auto-categorizar acervo&rdquo; abaixo primeiro.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {categories.map((cat) => {
                  const active = activeCategoryName.toLowerCase() === cat.name.toLowerCase();
                  return (
                    <button
                      key={cat.name}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void run(
                          () =>
                            api.updateAutoDjConfig({
                              mode: 'category',
                              category: cat.name,
                              subgenre: null,
                            }),
                          `Auto-DJ travado em ${cat.name}`,
                        ).then(onChanged);
                      }}
                      className={`min-h-11 rounded-full border px-3 py-2 text-xs font-medium transition ${
                        active
                          ? 'border-accent bg-accent text-white'
                          : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {cat.name} ({cat.trackCount})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {activeCategoryObj && (activeCategoryObj.subcategories?.length ?? 0) > 0 && (
            <div className="flex flex-col gap-1.5 border-t border-white/10 pt-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Subcategoria (opcional)
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={!activeSubcategoryName}
                  onClick={() => {
                    void run(
                      () =>
                        api.updateAutoDjConfig({
                          mode: 'category',
                          category: activeCategoryObj.name,
                          subgenre: null,
                        }),
                      `Auto-DJ: todas de ${activeCategoryObj.name}`,
                    ).then(onChanged);
                  }}
                  className={`min-h-11 rounded-full border px-3 py-2 text-xs transition ${
                    !activeSubcategoryName
                      ? 'border-accent-2 bg-accent-2/25 font-semibold text-white'
                      : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
                  }`}
                >
                  Todas da categoria
                </button>
                {activeCategoryObj.subcategories!.map((sub) => {
                  const active = activeSubcategoryName.toLowerCase() === sub.name.toLowerCase();
                  return (
                    <button
                      key={sub.name}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        void run(
                          () =>
                            api.updateAutoDjConfig({
                              mode: 'category',
                              category: activeCategoryObj.name,
                              subgenre: sub.name,
                            }),
                          `Auto-DJ travado em ${sub.name}`,
                        ).then(onChanged);
                      }}
                      className={`min-h-11 rounded-full border px-3 py-2 text-xs transition ${
                        active
                          ? 'border-accent-2 bg-accent-2/25 font-semibold text-white'
                          : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {sub.name} ({sub.trackCount})
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        onClick={onDiscoverQueueVibe}
        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-accent/40 bg-accent/20 px-3 py-2 text-xs font-semibold text-purple-100 transition hover:bg-accent/30"
      >
        <SparkleIcon className="h-3.5 w-3.5 text-purple-300" />
        <span>Completar fila na vibe atual</span>
      </button>
    </section>
  );
}

interface SpotifyAccountPanelProps {
  spotify: SpotifyStatus | undefined;
  onChanged: () => void;
  run: RunFn;
}

/** Spotify account: connect/reconnect/disconnect, shared playlist link, sync and import. */
export function SpotifyAccountPanel({ spotify, onChanged, run }: SpotifyAccountPanelProps) {
  const [playlist, setPlaylist] = useState('');
  const rateLimitRemainingSec = useSpotifyRateLimitCountdown(spotify);
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4">
      <h3 className="font-semibold">Spotify</h3>
      {spotify?.configured && rateLimitRemainingSec > 0 && (
        <div
          role="status"
          data-testid="spotify-rate-limit-banner"
          className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-200"
        >
          Spotify limitou temporariamente as requisições (429). Aguardando {formatRateLimitDuration(rateLimitRemainingSec)} para retomar chamadas automaticamente. YouTube e Acervo Local continuam funcionando normalmente.
        </div>
      )}
      {!spotify?.configured && (
        <p className="text-sm text-zinc-400">
          Desativado. Preencha <code>SPOTIFY_CLIENT_ID</code> e <code>SPOTIFY_CLIENT_SECRET</code> no <code>.env</code> para habilitar busca,
          Spotify Connect e playlist compartilhada. YouTube e Acervo Local continuam funcionando normalmente.
        </p>
      )}
      {spotify?.configured && !spotify.connected && (
        <>
          <p className="text-sm text-zinc-400">Busca no catálogo ativa. Conecte uma conta para criar a playlist compartilhada e usar o Spotify Connect.</p>
          <a href={api.spotifyAuthUrl()} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-green-500 px-3 py-2 text-center font-semibold text-black">
            Conectar Spotify
          </a>
          <p className="break-all text-xs text-zinc-400">Redirect URI: {spotify.redirectUri}</p>
        </>
      )}
      {spotify?.connected && (
        <>
          {!spotify.playbackAuthorized && (
            <a
              href={api.spotifyAuthUrl()}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-amber-400 px-3 py-2 text-center text-sm font-semibold text-zinc-950"
            >
              Reconectar Spotify (liberar Spotify Connect)
            </a>
          )}
          {spotify.playlistUrl && (
            <a href={spotify.playlistUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-green-300 underline">
              <span>Abrir playlist compartilhada</span>
              <ExternalLinkIcon className="h-3.5 w-3.5 shrink-0" />
            </a>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!playlist.trim()) return;
              run(() => api.spotifyLinkPlaylist(playlist.trim()), 'Playlist vinculada').then(() => {
                setPlaylist('');
                onChanged();
              });
            }}
          >
            <input
              value={playlist}
              onChange={(e) => setPlaylist(e.target.value)}
              className="min-h-11 min-w-0 flex-1 rounded-lg bg-white/10 px-3 py-2 text-sm placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
              placeholder="Link de uma playlist existente"
              aria-label="Link ou ID de uma playlist existente do Spotify"
            />
            <button type="submit" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/20">
              Vincular
            </button>
          </form>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => run(api.spotifySync, 'Fila sincronizada com o Spotify')} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/20">
              Sincronizar fila
            </button>
            <button
              onClick={() =>
                run(api.spotifyImport, ({ imported }) =>
                  imported ? `${imported} faixa(s) importada(s) para a fila` : 'Nenhuma faixa nova na playlist',
                )
              }
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/20"
            >
              Importar da playlist
            </button>
          </div>
          <button
            onClick={() => run(api.spotifyDisconnect, 'Spotify desconectado').then(onChanged)}
            className="inline-flex min-h-11 items-center self-start text-left text-xs text-zinc-400 underline hover:text-zinc-200"
          >
            Desconectar
          </button>
        </>
      )}
    </section>
  );
}

interface LibraryMaintenancePanelProps {
  onCatalogChanged: () => void;
  onOpenCatalog?: () => void;
  onDiscoverQueueVibe?: () => void;
  run: RunFn;
  children?: ReactNode;
}

/** Local library: rescan, auto-categorize (normal and forced), offline lyrics backfill and "populate similar" discovery. */
export function LibraryMaintenancePanel({ onCatalogChanged, onOpenCatalog, onDiscoverQueueVibe, run, children }: LibraryMaintenancePanelProps) {
  const [autocategorizing, setAutocategorizing] = useState(false);
  const [forceRecategorize, setForceRecategorize] = useState(false);
  const autocategorize = (force = forceRecategorize) => {
    setAutocategorizing(true);
    void run(
      () => api.autocategorizeLibrary(force ? { force: true } : undefined),
      ({ updated, skippedManual }) => {
        onCatalogChanged();
        if (updated > 0) {
          return `${updated} faixa(s) auto-categorizada(s)${skippedManual > 0 ? ` (${skippedManual} manuais preservadas)` : ''}`;
        }
        return 'Nenhuma faixa pendente para auto-categorizar';
      },
    ).finally(() => setAutocategorizing(false));
  };
  const [prefetchingLyrics, setPrefetchingLyrics] = useState(false);
  const prefetchLyrics = () => {
    setPrefetchingLyrics(true);
    void run(api.prefetchMissingLyrics, ({ found, empty, transient }) => {
      if (found + empty + transient === 0) return 'Todas as músicas do acervo já têm letra salva';
      return `Letras: ${found} encontrada(s), ${empty} instrumental/sem letra, ${transient} falha(s) de rede`;
    }).finally(() => setPrefetchingLyrics(false));
  };
  const [explicitStats, setExplicitStats] = useState<ExplicitLibraryStats | null>(null);
  const [detectingExplicit, setDetectingExplicit] = useState(false);
  useEffect(() => {
    let active = true;
    api
      .explicitLibraryStats()
      .then((stats) => {
        if (active) setExplicitStats(stats);
      })
      .catch(() => {
        // ignore stats fetch failure when offline or unmounted
      });
    return () => {
      active = false;
    };
  }, []);
  const detectLibraryExplicit = () => {
    setDetectingExplicit(true);
    void run(
      () => api.detectLibraryExplicit(),
      (res) => {
        onCatalogChanged();
        api
          .explicitLibraryStats()
          .then(setExplicitStats)
          .catch((err) => {
            console.warn('[HostControls] Falha ao atualizar estatísticas de conteúdo explícito:', err);
          });
        return `Explícito: ${res.markedExplicit} explícita(s), ${res.markedClean} limpa(s), ${res.unknown} sem registro`;
      },
    ).finally(() => setDetectingExplicit(false));
  };
  const [reviewingCovers, setReviewingCovers] = useState(false);
  const [coverScope, setCoverScope] = useState<'library' | 'playlist' | 'category' | 'artist' | 'album'>('library');
  const [coverForce, setCoverForce] = useState(false);
  const [coverTarget, setCoverTarget] = useState('');
  const [coverPlaylists, setCoverPlaylists] = useState<PlaylistSummary[]>([]);
  const [coverCategories, setCoverCategories] = useState<CatalogCategory[]>([]);
  const [coverArtists, setCoverArtists] = useState<CatalogArtist[]>([]);
  const [coverAlbums, setCoverAlbums] = useState<CatalogAlbum[]>([]);
  const [loadingScopeOptions, setLoadingScopeOptions] = useState(false);

  useEffect(() => {
    if (coverScope === 'library') {
      setCoverTarget('');
      return;
    }
    let cancelled = false;
    setLoadingScopeOptions(true);
    setCoverTarget('');
    const load = async () => {
      try {
        if (coverScope === 'playlist') {
          const { playlists } = await api.playlists();
          if (!cancelled) {
            setCoverPlaylists(playlists);
            if (playlists[0]) setCoverTarget(playlists[0].id);
          }
        } else if (coverScope === 'category') {
          const { categories } = await api.catalogCategories();
          if (!cancelled) {
            setCoverCategories(categories);
            if (categories[0]) setCoverTarget(categories[0].name);
          }
        } else if (coverScope === 'artist') {
          const { artists } = await api.catalogArtists();
          if (!cancelled) {
            setCoverArtists(artists);
            if (artists[0]) setCoverTarget(artists[0].name);
          }
        } else if (coverScope === 'album') {
          const { albums } = await api.catalogAlbums();
          if (!cancelled) {
            setCoverAlbums(albums);
            if (albums[0]) setCoverTarget(`${albums[0].name}|||${albums[0].artist}`);
          }
        }
      } catch {
        // Ignore transient fetch errors; Host can switch scope to retry.
      } finally {
        if (!cancelled) setLoadingScopeOptions(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [coverScope]);

  const reviewCovers = () => {
    let payload: CoverReviewRequest;
    let label = 'no acervo';
    if (coverScope === 'library') {
      payload = { scope: 'library', force: coverForce };
    } else if (coverScope === 'playlist') {
      const selected = coverPlaylists.find((p) => p.id === coverTarget);
      if (!selected) return;
      payload = { scope: 'playlist', playlistId: selected.id, force: coverForce };
      label = `em "${selected.name}"`;
    } else if (coverScope === 'category') {
      if (!coverTarget) return;
      payload = { scope: 'category', category: coverTarget, force: coverForce };
      label = `na categoria "${coverTarget}"`;
    } else if (coverScope === 'artist') {
      if (!coverTarget) return;
      payload = { scope: 'artist', artist: coverTarget, force: coverForce };
      label = `de "${coverTarget}"`;
    } else {
      const [albumName, albumArtist] = coverTarget.split('|||');
      if (!albumName) return;
      payload = { scope: 'album', album: albumName, artist: albumArtist || undefined, force: coverForce };
      label = `no álbum "${albumName}"`;
    }

    setReviewingCovers(true);
    void run(
      () =>
        coverScope === 'library' && !coverForce
          ? api.reviewLibraryCovers()
          : api.reviewCovers(payload),
      (result) => {
        if (result.updated > 0 || (result.downloaded ?? 0) > 0) onCatalogChanged();
        return coverReviewMessage(result, label);
      },
    ).finally(() => setReviewingCovers(false));
  };
  return (
    <section className="flex flex-col gap-2 rounded-2xl bg-white/[0.04] p-4">
      <h3 className="font-semibold">Acervo local &amp; catálogo</h3>
      <p className="text-sm text-zinc-400">
        Adicione músicas na pasta configurada do servidor (ex.: <code>Categoria/Artista/Álbum/01 - Título.mp3</code>) ou organize categorias e álbuns pela interface.
      </p>
      <div className={`grid grid-cols-1 gap-2 ${onOpenCatalog ? 'sm:grid-cols-2' : ''}`}>
        {onOpenCatalog && (
          <button
            type="button"
            onClick={onOpenCatalog}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white hover:brightness-110"
          >
            <LibraryIcon className="h-4 w-4" />
            <span>Explorar catálogo</span>
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            run(api.rescanLibrary, ({ added }) => {
              if (added) onCatalogChanged();
              return added ? `${added} arquivo(s) adicionados ao acervo` : 'Nenhum arquivo novo encontrado';
            })
          }
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/20"
        >
          Reescanear acervo
        </button>
      </div>
      <details className="rounded-xl bg-black/20">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-semibold text-zinc-200 hover:text-white">
          <span>Manutenção</span>
          <span className="text-xs font-normal text-zinc-400">Categorias, letras e capas</span>
        </summary>
        <div className="flex flex-col gap-3 border-t border-white/10 p-3">
          <div className="flex flex-col gap-2">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={forceRecategorize}
                onChange={(e) => setForceRecategorize(e.target.checked)}
                className="h-4 w-4 rounded border-white/20 accent-accent"
              />
              <span>Forçar recategorização (preserva as editadas manualmente)</span>
            </label>
            <button
              type="button"
              disabled={autocategorizing}
              onClick={() => autocategorize(forceRecategorize)}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-accent/35 bg-accent/15 px-3 py-2 text-sm font-semibold text-purple-100 transition hover:bg-accent/25 disabled:opacity-50"
            >
              <SparkleIcon className="h-4 w-4 text-purple-300" />
              <span>{autocategorizing ? 'Categorizando acervo…' : 'Auto-categorizar acervo'}</span>
            </button>
          </div>
          <button
            type="button"
            disabled={prefetchingLyrics}
            onClick={prefetchLyrics}
            title="Busca e salva as letras de todas as músicas baixadas para tocar sem internet"
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm font-medium text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
          >
            <MicIcon className="h-4 w-4" />
            <span>{prefetchingLyrics ? 'Baixando letras…' : 'Baixar letras faltantes do acervo'}</span>
          </button>
          <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-zinc-200">Classificar conteúdo explícito nas bases</p>
                {explicitStats && (
                  <p data-testid="explicit-library-stats" className="mt-0.5 text-[11px] text-zinc-400">
                    {explicitStats.total - explicitStats.pending} classificadas · {explicitStats.explicit} explícitas ·{' '}
                    {explicitStats.unknown + explicitStats.pending} sem registro · {explicitStats.manual} manuais
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={detectingExplicit}
                data-testid="detect-library-explicit-btn"
                onClick={detectLibraryExplicit}
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-50"
              >
                <span>{detectingExplicit ? 'Analisando…' : 'Analisar agora'}</span>
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <ImageIcon className="h-4 w-4 text-accent-2" />
          <span>Revisar e baixar capas oficiais (offline)</span>
        </span>
        <p className="text-xs text-zinc-400">
          Troca capas de playlist ou YouTube pela capa oficial do álbum no Spotify e salva localmente no disco.
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <select
            aria-label="Escopo da revisão de capas"
            value={coverScope}
            onChange={(e) => {
              const next = e.target.value as 'library' | 'playlist' | 'category' | 'artist' | 'album';
              setCoverScope(next);
              if (next !== 'library') setCoverForce(true);
            }}
            className="min-h-11 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-zinc-100"
          >
            <option value="library">Todo o acervo</option>
            <option value="playlist">Playlist específica</option>
            <option value="category">Categoria específica</option>
            <option value="artist">Artista específico</option>
            <option value="album">Álbum específico</option>
          </select>
          {coverScope !== 'library' && (
            <select
              aria-label="Alvo da revisão de capas"
              value={coverTarget}
              disabled={loadingScopeOptions}
              onChange={(e) => setCoverTarget(e.target.value)}
              className="min-h-11 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-zinc-100 disabled:opacity-50"
            >
              {loadingScopeOptions ? (
                <option value="">Carregando…</option>
              ) : coverScope === 'playlist' ? (
                coverPlaylists.length > 0 ? (
                  coverPlaylists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.trackCount})
                    </option>
                  ))
                ) : (
                  <option value="">Nenhuma playlist</option>
                )
              ) : coverScope === 'category' ? (
                coverCategories.length > 0 ? (
                  coverCategories.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.trackCount})
                    </option>
                  ))
                ) : (
                  <option value="">Nenhuma categoria</option>
                )
              ) : coverScope === 'artist' ? (
                coverArtists.length > 0 ? (
                  coverArtists.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name} ({a.trackCount})
                    </option>
                  ))
                ) : (
                  <option value="">Nenhum artista</option>
                )
              ) : coverAlbums.length > 0 ? (
                coverAlbums.map((alb) => (
                  <option key={`${alb.name}|||${alb.artist}`} value={`${alb.name}|||${alb.artist}`}>
                    {alb.name} — {alb.artist}
                  </option>
                ))
              ) : (
                <option value="">Nenhum álbum</option>
              )}
            </select>
          )}
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={coverForce}
            onChange={(e) => setCoverForce(e.target.checked)}
            className="h-4 w-4 rounded border-white/20 accent-accent"
          />
          <span>Forçar busca e download de capas novas em todas as músicas do conjunto</span>
        </label>
        <button
          type="button"
          disabled={reviewingCovers || (coverScope !== 'library' && (!coverTarget || loadingScopeOptions))}
          onClick={reviewCovers}
          title="Busca a capa oficial do álbum de cada música no conjunto escolhido e baixa localmente no disco"
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/10 px-3 py-2 text-sm font-semibold text-zinc-100 transition hover:bg-white/20 disabled:opacity-50"
        >
          <ImageIcon className="h-4 w-4" />
          <span>{reviewingCovers ? 'Revisando e baixando capas…' : 'Revisar e baixar capas'}</span>
        </button>
      </div>
        </div>
      </details>
      {onDiscoverQueueVibe && (
        <button
          type="button"
          onClick={onDiscoverQueueVibe}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-accent/40 bg-accent/20 px-3 py-2 text-sm font-semibold text-purple-100 transition hover:bg-accent/25"
        >
          <SparkleIcon className="h-4 w-4 text-purple-300" />
          <span>Popular semelhantes na vibe atual</span>
        </button>
      )}
      {children}
    </section>
  );
}


interface GestureControlPanelProps {
  settings: GestureSettings;
  status?: 'off' | 'loading' | 'ready' | 'error';
  fps?: number;
  delegate?: 'GPU' | 'CPU' | null;
  onChange: (next: GestureSettings) => void;
  /** Collapses the advanced gesture controls into an accordion when false (used on `/remote`). */
  defaultExpanded?: boolean;
}

const HUD_MODE_OPTIONS: { id: GestureHudMode; label: string; hint: string }[] = [
  {
    id: 'skeleton',
    label: 'Esqueleto 21pt (Privado)',
    hint: 'Padrão — exibe só os pontos da mão sem mostrar vídeo da festa na TV.',
  },
  {
    id: 'video',
    label: 'Vídeo + Esqueleto',
    hint: 'Mostra a câmera espelhada no canto (útil para calibrar posição/luz).',
  },
  {
    id: 'compact',
    label: 'Indicador Compacto',
    hint: 'Oculta a caixa de prévia e exibe apenas a pílula de ação.',
  },
];

/** Host configuration panel for opt-in offline webcam gesture control (MediaPipe). */
export const GestureControlPanel = ({
  settings,
  status = 'off',
  fps = 0,
  delegate = null,
  onChange,
  defaultExpanded = true,
}: GestureControlPanelProps) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const minScalePercent = Math.round(settings.minHandScale * 100);
  const responseSeconds = (settings.dwellMs / 1000).toFixed(2).replace('.', ',');

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4" data-kiosk-gesture-panel="true">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 text-left"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">Controle por Gestos (Webcam)</h3>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  settings.enabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-zinc-400'
                }`}
              >
                {!settings.enabled
                  ? 'Desativado'
                  : status === 'ready'
                    ? `Ativo${delegate ? ` · ${delegate}` : ''} · ${fps} fps`
                    : status === 'loading'
                      ? 'Carregando…'
                      : status === 'error'
                        ? 'Erro'
                        : 'Parado'}
              </span>
            </div>
            {expanded && (
              <p className="text-xs text-zinc-400">
                Comande a TV sem tocar na tela (100% offline, stand-by automático e filtro anti-festa).
              </p>
            )}
          </div>
          {expanded ? (
            <ChevronDownIcon className="h-4 w-4 shrink-0 text-zinc-400" />
          ) : (
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-zinc-400" />
          )}
        </button>
        <button
          type="button"
          role="switch"
          aria-label="Ativar controle por gestos via webcam"
          aria-checked={settings.enabled}
          onClick={() => onChange({ ...settings, enabled: !settings.enabled })}
          className="inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full"
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
              settings.enabled ? 'bg-accent' : 'bg-white/20'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                settings.enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </span>
        </button>
      </div>

      {expanded && !settings.enabled && (
        <p className="border-t border-white/10 pt-2.5 text-xs text-zinc-400">
          Ative o interruptor acima para ajustar alcance, resolução da câmera e privacidade na TV.
        </p>
      )}

      {expanded && settings.enabled && (
        <div className="flex flex-col gap-3 border-t border-white/10 pt-3">
          <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white">Modo Longa Distância (~2m+)</p>
              <p className="text-[11px] text-zinc-400">
                Captura em 720p com zoom central 1.6x e sensibilidade ampliada para comandar de longe.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Ativar modo longa distância para gestos (~2m+)"
              aria-checked={settings.longRange}
              onClick={() => onChange(applyLongRangeToggle(settings, !settings.longRange))}
              className="inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full"
            >
              <span
                aria-hidden="true"
                className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
                  settings.longRange ? 'bg-accent' : 'bg-white/20'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                    settings.longRange ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </span>
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Resolução da câmera
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(Object.keys(GESTURE_RESOLUTION_PRESETS) as GestureResolutionId[]).map((resId) => {
                const preset = GESTURE_RESOLUTION_PRESETS[resId];
                const selected = settings.resolution === resId;
                return (
                  <button
                    key={resId}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onChange({ ...settings, resolution: resId })}
                    className={`flex min-h-11 flex-col rounded-xl border px-3 py-2 text-left transition ${
                      selected
                        ? 'border-accent bg-accent/20 text-white'
                        : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    <span className="text-xs font-semibold">{preset.label}</span>
                    <span className="text-[10px] text-zinc-400">{preset.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              Privacidade na TV
            </span>
            <div className="flex flex-col gap-2">
              {HUD_MODE_OPTIONS.map((opt) => {
                const selected = settings.hudMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onChange({ ...settings, hudMode: opt.id })}
                    className={`flex min-h-11 flex-col rounded-xl border px-3 py-2 text-left transition ${
                      selected
                        ? 'border-accent bg-accent/20 text-white'
                        : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    <span className="text-xs font-semibold">{opt.label}</span>
                    <span className="text-[10px] text-zinc-400">{opt.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs">
              <span className="flex justify-between text-zinc-300">
                <span>Tempo de resposta</span>
                <span className="font-mono">{responseSeconds} s</span>
              </span>
              <input
                type="range"
                data-kiosk-focus="skip"
                min={180}
                max={700}
                step={20}
                value={settings.dwellMs}
                aria-label="Tempo de sustentação do gesto em milissegundos"
                onChange={(e) => onChange({ ...settings, dwellMs: Number(e.target.value) })}
                className="min-h-11 accent-accent"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span className="flex justify-between text-zinc-300">
                <span>Proximidade mín.</span>
                <span className="font-mono">{minScalePercent}%</span>
              </span>
              <input
                type="range"
                data-kiosk-focus="skip"
                min={5}
                max={35}
                step={1}
                value={minScalePercent}
                aria-label="Tamanho mínimo da mão para filtro anti-festa"
                onChange={(e) =>
                  onChange({ ...settings, minHandScale: Number(e.target.value) / 100 })
                }
                className="min-h-11 accent-accent"
              />
            </label>
          </div>

          <div className="rounded-xl bg-black/25 p-2.5 text-[11px] text-zinc-300">
            <p className="font-semibold text-zinc-200">Mapa rápido (acorde segurando palma aberta):</p>
            <p className="mt-1 text-zinc-400">
              <strong>Palco:</strong> Polegar (Volume) · Punho (Play/Pause) · V (1,2s Pular) · Palma (Catálogo) · Indicador (Capa/Letra/Clipe)
            </p>
            <p className="mt-0.5 text-zinc-400">
              <strong>Catálogo/Modais:</strong> Polegar (Subir/Descer) · V (Selecionar) · Palma (Voltar) · Indicador (Trocar aba)
            </p>
          </div>
        </div>
      )}
    </section>
  );
};

const DURATION_OPTIONS: { label: string; value: number | null }[] = [
  { label: '5 min', value: 300 },
  { label: '8 min', value: 480 },
  { label: '10 min', value: 600 },
  { label: '15 min', value: 900 },
  { label: 'Sem limite', value: null },
];

const ACTIVE_OPTIONS: { label: string; value: number | null }[] = [
  { label: '1', value: 1 },
  { label: '2', value: 2 },
  { label: '3', value: 3 },
  { label: '5', value: 5 },
  { label: 'Sem limite', value: null },
];

const REPEAT_OPTIONS: { label: string; value: number | null }[] = [
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '60 min', value: 60 },
  { label: 'Sem limite', value: null },
];

/** Host-only configuration for guest request limits (Host remains unblocked) (#144). */
export function GuestLimitsPanel({
  limits,
  onUpdate,
}: {
  limits: GuestLimitsConfig;
  onUpdate: (patch: GuestLimitsPatch) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);

  const applyPatch = async (patch: GuestLimitsPatch) => {
    if (busy) return;
    setBusy(true);
    try {
      await onUpdate(patch);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4" data-testid="guest-limits-panel">
      <div>
        <h3 className="font-semibold">Limites para convidados</h3>
        <p className="text-xs text-zinc-400">
          Evita compilações longas, excesso de pedidos por pessoa e músicas repetidas. O modo Host continua sem bloqueio.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-zinc-300">Duração máxima por faixa</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Duração máxima por faixa para convidados">
          {DURATION_OPTIONS.map((opt) => {
            const active = limits.maxDurationSec === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() => void applyPatch({ maxDurationSec: opt.value })}
                className={`min-h-11 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  active
                    ? 'border-white bg-white text-zinc-900'
                    : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-zinc-300">Máximo de pedidos ativos por convidado</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Máximo de pedidos ativos por convidado">
          {ACTIVE_OPTIONS.map((opt) => {
            const active = limits.maxActivePerGuest === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() => void applyPatch({ maxActivePerGuest: opt.value })}
                className={`min-h-11 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  active
                    ? 'border-white bg-white text-zinc-900'
                    : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-zinc-300">Bloquear música repetida nos últimos</span>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Tempo de bloqueio para música repetida">
          {REPEAT_OPTIONS.map((opt) => {
            const active = limits.repeatCooldownMin === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                disabled={busy}
                aria-pressed={active}
                onClick={() => void applyPatch({ repeatCooldownMin: opt.value })}
                className={`min-h-11 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  active
                    ? 'border-white bg-white text-zinc-900'
                    : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
