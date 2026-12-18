import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import {
  type CatalogRoute,
  type CatalogTab,
  type DiscoverSimilarRequest,
  type EditableTrack,
  editableFromResult,
  formatAlbumCount,
  formatAlbumMeta,
  formatTrackCount,
  getCategoryTheme,
  type PlaylistPickerTrack,
  playlistTrackFromResult,
  splitUncategorizedTracks,
} from '../lib/catalog';
import { formatUserError } from '../lib/errors';
import { formatTime, splitDisplayTrackTitle } from '../lib/format';
import { applyKaraokeFilter } from '../lib/karaoke';
import type { GuestLimitBlock } from '../lib/guestLimits';
import type {
  CatalogAlbum,
  CatalogArtist,
  CatalogArtistDetail,
  CatalogCategory,
  CatalogSubcategory,
  CoverReviewRequest,
  ExplicitFilterConfig,
  PlaylistDetail,
  PlaylistSummary,
  SearchResult,
} from '../lib/types';
import { coverReviewMessage } from '../lib/coverReview';
import { formatPlaylistOfflineProgress } from '../lib/playlistImport';
import { matchTargetFromResult, type TrackMatchTarget } from '../lib/trackMatch';
import { Cover } from './Cover';
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DiscIcon,
  DownloadIcon,
  EditIcon,
  ImageIcon,
  LibraryIcon,
  LockIcon,
  MicIcon,
  MoreHorizontalIcon,
  MusicNoteIcon,
  PlayIcon,
  ShuffleIcon,
  SkipIcon,
  SparkleIcon,
  TrashIcon,
  VideoIcon,
} from './Icons';
import { PlaylistDownloadControls, PlaylistOfflineProgress } from './PlaylistDownloadControls';
import { type ImportPlaylistHandler, PlaylistImportForm } from './PlaylistImportForm';
import { ExplicitBadge } from './ExplicitBadge';
import {
  filterResultsByExplicit,
  GuestExplicitBanner,
  HostExplicitFilterBar,
  type HostExplicitFilter,
} from './ExplicitFilterBanner';
import { SourceBadge } from './SourceBadge';

const SUB_TABS: { id: CatalogTab; label: string }[] = [
  { id: 'categories', label: 'Categorias' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Álbuns' },
  { id: 'artists', label: 'Artistas' },
  { id: 'all', label: 'Todas' },
];

export type { DiscoverSimilarRequest };

interface Props {
  tab: CatalogTab;
  onTabChange: (tab: CatalogTab) => void;
  history: CatalogRoute[];
  onHistoryChange: (next: CatalogRoute[]) => void;
  filterQuery?: string;
  onClearFilter?: () => void;
  karaoke?: boolean;
  reloadKey: number;
  addingKey: string | null;
  addingNextKey?: string | null;
  onAdd: (result: SearchResult) => void;
  getBlockReason?: (result: SearchResult) => GuestLimitBlock | null;
  onPlayNext?: (result: SearchResult) => void;
  onAddAlbum?: (results: SearchResult[], albumName: string) => Promise<void>;
  onAddPlaylist?: (playlist: PlaylistSummary, shuffle: boolean) => Promise<void>;
  onAddToPlaylist?: (track: PlaylistPickerTrack) => void;
  onDiscoverSimilar?: (req: DiscoverSimilarRequest) => void;
  onImportPlaylist?: ImportPlaylistHandler;
  importingPlaylist?: boolean;
  /** Download queue signal (#101): refreshes offline progress of the open playlist. */
  downloadQueueVersion?: number;
  canEditMetadata: boolean;
  canEnqueueAlbum?: boolean;
  onEditTrack: (track: EditableTrack) => void;
  onMatchTrack?: (track: TrackMatchTarget) => void;
  onDeleteTracks?: (trackIds: string[], label?: string) => void;
  onCategoriesLoaded?: (categories: CatalogCategory[]) => void;
  onPlaylistsLoaded?: (playlists: PlaylistSummary[]) => void;
  onPlaylistsChanged?: () => void;
  onToast?: (message: string, error?: boolean) => void;
  explicitFilter?: ExplicitFilterConfig | null;
  hideExplicitLocal?: boolean;
  onToggleHideExplicitLocal?: (hide: boolean) => void;
  hostExplicitFilter?: HostExplicitFilter;
  onHostExplicitFilterChange?: (next: HostExplicitFilter) => void;
}

export function CatalogBrowser({
  tab,
  onTabChange,
  history,
  onHistoryChange,
  filterQuery = '',
  onClearFilter,
  karaoke = false,
  reloadKey,
  addingKey,
  addingNextKey = null,
  onAdd,
  getBlockReason,
  onPlayNext,
  onAddAlbum,
  onAddPlaylist,
  onAddToPlaylist,
  onDiscoverSimilar,
  onImportPlaylist,
  downloadQueueVersion = 0,
  canEditMetadata,
  canEnqueueAlbum = false,
  onEditTrack,
  onMatchTrack,
  onDeleteTracks,
  onCategoriesLoaded,
  onPlaylistsLoaded,
  onPlaylistsChanged,
  onToast,
  explicitFilter,
  hideExplicitLocal = false,
  onToggleHideExplicitLocal,
  hostExplicitFilter = 'all',
  onHostExplicitFilterChange,
}: Props) {
  const route = history[history.length - 1] ?? { kind: 'root' };
  const normalizedFilter = filterQuery.trim().toLowerCase();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingAlbum, setAddingAlbum] = useState(false);
  const [addingPlaylistMode, setAddingPlaylistMode] = useState<'order' | 'shuffle' | null>(null);
  const [creatingPlaylistOpen, setCreatingPlaylistOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [importingPlaylistOpen, setImportingPlaylistOpen] = useState(false);
  const [playlistBusy, setPlaylistBusy] = useState(false);
  const [editingPlaylistOpen, setEditingPlaylistOpen] = useState(false);
  const [editPlaylistName, setEditPlaylistName] = useState('');
  const [editPlaylistDesc, setEditPlaylistDesc] = useState('');
  const [confirmDeletePlaylist, setConfirmDeletePlaylist] = useState(false);
  const [removingTrackId, setRemovingTrackId] = useState<string | null>(null);

  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [uncategorized, setUncategorized] = useState<{ count: number; cover: string | null; tracks: SearchResult[] }>({
    count: 0,
    cover: null,
    tracks: [],
  });
  const [albums, setAlbums] = useState<CatalogAlbum[]>([]);
  const [artists, setArtists] = useState<CatalogArtist[]>([]);
  const [allTracks, setAllTracks] = useState<SearchResult[]>([]);
  const [detailTracks, setDetailTracks] = useState<SearchResult[]>([]);
  const [detailSubcategories, setDetailSubcategories] = useState<CatalogSubcategory[]>([]);
  const [artistDetail, setArtistDetail] = useState<CatalogArtistDetail | null>(null);
  const [playlistDetail, setPlaylistDetail] = useState<PlaylistDetail | null>(null);
  const prevCategoryKeyRef = useRef<string | null>(null);

  const pushRoute = (next: CatalogRoute) => onHistoryChange([...history, next]);
  const replaceTopRoute = (next: CatalogRoute) => {
    if (history.length <= 1) onHistoryChange([next]);
    else onHistoryChange([...history.slice(0, -1), next]);
  };
  const goBack = () => {
    if (history.length > 1) onHistoryChange(history.slice(0, -1));
    else onHistoryChange([{ kind: 'root' }]);
  };

  const [localReloadKey, setLocalReloadKey] = useState(0);

  useEffect(() => {
    const categoryKey = route.kind === 'category' ? (route.uncategorized ? '__uncategorized__' : route.name) : null;
    if (prevCategoryKeyRef.current !== categoryKey) {
      prevCategoryKeyRef.current = categoryKey;
      setDetailSubcategories([]);
      if (route.kind === 'category') setDetailTracks([]);
    }
    if (route.kind === 'root' && (tab === 'albums' || tab === 'all')) return;

    const controller = new AbortController();
    const { signal } = controller;

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        if (route.kind === 'category') {
          if (route.uncategorized) {
            const lib = await api.library('', signal);
            setDetailSubcategories([]);
            setDetailTracks(splitUncategorizedTracks(lib.results).tracks);
          } else {
            const res = await api.catalogCategoryTracks(route.name, route.subgenre ?? null, signal);
            setDetailSubcategories(res.subcategories ?? []);
            setDetailTracks(res.tracks);
          }
          return;
        }

        if (route.kind === 'album') {
          const res = await api.catalogAlbumTracks(route.name, route.artist, signal);
          setDetailTracks(res.tracks);
          return;
        }

        if (route.kind === 'artist') {
          setArtistDetail(null);
          const res = await api.catalogArtist(route.name, signal);
          setArtistDetail(res);
          return;
        }

        if (route.kind === 'playlist') {
          setPlaylistDetail(null);
          setEditingPlaylistOpen(false);
          setConfirmDeletePlaylist(false);
          const res = await api.playlist(route.id, signal);
          setPlaylistDetail(res);
          return;
        }

        // Root sub-tabs with local filtering
        if (tab === 'categories') {
          const [catRes, libRes] = await Promise.all([api.catalogCategories(signal), api.library('', signal)]);
          const uncat = splitUncategorizedTracks(libRes.results);
          setCategories(catRes.categories);
          setUncategorized({ count: uncat.tracks.length, cover: uncat.cover, tracks: uncat.tracks });
          onCategoriesLoaded?.(catRes.categories);
        } else if (tab === 'playlists') {
          const res = await api.playlists(undefined, signal);
          setPlaylists(res.playlists);
          onPlaylistsLoaded?.(res.playlists);
        } else if (tab === 'artists') {
          const res = await api.catalogArtists(signal);
          setArtists(res.artists);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(formatUserError(err, 'Não foi possível carregar o acervo.'));
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void load();
    return () => controller.abort();
  }, [route, tab, reloadKey, localReloadKey]);

  useEffect(() => {
    if (route.kind !== 'root' || (tab !== 'albums' && tab !== 'all')) return;
    const controller = new AbortController();
    const { signal } = controller;

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        if (tab === 'albums') {
          const res = await api.catalogAlbums({ q: filterQuery }, signal);
          setAlbums(res.albums);
        } else {
          const q = karaoke ? applyKaraokeFilter(filterQuery, true) : filterQuery;
          const res = await api.library(q, signal);
          setAllTracks(res.results);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(formatUserError(err, 'Não foi possível carregar o acervo.'));
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void load();
    return () => controller.abort();
  }, [route.kind, tab, filterQuery, karaoke, reloadKey, localReloadKey]);

  const filterTracksLocally = (items: SearchResult[]) => {
    if (!normalizedFilter) return items;
    return items.filter((item) =>
      [item.title, item.artist, item.album ?? '', item.genre ?? '', item.subgenre ?? ''].some((v) =>
        v.toLowerCase().includes(normalizedFilter),
      ),
    );
  };

  const handleCreatePlaylist = async (e: FormEvent) => {
    e.preventDefault();
    const name = newPlaylistName.trim();
    if (!name) {
      onToast?.('Informe o nome da playlist', true);
      return;
    }
    setPlaylistBusy(true);
    try {
      const created = await api.createPlaylist({ name, description: newPlaylistDesc.trim() || null });
      setNewPlaylistName('');
      setNewPlaylistDesc('');
      setCreatingPlaylistOpen(false);
      onToast?.(`Playlist "${created.name}" criada`);
      onPlaylistsChanged?.();
      pushRoute({ kind: 'playlist', id: created.id, name: created.name });
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setPlaylistBusy(false);
    }
  };

  // Silent refresh of the open playlist (offline progress / download priority, #101).
  const openPlaylistId = route.kind === 'playlist' ? route.id : null;
  const refreshPlaylistDetail = useCallback(async () => {
    if (!openPlaylistId) return;
    try {
      const res = await api.playlist(openPlaylistId);
      setPlaylistDetail((prev) => (prev && prev.id === res.id ? res : prev));
    } catch {
      // Keep the current view; the next signal retries.
    }
  }, [openPlaylistId]);
  const hasPendingInDetail = (playlistDetail?.pendingCount ?? 0) > 0;
  useEffect(() => {
    if (downloadQueueVersion === 0 || !hasPendingInDetail) return;
    const timer = setTimeout(() => void refreshPlaylistDetail(), 1500);
    return () => clearTimeout(timer);
  }, [downloadQueueVersion, hasPendingInDetail, refreshPlaylistDetail]);

  const [reviewingCovers, setReviewingCovers] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>([]);
  const [openTrackMenuKey, setOpenTrackMenuKey] = useState<string | null>(null);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedTrackIds([]);
    setOpenTrackMenuKey(null);
  }, [route, tab, reloadKey]);

  const toggleTrackSelected = (trackId: string) => {
    setSelectedTrackIds((prev) => (prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]));
  };

  const handleReviewScopedCovers = async (payload: CoverReviewRequest, scopeLabel: string) => {
    setReviewingCovers(true);
    try {
      const result = await api.reviewCovers(payload);
      onToast?.(coverReviewMessage(result, scopeLabel));
      if (result.updated > 0 || (result.downloaded ?? 0) > 0) {
        setLocalReloadKey((n) => n + 1);
        onPlaylistsChanged?.();
      }
      if (payload.scope === 'tracks') {
        setSelectionMode(false);
        setSelectedTrackIds([]);
      }
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setReviewingCovers(false);
    }
  };

  const handleReviewPlaylistCovers = async () => {
    if (!playlistDetail) return;
    setReviewingCovers(true);
    try {
      const result = await api.reviewPlaylistCovers(playlistDetail.id, { force: true });
      onToast?.(coverReviewMessage(result, `em "${playlistDetail.name}"`));
      if (result.updated > 0 || (result.downloaded ?? 0) > 0) {
        await refreshPlaylistDetail();
        onPlaylistsChanged?.();
      }
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setReviewingCovers(false);
    }
  };

  const renderSelectionToolbar = (visibleItems: SearchResult[]) => {
    if (!canEditMetadata) return null;
    const selectableIds = visibleItems.map((t) => t.trackId).filter((id): id is string => Boolean(id));
    if (selectableIds.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSelectionMode((prev) => {
                if (prev) setSelectedTrackIds([]);
                return !prev;
              });
            }}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition ${
              selectionMode
                ? 'border-accent bg-accent/25 text-white'
                : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>{selectionMode ? 'Sair da seleção' : 'Selecionar'}</span>
          </button>
          {selectionMode && (
            <>
              <button
                type="button"
                onClick={() => setSelectedTrackIds(selectableIds)}
                className="inline-flex min-h-11 items-center rounded-lg bg-white/10 px-2.5 py-1.5 font-medium text-zinc-200 hover:bg-white/20"
              >
                Selecionar todas ({selectableIds.length})
              </button>
              {selectedTrackIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedTrackIds([])}
                  className="inline-flex min-h-11 items-center rounded-lg bg-white/5 px-2.5 py-1.5 font-medium text-zinc-300 hover:bg-white/15"
                >
                  Limpar
                </button>
              )}
            </>
          )}
        </div>
        {selectionMode && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={reviewingCovers || selectedTrackIds.length === 0}
              onClick={() =>
                void handleReviewScopedCovers(
                  { scope: 'tracks', trackIds: selectedTrackIds, force: true },
                  `nas ${selectedTrackIds.length} selecionadas`,
                )
              }
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
            >
              <ImageIcon className="h-3.5 w-3.5" />
              <span>
                {reviewingCovers
                  ? 'Baixando capas…'
                  : `Revisar capas (${selectedTrackIds.length})`}
              </span>
            </button>
            {onDeleteTracks && (
              <button
                type="button"
                disabled={selectedTrackIds.length === 0}
                onClick={() => onDeleteTracks(selectedTrackIds)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>Excluir selecionadas ({selectedTrackIds.length})</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const handleSavePlaylistEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!playlistDetail) return;
    const name = editPlaylistName.trim();
    if (!name) {
      onToast?.('Informe o nome da playlist', true);
      return;
    }
    setPlaylistBusy(true);
    try {
      const updated = await api.updatePlaylist(playlistDetail.id, {
        name,
        description: editPlaylistDesc.trim() || null,
      });
      setPlaylistDetail((prev) => (prev ? { ...prev, ...updated } : prev));
      setEditingPlaylistOpen(false);
      onToast?.(`Playlist "${updated.name}" atualizada`);
      onPlaylistsChanged?.();
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setPlaylistBusy(false);
    }
  };

  const handleDeletePlaylist = async () => {
    if (!playlistDetail) return;
    setPlaylistBusy(true);
    try {
      await api.deletePlaylist(playlistDetail.id);
      onToast?.(`Playlist "${playlistDetail.name}" excluída`);
      setConfirmDeletePlaylist(false);
      onPlaylistsChanged?.();
      goBack();
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setPlaylistBusy(false);
    }
  };

  const handleRemoveFromPlaylist = async (playlistId: string, result: SearchResult) => {
    if (!result.trackId) return;
    setRemovingTrackId(result.trackId);
    try {
      await api.removeTrackFromPlaylist(playlistId, result.trackId);
      setPlaylistDetail((prev) => {
        if (!prev || prev.id !== playlistId) return prev;
        const nextTracks = prev.tracks.filter((t) => t.trackId !== result.trackId);
        return {
          ...prev,
          trackCount: nextTracks.length,
          cover: nextTracks.find((t) => Boolean(t.thumbnail))?.thumbnail ?? null,
          tracks: nextTracks,
        };
      });
      onToast?.(`"${result.title}" removida da playlist`);
      onPlaylistsChanged?.();
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setRemovingTrackId(null);
    }
  };

  const filterExplicitItems = (items: SearchResult[]) =>
    filterResultsByExplicit(items, {
      isHost: canEditMetadata,
      explicitFilter,
      hideExplicitLocal,
      hostExplicitFilter,
    });

  const renderExplicitControls = (hiddenCount: number) =>
    canEditMetadata ? (
      onHostExplicitFilterChange ? (
        <HostExplicitFilterBar value={hostExplicitFilter} onChange={onHostExplicitFilterChange} />
      ) : null
    ) : onToggleHideExplicitLocal ? (
      <GuestExplicitBanner
        explicitFilter={explicitFilter}
        hideExplicitLocal={hideExplicitLocal}
        onToggleHideLocal={onToggleHideExplicitLocal}
        hiddenCount={hiddenCount}
      />
    ) : null;

  const renderTrackRow = (result: SearchResult, index?: number, showTrackNumber = false, removePlaylistId?: string) => {
    const key = `${result.source}:${result.sourceId}`;
    const editable = canEditMetadata ? editableFromResult(result) : null;
    const block = getBlockReason?.(result) ?? null;
    const matchTarget = canEditMetadata && onMatchTrack ? matchTargetFromResult(result) : null;
    const playlistTrack = canEditMetadata && onAddToPlaylist ? playlistTrackFromResult(result) : null;
    const orderNum = showTrackNumber
      ? removePlaylistId
        ? index != null
          ? index + 1
          : null
        : (result.trackNumber ?? (index != null ? index + 1 : null))
      : null;

    const busy = addingKey === key || addingNextKey === key;
    const display = splitDisplayTrackTitle(result.title, result.artist);
    const explicitBlocked = block?.reason === 'explicit_blocked';

    return (
      <li
        key={key}
        className={`${
          canEditMetadata
            ? 'flex flex-col gap-2 border-b border-[color:var(--jk-hairline)] px-1 py-2.5 transition hover:bg-white/[0.03] sm:flex-row sm:items-center sm:gap-3'
            : 'flex items-center gap-2.5 border-b border-[color:var(--jk-hairline)] px-1 py-2.5 transition hover:bg-white/[0.03] sm:gap-3'
        }${explicitBlocked ? ' opacity-60' : ''}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
          {selectionMode && canEditMetadata && result.trackId && (
            <label className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label={`Selecionar ${display.title}`}
                checked={selectedTrackIds.includes(result.trackId)}
                onChange={() => toggleTrackSelected(result.trackId!)}
                className="h-4 w-4 rounded border-white/25 accent-accent"
              />
            </label>
          )}
          {showTrackNumber ? (
            <span className="w-6 shrink-0 text-right text-xs font-semibold tabular-nums text-zinc-400">
              {orderNum ?? '—'}
            </span>
          ) : (
            <Cover src={result.thumbnail} alt={display.title} className="h-12 w-12 shrink-0 rounded-lg" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {result.explicit && (
                <ExplicitBadge variant={explicitBlocked ? 'blocked' : 'default'} size="xs" />
              )}
              <p className="line-clamp-2 font-medium leading-snug">{display.title}</p>
            </div>
            <p className="truncate text-xs text-zinc-400">
              {display.artist || '—'}
              {!showTrackNumber && result.album ? ` · ${result.album}` : ''}
              {' · '}
              {formatTime(result.durationSec)}
            </p>
            {explicitBlocked && (
              <p className="mt-0.5 text-[11px] font-medium text-red-300/90">Bloqueada pelo Host</p>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {canEditMetadata && (
                <SourceBadge source={result.source} cached={result.cached} unavailable={result.playable === false} />
              )}
              {result.genre && (
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                  {result.genre}
                </span>
              )}
              {canEditMetadata && result.subgenre && (
                <span className="rounded-full border border-accent/30 bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-purple-200">
                  {result.subgenre}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {canEditMetadata && onPlayNext && (
            <button
              type="button"
              onClick={() => onPlayNext(result)}
              disabled={busy}
              title="Tocar a seguir"
              aria-label={`Tocar a seguir ${display.title}`}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-amber-300/35 bg-amber-400/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/25 disabled:opacity-50"
            >
              {addingNextKey === key ? (
                '…'
              ) : (
                <>
                  <SkipIcon className="h-3.5 w-3.5" />
                  <span>A seguir</span>
                </>
              )}
            </button>
          )}
          {explicitBlocked ? (
            <button
              type="button"
              disabled
              title={block.title}
              aria-label={`${display.title} bloqueada pelo Host`}
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-not-allowed items-center justify-center rounded-xl border border-red-400/25 bg-red-500/10 text-red-300/80"
            >
              <LockIcon className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onAdd(result)}
              disabled={busy || Boolean(block)}
              title={block?.title}
              aria-label={block ? `${display.title} indisponível: ${block.title}` : undefined}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-white px-3.5 py-2 text-sm font-semibold text-zinc-900 transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-400"
            >
              {addingKey === key ? '…' : block ? block.buttonLabel : '+ Fila'}
            </button>
          )}
          {canEditMetadata &&
            (editable ||
              (matchTarget && onMatchTrack) ||
              (playlistTrack && !removePlaylistId) ||
              (removePlaylistId && result.trackId) ||
              (onDeleteTracks && result.trackId)) && (
              <div className="relative">
                <button
                  type="button"
                  aria-label={`Mais ações para ${display.title}`}
                  aria-haspopup="menu"
                  aria-expanded={openTrackMenuKey === key}
                  onClick={() => setOpenTrackMenuKey((cur) => (cur === key ? null : key))}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-200 transition hover:bg-white/15 hover:text-white"
                >
                  <MoreHorizontalIcon className="h-4 w-4" />
                </button>
                {openTrackMenuKey === key && (
                  <div
                    role="menu"
                    aria-label={`Ações de ${display.title}`}
                    className="absolute right-0 top-12 z-30 flex min-w-48 flex-col gap-1 rounded-xl border border-white/15 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur"
                  >
                    {editable && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={`Editar metadados de ${display.title}`}
                        onClick={() => {
                          setOpenTrackMenuKey(null);
                          onEditTrack(editable);
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                      >
                        <EditIcon className="h-4 w-4 text-zinc-300" />
                        <span>Editar metadados</span>
                      </button>
                    )}
                    {matchTarget && onMatchTrack && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={`Corrigir / Casar ${display.title}`}
                        onClick={() => {
                          setOpenTrackMenuKey(null);
                          onMatchTrack(matchTarget);
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                      >
                        <VideoIcon className="h-4 w-4 text-zinc-300" />
                        <span>Corrigir / Casar</span>
                      </button>
                    )}
                    {playlistTrack && !removePlaylistId && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={`Adicionar ${display.title} à playlist`}
                        onClick={() => {
                          setOpenTrackMenuKey(null);
                          onAddToPlaylist?.(playlistTrack);
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                      >
                        <PlayIcon className="h-4 w-4 text-zinc-300" />
                        <span>+ Playlist</span>
                      </button>
                    )}
                    {removePlaylistId && result.trackId && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={removingTrackId === result.trackId}
                        aria-label={`Remover ${display.title} da playlist`}
                        onClick={() => {
                          setOpenTrackMenuKey(null);
                          void handleRemoveFromPlaylist(removePlaylistId, result);
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-red-200 hover:bg-red-500/15 disabled:opacity-50"
                      >
                        <CloseIcon className="h-4 w-4 text-red-300" />
                        <span>{removingTrackId === result.trackId ? 'Removendo…' : 'Remover da playlist'}</span>
                      </button>
                    )}
                    {onDeleteTracks && result.trackId && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={`Excluir ${display.title} do acervo`}
                        onClick={() => {
                          setOpenTrackMenuKey(null);
                          onDeleteTracks([result.trackId!], display.title);
                        }}
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-200 hover:bg-red-500/15"
                      >
                        <TrashIcon className="h-4 w-4 text-red-400" />
                        <span>Excluir do acervo</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
        </div>
      </li>
    );
  };

  const renderBreadcrumb = (title: string, trail: string) => (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          data-kiosk-default={route.kind !== 'root' ? 'true' : undefined}
          onClick={goBack}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          <span>Voltar</span>
        </button>
        <div className="min-w-0">
          <p className="truncate text-[11px] uppercase tracking-wider text-zinc-400">{trail}</p>
          <h3 className="truncate text-base font-bold">{title}</h3>
        </div>
      </div>
    </div>
  );

  const visibleCategories = normalizedFilter
    ? categories.filter((c) => c.name.toLowerCase().includes(normalizedFilter))
    : categories;
  const visiblePlaylists = normalizedFilter
    ? playlists.filter(
        (p) =>
          p.name.toLowerCase().includes(normalizedFilter) ||
          (p.description?.toLowerCase().includes(normalizedFilter) ?? false),
      )
    : playlists;
  const showUncategorized =
    uncategorized.count > 0 && (!normalizedFilter || 'sem categoria'.includes(normalizedFilter));

  const visibleArtists = normalizedFilter
    ? artists.filter((a) => a.name.toLowerCase().includes(normalizedFilter))
    : artists;

  const activeAlbumSummary =
    route.kind === 'album'
      ? albums.find(
          (a) =>
            a.name.toLowerCase() === route.name.toLowerCase() &&
            (!route.artist || a.artist.toLowerCase() === route.artist.toLowerCase()),
        ) ??
        artistDetail?.albums.find(
          (a) =>
            a.name.toLowerCase() === route.name.toLowerCase() &&
            (!route.artist || a.artist.toLowerCase() === route.artist.toLowerCase()),
        )
      : undefined;

  return (
    <div className="flex flex-col gap-3">
      {/* Sub-navegação rápida do catálogo */}
      <div
        role="tablist"
        aria-label="Navegação do acervo"
        className="grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-white/5 p-1 sm:grid-cols-5"
      >
        {SUB_TABS.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-kiosk-default={route.kind === 'root' && active ? 'true' : undefined}
              onClick={() => {
                onTabChange(item.id);
                onHistoryChange([{ kind: 'root' }]);
              }}
              className={`inline-flex min-h-11 items-center justify-center truncate rounded-lg px-2 py-2 text-xs font-semibold transition ${
                active ? 'bg-accent text-white shadow' : 'text-zinc-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {normalizedFilter && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-accent/25 bg-accent/10 px-3 py-1.5 text-xs text-purple-100">
          <span className="truncate">
            Filtrando por <strong>“{filterQuery.trim()}”</strong>
          </span>
          {onClearFilter && (
            <button
              type="button"
              onClick={onClearFilter}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold hover:bg-white/20"
            >
              <span>Limpar</span>
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-200">{error}</p>}

      {route.kind === 'category' ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {renderBreadcrumb(
              route.uncategorized ? 'Sem Categoria' : route.subgenre ? `${route.name} · ${route.subgenre}` : route.name,
              'Acervo · Categorias',
            )}
            <div className="flex flex-wrap items-center gap-2">
              {canEditMetadata && detailTracks.length > 0 && (
                <button
                  type="button"
                  disabled={reviewingCovers}
                  onClick={() => {
                    if (route.uncategorized) {
                      const ids = detailTracks.map((t) => t.trackId).filter((id): id is string => Boolean(id));
                      if (ids.length > 0) {
                        void handleReviewScopedCovers(
                          { scope: 'tracks', trackIds: ids, force: true },
                          'em "Sem Categoria"',
                        );
                      }
                    } else {
                      const label = route.subgenre ? `${route.name} · ${route.subgenre}` : route.name;
                      void handleReviewScopedCovers(
                        { scope: 'category', category: route.name, subgenre: route.subgenre ?? null, force: true },
                        `na categoria "${label}"`,
                      );
                    }
                  }}
                  title="Busca e baixa localmente as capas oficiais de todas as músicas desta categoria"
                  className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>{reviewingCovers ? 'Baixando capas…' : 'Revisar e baixar capas'}</span>
                </button>
              )}
              {!route.uncategorized && canEditMetadata && onDiscoverSimilar && (
                <button
                  type="button"
                  onClick={() =>
                    onDiscoverSimilar({
                      mode: 'category',
                      category: route.name,
                      subgenre: route.subgenre ?? null,
                      label: route.subgenre ? `${route.name} · ${route.subgenre}` : route.name,
                    })
                  }
                  className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/20 px-3 py-2 text-xs font-semibold text-purple-100 transition hover:bg-accent/30"
                >
                  <SparkleIcon className="h-3.5 w-3.5 text-purple-300" />
                  <span>Popular semelhantes</span>
                </button>
              )}
            </div>
          </div>
          {!route.uncategorized && detailSubcategories.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por subcategoria">
              <button
                type="button"
                aria-pressed={!route.subgenre}
                onClick={() => replaceTopRoute({ kind: 'category', name: route.name, subgenre: null })}
                className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
                  !route.subgenre
                    ? 'border-accent bg-accent text-white shadow-sm'
                    : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
                }`}
              >
                Todas
              </button>
              {detailSubcategories.map((sub) => {
                const active = route.subgenre?.toLowerCase() === sub.name.toLowerCase();
                return (
                  <button
                    key={sub.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      replaceTopRoute({
                        kind: 'category',
                        name: route.name,
                        subgenre: active ? null : sub.name,
                      })
                    }
                    className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
                      active
                        ? 'border-accent bg-accent text-white shadow-sm'
                        : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    {sub.name} ({sub.trackCount})
                  </button>
                );
              })}
            </div>
          )}
          {loading ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando músicas…</p>
          ) : (
            (() => {
              const filtered = filterTracksLocally(detailTracks);
              if (filtered.length === 0) {
                return (
                  <div className="glass flex flex-col items-center gap-2 px-5 py-8 text-center">
                    <p className="font-semibold">Nenhuma música encontrada nesta categoria</p>
                    <button
                      type="button"
                      onClick={goBack}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold hover:bg-white/20"
                    >
                      <ArrowLeftIcon className="h-3.5 w-3.5" />
                      <span>Voltar às categorias</span>
                    </button>
                  </div>
                );
              }
              const { visible, hiddenExplicitCount } = filterExplicitItems(filtered);
              return (
                <>
                  {renderExplicitControls(hiddenExplicitCount)}
                  {renderSelectionToolbar(visible)}
                  <ul className="flex flex-col gap-2">
                    {visible.map((item, idx) => renderTrackRow(item, idx, false))}
                  </ul>
                </>
              );
            })()
          )}
        </div>
      ) : route.kind === 'album' ? (
        <div className="flex flex-col gap-3">
          {renderBreadcrumb(route.name, 'Acervo · Álbum')}
          {loading ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando faixas do álbum…</p>
          ) : (
            (() => {
              const first = detailTracks[0];
              const albumCover = activeAlbumSummary?.cover ?? first?.thumbnail ?? null;
              const albumArtist = route.artist || activeAlbumSummary?.artist || first?.artist || '';
              const albumGenre = activeAlbumSummary?.genre ?? first?.genre ?? null;
              const albumYear = activeAlbumSummary?.year ?? first?.year ?? null;
              const totalSec =
                activeAlbumSummary?.totalDurationSec ??
                detailTracks.reduce((sum, t) => sum + (t.durationSec ?? 0), 0);

              return (
                <>
                  <div className="glass flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <Cover src={albumCover} alt={route.name} className="h-20 w-20 shrink-0 rounded-2xl shadow-lg sm:h-24 sm:w-24" />
                      <div className="min-w-0 flex-1">
                        <h4 className="line-clamp-2 text-lg font-bold leading-tight">{route.name}</h4>
                        {albumArtist ? (
                          <button
                            type="button"
                            onClick={() => pushRoute({ kind: 'artist', name: albumArtist })}
                            className="mt-0.5 inline-flex min-h-11 max-w-full items-center truncate text-left text-sm font-medium text-accent-2 hover:underline"
                          >
                            {albumArtist}
                          </button>
                        ) : (
                          <p className="mt-0.5 text-sm text-zinc-400">Artista desconhecido</p>
                        )}
                        <p className="mt-1 text-xs text-zinc-400">
                          {[
                            albumGenre,
                            albumYear ? String(albumYear) : null,
                            formatTrackCount(detailTracks.length),
                            totalSec > 0 ? formatTime(totalSec) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {canEditMetadata && detailTracks.length > 0 && (
                        <button
                          type="button"
                          disabled={reviewingCovers}
                          onClick={() =>
                            void handleReviewScopedCovers(
                              { scope: 'album', album: route.name, artist: albumArtist || undefined, force: true },
                              `no álbum "${route.name}"`,
                            )
                          }
                          title="Busca e baixa localmente as capas oficiais deste álbum"
                          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          <span>{reviewingCovers ? 'Baixando capas…' : 'Revisar capas'}</span>
                        </button>
                      )}
                      {canEnqueueAlbum && onAddAlbum && detailTracks.length > 1 && (
                        <button
                          type="button"
                          disabled={addingAlbum}
                          onClick={async () => {
                            setAddingAlbum(true);
                            try {
                              await onAddAlbum(detailTracks, route.name);
                            } finally {
                              setAddingAlbum(false);
                            }
                          }}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50 sm:text-sm"
                        >
                          {addingAlbum ? 'Enfileirando…' : `+ Álbum na fila (${detailTracks.length})`}
                        </button>
                      )}
                    </div>
                  </div>

                  {detailTracks.length === 0 ? (
                    <p className="py-8 text-center text-sm text-zinc-400">Nenhuma faixa encontrada neste álbum.</p>
                  ) : (
                    (() => {
                      const { visible, hiddenExplicitCount } = filterExplicitItems(filterTracksLocally(detailTracks));
                      return (
                        <div className="flex flex-col gap-2">
                          {renderExplicitControls(hiddenExplicitCount)}
                          <ol className="flex flex-col gap-2">
                            {visible.map((item, idx) => renderTrackRow(item, idx, true))}
                          </ol>
                        </div>
                      );
                    })()
                  )}
                </>
              );
            })()
          )}
        </div>
      ) : route.kind === 'artist' ? (
        <div className="flex flex-col gap-4">
          {renderBreadcrumb(route.name, 'Acervo · Artista')}
          {loading ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando artista…</p>
          ) : !artistDetail ? (
            <div className="glass flex flex-col items-center gap-2 px-5 py-8 text-center">
              <p className="font-semibold">Artista não encontrado</p>
              <button
                type="button"
                onClick={goBack}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold hover:bg-white/20"
              >
                <ArrowLeftIcon className="h-3.5 w-3.5" />
                <span>Voltar</span>
              </button>
            </div>
          ) : (
            <>
              <div className="glass flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Cover src={artistDetail.cover} alt={artistDetail.name} className="h-16 w-16 shrink-0 rounded-full shadow-lg sm:h-20 sm:w-20" />
                  <div className="min-w-0">
                    <h4 className="truncate text-lg font-bold">{artistDetail.name}</h4>
                    <p className="text-xs text-zinc-400">
                      {artistDetail.albumCount > 0 ? `${formatAlbumCount(artistDetail.albumCount)} · ` : ''}
                      {formatTrackCount(artistDetail.trackCount)}
                    </p>
                  </div>
                </div>
                {canEditMetadata && artistDetail.tracks.length > 0 && (
                  <button
                    type="button"
                    disabled={reviewingCovers}
                    onClick={() =>
                      void handleReviewScopedCovers(
                        { scope: 'artist', artist: artistDetail.name, force: true },
                        `de "${artistDetail.name}"`,
                      )
                    }
                    title="Busca e baixa localmente as capas oficiais das músicas deste artista"
                    className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
                  >
                    <ImageIcon className="h-3.5 w-3.5" />
                    <span>{reviewingCovers ? 'Baixando capas…' : 'Revisar e baixar capas'}</span>
                  </button>
                )}
              </div>

              {artistDetail.albums.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h5 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Álbuns</h5>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {artistDetail.albums.map((album) => (
                      <button
                        key={`${album.name}:${album.artist}`}
                        type="button"
                        onClick={() => pushRoute({ kind: 'album', name: album.name, artist: album.artist })}
                        className="group flex flex-col rounded-2xl border border-white/10 bg-white/5 p-2.5 text-left transition hover:border-white/25 hover:bg-white/10"
                      >
                        <div className="relative w-full overflow-hidden rounded-xl">
                          <Cover src={album.cover} alt={album.name} className="aspect-square w-full transition duration-300 group-hover:scale-105" />
                          {album.year && (
                            <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200 backdrop-blur-sm">
                              {album.year}
                            </span>
                          )}
                        </div>
                        <p className="mt-2 truncate text-sm font-semibold">{album.name}</p>
                        <p className="truncate text-xs text-zinc-400">{formatAlbumMeta(album)}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(() => {
                const { visible, hiddenExplicitCount } = filterExplicitItems(filterTracksLocally(artistDetail.tracks));
                return (
                  <div className="flex flex-col gap-2">
                    <h5 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Músicas</h5>
                    {renderExplicitControls(hiddenExplicitCount)}
                    <ul className="flex flex-col gap-2">
                      {visible.map((item, idx) => renderTrackRow(item, idx, false))}
                    </ul>
                  </div>
                );
              })()}
            </>
          )}
        </div>
      ) : route.kind === 'playlist' ? (
        <div className="flex flex-col gap-3">
          {renderBreadcrumb(playlistDetail?.name ?? route.name ?? 'Playlist', 'Acervo · Playlists')}
          {loading ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando playlist…</p>
          ) : !playlistDetail ? (
            <div className="glass flex flex-col items-center gap-2 px-5 py-8 text-center">
              <p className="font-semibold">Playlist não encontrada</p>
              <button
                type="button"
                onClick={goBack}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold hover:bg-white/20"
              >
                <ArrowLeftIcon className="h-3.5 w-3.5" />
                <span>Voltar às playlists</span>
              </button>
            </div>
          ) : (
            (() => {
              const totalSec = playlistDetail.tracks.reduce((sum, t) => sum + (t.durationSec ?? 0), 0);
              const indexedTracks = playlistDetail.tracks.map((item, idx) => ({ item, playlistIndex: idx }));
              const filteredSet = new Set(filterTracksLocally(playlistDetail.tracks));
              const filtered = indexedTracks.filter(({ item }) => filteredSet.has(item));
              const triggerPlaylistEnqueue = async (shuffle: boolean) => {
                if (!onAddPlaylist) return;
                setAddingPlaylistMode(shuffle ? 'shuffle' : 'order');
                try {
                  await onAddPlaylist(playlistDetail, shuffle);
                } finally {
                  setAddingPlaylistMode(null);
                }
              };

              return (
                <>
                  <div className="glass flex flex-col gap-3 p-3 sm:p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-3">
                        <Cover
                          src={playlistDetail.cover ?? playlistDetail.thumbnail}
                          alt={playlistDetail.name}
                          className="h-16 w-16 shrink-0 rounded-2xl shadow-lg sm:h-20 sm:w-20"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="truncate text-lg font-bold leading-tight">{playlistDetail.name}</h4>
                            {canEditMetadata && playlistDetail.source && <SourceBadge source={playlistDetail.source} />}
                          </div>
                          {playlistDetail.description && (
                            <p className="mt-0.5 line-clamp-2 text-xs text-zinc-300">{playlistDetail.description}</p>
                          )}
                          <p className="mt-1 text-xs text-zinc-400">
                            {formatTrackCount(playlistDetail.tracks.length)}
                            {totalSec > 0 ? ` · ${formatTime(totalSec)}` : ''}
                          </p>
                          {!canEditMetadata && <PlaylistOfflineProgress playlist={playlistDetail} className="mt-1.5" />}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {onAddPlaylist && playlistDetail.tracks.length > 0 && (
                          <>
                            <button
                              type="button"
                              disabled={addingPlaylistMode !== null}
                              onClick={() => void triggerPlaylistEnqueue(false)}
                              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
                            >
                              <PlayIcon className="h-3.5 w-3.5" />
                              <span>
                                {addingPlaylistMode === 'order'
                                  ? 'Enfileirando…'
                                  : `Enfileirar (${playlistDetail.tracks.length})`}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={addingPlaylistMode !== null}
                              onClick={() => void triggerPlaylistEnqueue(true)}
                              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
                            >
                              <ShuffleIcon className="h-3.5 w-3.5" />
                              <span>{addingPlaylistMode === 'shuffle' ? 'Embaralhando…' : 'Embaralhar'}</span>
                            </button>
                          </>
                        )}
                        {canEditMetadata && onDiscoverSimilar && (
                          <button
                            type="button"
                            onClick={() =>
                              onDiscoverSimilar({
                                mode: 'playlist',
                                playlistId: playlistDetail.id,
                                label: playlistDetail.name,
                              })
                            }
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/20 px-3.5 py-2 text-xs font-semibold text-purple-100 transition hover:bg-accent/30"
                          >
                            <SparkleIcon className="h-3.5 w-3.5 text-purple-300" />
                            <span>Popular semelhantes</span>
                          </button>
                        )}
                        {canEditMetadata && playlistDetail.tracks.length > 0 && (
                          <button
                            type="button"
                            disabled={reviewingCovers}
                            onClick={() => void handleReviewPlaylistCovers()}
                            title="Troca capas ausentes ou da playlist pela capa oficial de cada música"
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
                          >
                            <ImageIcon className="h-3.5 w-3.5" />
                            <span>{reviewingCovers ? 'Revisando capas…' : 'Revisar capas'}</span>
                          </button>
                        )}
                        {canEditMetadata && !editingPlaylistOpen && !confirmDeletePlaylist && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditPlaylistName(playlistDetail.name);
                                setEditPlaylistDesc(playlistDetail.description ?? '');
                                setEditingPlaylistOpen(true);
                              }}
                              aria-label="Editar playlist"
                              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/15"
                            >
                              <EditIcon className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePlaylist(true)}
                              aria-label="Excluir playlist"
                              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-red-400/25 bg-red-500/10 px-2.5 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/25"
                            >
                              <TrashIcon className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {canEditMetadata && editingPlaylistOpen && (
                      <form
                        onSubmit={(e) => void handleSavePlaylistEdit(e)}
                        className="flex flex-col gap-2 border-t border-white/10 pt-3"
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <input
                            value={editPlaylistName}
                            onChange={(e) => setEditPlaylistName(e.target.value)}
                            maxLength={80}
                            placeholder="Nome da playlist"
                            className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
                          />
                          <input
                            value={editPlaylistDesc}
                            onChange={(e) => setEditPlaylistDesc(e.target.value)}
                            maxLength={300}
                            placeholder="Descrição (opcional)"
                            className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={playlistBusy}
                            onClick={() => setEditingPlaylistOpen(false)}
                            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold hover:bg-white/20"
                          >
                            Cancelar
                          </button>
                          <button
                            type="submit"
                            disabled={playlistBusy}
                            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
                          >
                            {playlistBusy ? 'Salvando…' : 'Salvar'}
                          </button>
                        </div>
                      </form>
                    )}

                    {canEditMetadata && playlistDetail.tracks.length > 0 && (
                      <div className="border-t border-white/10 pt-3">
                        <PlaylistDownloadControls
                          playlist={playlistDetail}
                          onToast={onToast}
                          onChanged={() => void refreshPlaylistDetail()}
                        />
                      </div>
                    )}

                    {canEditMetadata && confirmDeletePlaylist && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-red-400/20 pt-3">
                        <span className="text-xs text-red-200">
                          Excluir a playlist <strong>{playlistDetail.name}</strong>? As músicas continuam no acervo.
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={playlistBusy}
                            onClick={() => setConfirmDeletePlaylist(false)}
                            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold hover:bg-white/20"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={playlistBusy}
                            onClick={() => void handleDeletePlaylist()}
                            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                          >
                            {playlistBusy ? 'Excluindo…' : 'Confirmar exclusão'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {filtered.length === 0 ? (
                    <div className="glass flex flex-col items-center gap-2 px-5 py-8 text-center">
                      <p className="font-semibold">
                        {playlistDetail.tracks.length === 0
                          ? 'Esta playlist ainda não tem músicas'
                          : 'Nenhuma música desta playlist combina com o filtro'}
                      </p>
                      <p className="text-xs text-zinc-400">
                        {playlistDetail.tracks.length === 0
                          ? 'Use o botão "+ Playlist" nas músicas do acervo ou na faixa tocando agora para preencher.'
                          : 'Limpe o filtro acima para ver todas as faixas.'}
                      </p>
                    </div>
                  ) : (
                    (() => {
                      const { visible, hiddenExplicitCount } = filterExplicitItems(
                        filtered.map(({ item }) => item),
                      );
                      const visibleSet = new Set(visible);
                      const visiblePairs = filtered.filter(({ item }) => visibleSet.has(item));
                      return (
                        <div className="flex flex-col gap-2">
                          {renderExplicitControls(hiddenExplicitCount)}
                          <ol className="flex flex-col gap-2">
                            {visiblePairs.map(({ item, playlistIndex }) =>
                              renderTrackRow(item, playlistIndex, true, playlistDetail.id),
                            )}
                          </ol>
                        </div>
                      );
                    })()
                  )}
                </>
              );
            })()
          )}
        </div>
      ) : tab === 'playlists' ? (
        <div className="flex flex-col gap-3">
          {(canEditMetadata || onImportPlaylist) && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-1 text-xs text-zinc-400">
                  Misture músicas em listas temáticas ou importe playlists públicas do YouTube e Spotify.
                </p>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {onImportPlaylist && (
                    <button
                      type="button"
                      onClick={() => {
                        setCreatingPlaylistOpen(false);
                        setImportingPlaylistOpen((v) => !v);
                      }}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/20"
                    >
                      {!importingPlaylistOpen && <DownloadIcon className="h-3.5 w-3.5" />}
                      <span>{importingPlaylistOpen ? 'Cancelar' : 'Importar link'}</span>
                    </button>
                  )}
                  {canEditMetadata && (
                    <button
                      type="button"
                      onClick={() => {
                        setImportingPlaylistOpen(false);
                        setCreatingPlaylistOpen((v) => !v);
                      }}
                      className="inline-flex min-h-11 items-center rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-white transition hover:brightness-110"
                    >
                      {creatingPlaylistOpen ? 'Cancelar' : '+ Nova playlist'}
                    </button>
                  )}
                </div>
              </div>
              {onImportPlaylist && importingPlaylistOpen && (
                <PlaylistImportForm onImport={onImportPlaylist} onToast={onToast} />
              )}
              {canEditMetadata && creatingPlaylistOpen && (
                <form
                  onSubmit={(e) => void handleCreatePlaylist(e)}
                  className="glass flex flex-col gap-2 p-3"
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      value={newPlaylistName}
                      onChange={(e) => setNewPlaylistName(e.target.value)}
                      maxLength={80}
                      placeholder="Nome (ex.: Churrasco, Festa)"
                      className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
                    />
                    <input
                      value={newPlaylistDesc}
                      onChange={(e) => setNewPlaylistDesc(e.target.value)}
                      maxLength={300}
                      placeholder="Descrição opcional"
                      className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={playlistBusy}
                      className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
                    >
                      {playlistBusy ? 'Criando…' : 'Criar playlist'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {loading && playlists.length === 0 ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando playlists…</p>
          ) : visiblePlaylists.length === 0 ? (
            <div className="glass flex flex-col items-center gap-2 px-6 py-10 text-center">
              <MusicNoteIcon className="h-8 w-8 text-purple-300" />
              <p className="font-semibold">
                {normalizedFilter ? 'Nenhuma playlist combina com a busca' : 'Nenhuma playlist interna criada ainda'}
              </p>
              <p className="text-xs text-zinc-400">
                {normalizedFilter
                  ? 'Tente outro termo ou limpe o filtro acima.'
                  : canEditMetadata
                    ? 'Crie playlists temáticas acima ou usando o botão "+ Playlist" em qualquer faixa.'
                    : 'Peça ao Host para montar playlists temáticas para a festa.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {visiblePlaylists.map((pl) => {
                const theme = getCategoryTheme(pl.name);
                const coverSrc = pl.cover ?? pl.thumbnail ?? null;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => pushRoute({ kind: 'playlist', id: pl.id, name: pl.name })}
                    className={`group relative flex min-h-28 flex-col justify-between overflow-hidden rounded-2xl border bg-gradient-to-br p-3.5 text-left shadow-lg transition hover:-translate-y-0.5 ${theme.gradient} ${theme.border}`}
                  >
                    <div className="relative z-10 flex flex-col gap-1 pr-6">
                      <span className="line-clamp-2 text-base font-bold leading-snug text-white">{pl.name}</span>
                      <span className="text-xs text-white/80">{formatTrackCount(pl.trackCount)}</span>
                      {pl.readyCount !== undefined && pl.readyCount < pl.trackCount && (
                        <span className="text-[11px] font-medium text-white/85">
                          {formatPlaylistOfflineProgress(pl)}
                        </span>
                      )}
                    </div>
                    <div className="relative z-10 mt-2 flex flex-col gap-1.5 pr-12">
                      {canEditMetadata && pl.source && (
                        <div>
                          <SourceBadge source={pl.source} />
                        </div>
                      )}
                      {pl.description && (
                        <p className="line-clamp-2 text-[11px] text-white/75">{pl.description}</p>
                      )}
                    </div>
                    {coverSrc && (
                      <img
                        src={coverSrc}
                        alt=""
                        aria-hidden="true"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="pointer-events-none absolute -bottom-2 -right-2 h-14 w-14 rotate-12 rounded-lg object-cover opacity-80 shadow-xl transition duration-300 group-hover:scale-105"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : tab === 'categories' ? (
        loading && categories.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-400">Carregando categorias…</p>
        ) : visibleCategories.length === 0 && !showUncategorized ? (
          <div className="glass flex flex-col items-center gap-2 px-6 py-10 text-center">
            <LibraryIcon className="h-8 w-8 text-purple-300" />
            <p className="font-semibold">
              {normalizedFilter ? 'Nenhuma categoria combina com a busca' : 'Nenhuma música no acervo ainda'}
            </p>
            <p className="text-xs text-zinc-400">
              {normalizedFilter
                ? 'Tente outro termo ou limpe o filtro acima.'
                : 'Baixe músicas pelo YouTube/Spotify ou adicione arquivos na pasta do acervo.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {visibleCategories.map((cat) => {
              const theme = getCategoryTheme(cat.name);
              return (
                <button
                  key={cat.name}
                  type="button"
                  onClick={() => pushRoute({ kind: 'category', name: cat.name })}
                  className={`group relative flex min-h-28 flex-col justify-between overflow-hidden rounded-2xl border bg-gradient-to-br p-3.5 text-left shadow-lg transition hover:-translate-y-0.5 ${theme.gradient} ${theme.border}`}
                >
                  <div className="relative z-10 flex flex-col gap-1 pr-6">
                    <span className="line-clamp-2 text-base font-bold leading-snug text-white">{cat.name}</span>
                    <span className="text-xs text-white/80">{formatTrackCount(cat.trackCount)}</span>
                  </div>
                  <div className="relative z-10 mt-3 flex flex-wrap items-center gap-1">
                    {cat.albumCount > 0 && (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${theme.badge}`}>
                        {formatAlbumCount(cat.albumCount)}
                      </span>
                    )}
                    {(cat.subcategories?.length ?? 0) > 0 && (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${theme.badge}`}>
                        {cat.subcategories!.length}{' '}
                        {cat.subcategories!.length === 1 ? 'subcategoria' : 'subcategorias'}
                      </span>
                    )}
                  </div>
                  {cat.cover && (
                    <img
                      src={cat.cover}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="pointer-events-none absolute -bottom-2 -right-2 h-14 w-14 rotate-12 rounded-lg object-cover opacity-80 shadow-xl transition duration-300 group-hover:scale-105"
                    />
                  )}
                </button>
              );
            })}
            {showUncategorized && (
              <button
                type="button"
                onClick={() => pushRoute({ kind: 'category', name: 'Sem Categoria', uncategorized: true })}
                className={`group relative flex min-h-28 flex-col justify-between overflow-hidden rounded-2xl border bg-gradient-to-br p-3.5 text-left shadow-lg transition hover:-translate-y-0.5 ${getCategoryTheme('Sem Categoria', true).gradient} ${getCategoryTheme('Sem Categoria', true).border}`}
              >
                <div className="relative z-10 flex flex-col gap-1 pr-6">
                  <span className="line-clamp-2 text-base font-bold leading-snug text-zinc-100">Sem Categoria</span>
                  <span className="text-xs text-zinc-300">{formatTrackCount(uncategorized.count)}</span>
                </div>
                <span className="relative z-10 mt-3 w-fit rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                  A organizar
                </span>
                {uncategorized.cover && (
                  <img
                    src={uncategorized.cover}
                    alt=""
                    aria-hidden="true"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="pointer-events-none absolute -bottom-2 -right-2 h-14 w-14 rotate-12 rounded-lg object-cover opacity-60 shadow-xl"
                  />
                )}
              </button>
            )}
          </div>
        )
      ) : tab === 'albums' ? (
        loading && albums.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-400">Carregando álbuns…</p>
        ) : albums.length === 0 ? (
          <div className="glass flex flex-col items-center gap-2 px-6 py-10 text-center">
            <DiscIcon className="h-8 w-8 text-purple-300" />
            <p className="font-semibold">
              {normalizedFilter ? 'Nenhum álbum encontrado' : 'Nenhum álbum catalogado ainda'}
            </p>
            <p className="text-xs text-zinc-400">
              {normalizedFilter
                ? 'Tente buscar outro álbum ou artista.'
                : 'Músicas com metadados de álbum aparecem aqui com suas capas.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {albums.map((album) => (
              <button
                key={`${album.name}:${album.artist}`}
                type="button"
                onClick={() => pushRoute({ kind: 'album', name: album.name, artist: album.artist })}
                className="group flex flex-col rounded-2xl border border-white/10 bg-white/5 p-2.5 text-left transition hover:border-white/25 hover:bg-white/10"
              >
                <div className="relative w-full overflow-hidden rounded-xl">
                  <Cover
                    src={album.cover}
                    alt={album.name}
                    className="aspect-square w-full transition duration-300 group-hover:scale-105"
                  />
                  {album.year && (
                    <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200 backdrop-blur-sm">
                      {album.year}
                    </span>
                  )}
                </div>
                <p className="mt-2 line-clamp-2 text-sm font-semibold leading-snug text-white">{album.name}</p>
                <p className="truncate text-xs text-zinc-400">{album.artist || 'Artista desconhecido'}</p>
                <p className="mt-0.5 truncate text-[11px] text-zinc-400">{formatAlbumMeta(album)}</p>
              </button>
            ))}
          </div>
        )
      ) : tab === 'artists' ? (
        loading && artists.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-400">Carregando artistas…</p>
        ) : visibleArtists.length === 0 ? (
          <div className="glass flex flex-col items-center gap-2 px-6 py-10 text-center">
            <MicIcon className="h-8 w-8 text-purple-300" />
            <p className="font-semibold">
              {normalizedFilter ? 'Nenhum artista encontrado' : 'Nenhum artista no acervo ainda'}
            </p>
            <p className="text-xs text-zinc-400">
              {normalizedFilter ? 'Tente outro nome.' : 'Artistas das músicas do acervo aparecem aqui.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleArtists.map((artist) => (
              <button
                key={artist.name}
                type="button"
                onClick={() => pushRoute({ kind: 'artist', name: artist.name })}
                className="flex min-h-14 items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-3 text-left transition hover:border-white/25 hover:bg-white/10"
              >
                <Cover src={artist.cover} alt={artist.name} className="h-14 w-14 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-white">{artist.name}</p>
                  <p className="truncate text-xs text-zinc-400">
                    {artist.albumCount > 0 ? `${formatAlbumCount(artist.albumCount)} · ` : ''}
                    {formatTrackCount(artist.trackCount)}
                  </p>
                </div>
                <ChevronRightIcon className="h-4 w-4 shrink-0 text-zinc-400" />
              </button>
            ))}
          </div>
        )
      ) : loading && allTracks.length === 0 ? (
        <p className="py-8 text-center text-sm text-zinc-400">Carregando acervo…</p>
      ) : allTracks.length === 0 ? (
        <div className="glass flex flex-col items-center gap-2 px-6 py-10 text-center">
          <MusicNoteIcon className="h-8 w-8 text-purple-300" />
          <p className="font-semibold">Nenhuma música encontrada no acervo</p>
          <p className="text-xs text-zinc-400">
            {normalizedFilter ? 'Tente buscar outro termo.' : 'As músicas baixadas ou locais aparecem aqui.'}
          </p>
        </div>
      ) : (
        (() => {
          const { visible, hiddenExplicitCount } = filterExplicitItems(allTracks);
          return (
            <div className="flex flex-col gap-2">
              {renderExplicitControls(hiddenExplicitCount)}
              {renderSelectionToolbar(visible)}
              <ul className="flex flex-col gap-2">
                {visible.map((item, idx) => renderTrackRow(item, idx, false))}
              </ul>
            </div>
          );
        })()
      )}
    </div>
  );
}
