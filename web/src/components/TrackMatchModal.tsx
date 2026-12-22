import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatTime, splitDisplayTrackTitle } from '../lib/format';
import {
  buildMatchSearchQuery,
  buildTrackLinksPatch,
  type TrackMatchTab,
  type TrackMatchTarget,
} from '../lib/trackMatch';
import type { SearchResult, Track } from '../lib/types';
import { useModalDialog } from '../lib/useModalDialog';
import { Cover } from './Cover';
import { CheckIcon, CloseIcon, SearchIcon, VideoIcon } from './Icons';

interface Props {
  track: TrackMatchTarget | null;
  initialTab?: TrackMatchTab;
  spotifyConfigured?: boolean;
  onClose: () => void;
  onSaved: (updated: Track, tab: TrackMatchTab) => void;
}

export function TrackMatchModal({
  track,
  initialTab = 'youtube',
  spotifyConfigured = true,
  onClose,
  onSaved,
}: Props) {
  const [tab, setTab] = useState<TrackMatchTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [resultsByTab, setResultsByTab] = useState<Record<TrackMatchTab, SearchResult[]>>({
    youtube: [],
    spotify: [],
  });
  const [searchedByTab, setSearchedByTab] = useState<Record<TrackMatchTab, boolean>>({
    youtube: false,
    spotify: false,
  });
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<SearchResult | null>(null);
  const [directUrl, setDirectUrl] = useState('');
  const [updateSpotifyMetadata, setUpdateSpotifyMetadata] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);

  const runSearch = useCallback(
    async (targetTab: TrackMatchTab, rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) return;
      if (targetTab === 'spotify' && !spotifyConfigured) {
        setSearchError('Busca no Spotify indisponível (Spotify não configurado). Cole uma URL ou URI abaixo.');
        return;
      }
      searchAbortRef.current?.abort();
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;
      setSearching(true);
      setSearchError(null);
      try {
        const res = await api.search(q, targetTab, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const filtered = res.results.filter((item) => item.source === targetTab);
        setResultsByTab((prev) => ({ ...prev, [targetTab]: filtered }));
        setSearchedByTab((prev) => ({ ...prev, [targetTab]: true }));
        if (res.errors?.[targetTab]) {
          setSearchError(res.errors[targetTab]);
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setSearchError((err as Error).message);
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    },
    [spotifyConfigured],
  );

  useEffect(() => {
    if (!track) {
      searchAbortRef.current?.abort();
      return;
    }
    const defaultQuery = buildMatchSearchQuery(track);
    setTab(initialTab);
    setSearchQuery(defaultQuery);
    setResultsByTab({ youtube: [], spotify: [] });
    setSearchedByTab({ youtube: false, spotify: false });
    setSelectedCandidate(null);
    setDirectUrl('');
    setUpdateSpotifyMetadata(true);
    setSearchError(null);
    setSubmitError(null);
    setSaving(false);
    void runSearch(initialTab, defaultQuery);
    return () => {
      searchAbortRef.current?.abort();
    };
  }, [track, initialTab, runSearch]);

  const dialogRef = useModalDialog({
    open: Boolean(track),
    onClose,
    closeDisabled: saving,
  });

  if (!track) return null;

  const isFailedReplacement = track.status === 'error';
  const display = splitDisplayTrackTitle(track.title, track.artist);
  const candidates = resultsByTab[tab];
  const hasSearched = searchedByTab[tab];

  const handleSwitchTab = (nextTab: TrackMatchTab) => {
    if (nextTab === tab || saving) return;
    setTab(nextTab);
    setSelectedCandidate(null);
    setDirectUrl('');
    setSearchError(null);
    setSubmitError(null);
    if (!searchedByTab[nextTab] && searchQuery.trim()) {
      void runSearch(nextTab, searchQuery);
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(tab, searchQuery);
  };

  const handleConfirm = async () => {
    const built = buildTrackLinksPatch({
      tab,
      selectedCandidate,
      directUrl,
      updateSpotifyMetadata,
    });
    if (!built.ok) {
      setSubmitError(built.error);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    try {
      const { track: updated } = await api.updateTrackLinks(track.id, built.patch);
      onSaved(updated, tab);
      onClose();
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={() => !saving && onClose()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="track-match-modal-title"
        data-kiosk-scope="track-match"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-xl flex-col gap-4 overflow-y-auto rounded-t-3xl border border-white/15 bg-panel p-5 shadow-2xl outline-none sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Cover src={track.thumbnail} alt={display.title} className="h-12 w-12 shrink-0 rounded-xl" />
            <div className="min-w-0">
              <h2 id="track-match-modal-title" className="text-lg font-bold leading-tight">
                {isFailedReplacement ? 'Escolher outra versão' : 'Corrigir clipe / Casar Spotify'}
              </h2>
              <p className="truncate text-xs text-zinc-400">
                {display.title}
                {display.artist ? ` · ${display.artist}` : ''}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    track.youtubeId ? 'bg-red-500/15 text-red-200' : 'bg-white/10 text-zinc-400'
                  }`}
                >
                  {track.youtubeId ? `YouTube: ${track.youtubeId}` : 'Sem clipe YouTube'}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    track.spotifyUri ? 'bg-emerald-500/15 text-emerald-200' : 'bg-white/10 text-zinc-400'
                  }`}
                >
                  {track.spotifyUri ? 'Spotify casado' : 'Sem vínculo Spotify'}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Fechar"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-50"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div role="tablist" aria-label="Fonte para vincular" className="grid grid-cols-2 gap-2 rounded-xl bg-white/5 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'youtube'}
            onClick={() => handleSwitchTab('youtube')}
            className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition sm:text-sm ${
              tab === 'youtube' ? 'bg-white text-zinc-900 shadow' : 'text-zinc-300 hover:text-white'
            }`}
          >
            <VideoIcon className="h-4 w-4 shrink-0" />
            <span>YouTube (Clipe)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'spotify'}
            onClick={() => handleSwitchTab('spotify')}
            className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition sm:text-sm ${
              tab === 'spotify' ? 'bg-emerald-400 text-zinc-950 shadow' : 'text-zinc-300 hover:text-white'
            }`}
          >
            <span>Spotify (Casar faixa)</span>
          </button>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex gap-2">
          <label className="sr-only" htmlFor="track-match-search-input">
            {tab === 'youtube' ? 'Buscar vídeo no YouTube' : 'Buscar faixa no Spotify'}
          </label>
          <input
            id="track-match-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tab === 'youtube' ? 'Buscar clipe ou áudio no YouTube…' : 'Buscar música oficial no Spotify…'}
            className="min-w-0 flex-1 rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
          />
          <button
            type="submit"
            disabled={searching || !searchQuery.trim()}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50 sm:text-sm"
          >
            <SearchIcon className="h-4 w-4" />
            <span>{searching ? 'Buscando…' : 'Buscar'}</span>
          </button>
        </form>

        {searchError && (
          <p role="alert" className="rounded-xl border border-amber-400/30 bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
            {searchError}
          </p>
        )}

        <div className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1" aria-label="Candidatos encontrados">
          {searching && candidates.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-400">
              Buscando candidatos reais no {tab === 'youtube' ? 'YouTube' : 'Spotify'}…
            </p>
          ) : candidates.length === 0 && hasSearched ? (
            <p className="py-6 text-center text-xs text-zinc-400">
              Nenhum candidato encontrado. Tente ajustar a busca ou cole uma URL direta abaixo.
            </p>
          ) : (
            candidates.map((candidate) => {
              const key = `${candidate.source}:${candidate.sourceId}`;
              const isSelected =
                selectedCandidate?.source === candidate.source &&
                selectedCandidate?.sourceId === candidate.sourceId;
              const candDisplay = splitDisplayTrackTitle(candidate.title, candidate.artist);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSelectedCandidate(isSelected ? null : candidate);
                    if (!isSelected) setDirectUrl('');
                    setSubmitError(null);
                  }}
                  className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition ${
                    isSelected
                      ? 'border-accent bg-accent/20 text-white'
                      : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/10'
                  }`}
                >
                  <Cover
                    src={candidate.thumbnail ?? null}
                    alt={candDisplay.title}
                    className="h-12 w-12 shrink-0 rounded-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="line-clamp-2 text-sm font-medium leading-snug">{candDisplay.title}</p>
                      {isFailedReplacement &&
                        tab === 'youtube' &&
                        track.youtubeId &&
                        candidate.sourceId === track.youtubeId && (
                          <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-200">
                            Versão atual
                          </span>
                        )}
                    </div>
                    <p className="truncate text-xs text-zinc-400">
                      {candDisplay.artist || candidate.artist || '—'}
                      {candidate.album ? ` · ${candidate.album}` : ''}
                      {' · '}
                      {formatTime(candidate.durationSec ?? null)}
                    </p>
                  </div>
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                      isSelected
                        ? 'border-accent bg-accent text-white'
                        : 'border-white/20 bg-white/5 text-transparent'
                    }`}
                    aria-hidden="true"
                  >
                    <CheckIcon className="h-3.5 w-3.5" />
                  </span>
                </button>
              );
            })
          )}
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
          <span>{tab === 'youtube' ? 'Ou cole a URL / ID do YouTube' : 'Ou cole a URL / URI do Spotify'}</span>
          <input
            value={directUrl}
            onChange={(e) => {
              setDirectUrl(e.target.value);
              if (e.target.value.trim()) setSelectedCandidate(null);
              setSubmitError(null);
            }}
            placeholder={
              tab === 'youtube'
                ? 'https://www.youtube.com/watch?v=... ou ID de 11 caracteres'
                : 'https://open.spotify.com/track/... ou spotify:track:...'
            }
            className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
          />
        </label>

        {tab === 'spotify' && (
          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={updateSpotifyMetadata}
              onChange={(e) => setUpdateSpotifyMetadata(e.target.checked)}
              className="h-4 w-4 rounded border-white/25 accent-emerald-400"
            />
            <span>Atualizar capa, título, artista e álbum oficiais do Spotify</span>
          </label>
        )}

        {submitError && (
          <p role="alert" className="rounded-xl border border-red-400/30 bg-red-500/15 px-3 py-2 text-xs text-red-200">
            {submitError}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-11 rounded-xl bg-white/10 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-white/20 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={saving}
            className={`min-h-11 rounded-xl px-5 py-2 text-sm font-semibold transition disabled:opacity-50 ${
              tab === 'spotify'
                ? 'bg-emerald-400 text-zinc-950 hover:bg-emerald-300'
                : 'bg-accent text-white hover:brightness-110'
            }`}
          >
            {saving
              ? 'Salvando…'
              : isFailedReplacement
                ? 'Baixar esta versão'
                : tab === 'youtube'
                  ? 'Salvar clipe YouTube'
                  : 'Casar com Spotify'}
          </button>
        </div>
      </div>
    </div>
  );
}
