import { type FormEvent, useEffect, useState } from 'react';
import { api } from '../lib/api';
import {
  buildMetadataPatch,
  DEFAULT_CATEGORY_SUGGESTIONS,
  type EditableTrack,
  getSubcategorySuggestions,
} from '../lib/catalog';
import type { ExplicitSource, Track } from '../lib/types';
import { useModalDialog } from '../lib/useModalDialog';
import { Cover } from './Cover';
import { ExplicitBadge, formatExplicitSourceLabel } from './ExplicitBadge';
import { CloseIcon, RefreshIcon } from './Icons';

interface Props {
  track: EditableTrack | null;
  categorySuggestions?: string[];
  onClose: () => void;
  onSaved: (updated: Track) => void;
}

export function TrackMetadataModal({ track, categorySuggestions, onClose, onSaved }: Props) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [genre, setGenre] = useState('');
  const [subgenre, setSubgenre] = useState('');
  const [year, setYear] = useState('');
  const [trackNumber, setTrackNumber] = useState('');
  const [explicit, setExplicit] = useState(Boolean(track?.explicit));
  const [explicitSource, setExplicitSource] = useState<ExplicitSource | null>(track?.explicitSource ?? null);
  const [explicitManual, setExplicitManual] = useState(Boolean(track?.explicitManual));
  const [detectingExplicit, setDetectingExplicit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!track) return;
    setTitle(track.title);
    setArtist(track.artist);
    setAlbum(track.album ?? '');
    setGenre(track.genre ?? '');
    setSubgenre(track.subgenre ?? '');
    setYear(track.year != null ? String(track.year) : '');
    setTrackNumber(track.trackNumber != null ? String(track.trackNumber) : '');
    setExplicit(Boolean(track.explicit));
    setExplicitSource(track.explicitSource ?? null);
    setExplicitManual(Boolean(track.explicitManual));
    setDetectingExplicit(false);
    setError(null);
    setSaving(false);
  }, [track]);

  const dialogRef = useModalDialog({
    open: Boolean(track),
    onClose,
    closeDisabled: saving,
  });

  if (!track) return null;

  const suggestions = categorySuggestions?.length ? categorySuggestions : [...DEFAULT_CATEGORY_SUGGESTIONS];
  const subSuggestions = getSubcategorySuggestions(genre);

  const handleDetectExplicit = async () => {
    setDetectingExplicit(true);
    setError(null);
    try {
      const res = await api.detectTrackExplicit(track.id, { force: true });
      setExplicit(Boolean(res.track.explicit));
      setExplicitSource(res.track.explicitSource ?? res.source ?? null);
      setExplicitManual(Boolean(res.track.explicitManual));
      onSaved(res.track);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDetectingExplicit(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const explicitChanged = explicit !== Boolean(track.explicit);
    const parsed = buildMetadataPatch({
      title,
      artist,
      album,
      genre,
      subgenre,
      year,
      trackNumber,
      ...(explicitChanged ? { explicit } : {}),
    });
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateTrackMetadata(track.id, parsed.patch);
      onSaved(updated);
      onClose();
    } catch (err) {
      setError((err as Error).message);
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
        aria-labelledby="metadata-modal-title"
        data-kiosk-scope="metadata"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-t-3xl border border-white/15 bg-panel p-5 shadow-2xl outline-none sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Cover src={track.thumbnail} alt={track.title} className="h-12 w-12 shrink-0 rounded-xl" />
            <div className="min-w-0">
              <h2 id="metadata-modal-title" className="text-lg font-bold leading-tight">
                Organizar faixa
              </h2>
              <p className="truncate text-xs text-zinc-400">{track.title}</p>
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

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
            Título *
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
              className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
              placeholder="Nome da música"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
            Artista
            <input
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              maxLength={200}
              className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
              placeholder="Ex.: Djavan"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
              Categoria / Gênero
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                maxLength={100}
                className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
                placeholder="Ex.: Rock, MPB, Sertanejo, Karaokê (vazio para remover)"
              />
            </label>
            <div className="flex flex-wrap gap-1.5" aria-label="Sugestões de categoria">
              {suggestions.slice(0, 13).map((item) => {
                const active = genre.trim().toLowerCase() === item.toLowerCase();
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setGenre(active ? '' : item)}
                    className={`min-h-11 rounded-full border px-3 py-1.5 text-xs transition ${
                      active
                        ? 'border-accent bg-accent/30 font-semibold text-white'
                        : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
              Subcategoria / Estilo
              <input
                value={subgenre}
                onChange={(e) => setSubgenre(e.target.value)}
                maxLength={100}
                className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
                placeholder="Ex.: Funk Mandelão, Pagode 90, Sertanejo Raiz (opcional)"
              />
            </label>
            {subSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5" aria-label="Sugestões de subcategoria">
                {subSuggestions.map((item) => {
                  const active = subgenre.trim().toLowerCase() === item.toLowerCase();
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setSubgenre(active ? '' : item)}
                      className={`min-h-11 rounded-full border px-3 py-1.5 text-xs transition ${
                        active
                          ? 'border-accent-2 bg-accent-2/25 font-semibold text-white'
                          : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
                      }`}
                    >
                      {item}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
            Álbum
            <input
              value={album}
              onChange={(e) => setAlbum(e.target.value)}
              maxLength={200}
              className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
              placeholder="Nome do álbum (vazio para remover)"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
              Ano
              <input
                value={year}
                onChange={(e) => setYear(e.target.value)}
                inputMode="numeric"
                maxLength={4}
                className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
                placeholder="Ex.: 1991"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-300">
              Nº da faixa
              <input
                value={trackNumber}
                onChange={(e) => setTrackNumber(e.target.value)}
                inputMode="numeric"
                maxLength={3}
                className="rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-accent"
                placeholder="Ex.: 1"
              />
            </label>
          </div>

          <div className="flex flex-col gap-2.5 border-t border-[color:var(--jk-hairline)] pt-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                {explicit && <ExplicitBadge size="xs" />}
                <span className="text-xs font-semibold text-zinc-200">Conteúdo explícito</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={explicit}
                aria-label="Conteúdo explícito"
                data-testid="metadata-explicit-switch"
                onClick={() => setExplicit((prev) => !prev)}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition ${
                  explicit ? 'bg-[color:var(--jk-amber)]' : 'bg-white/20'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                    explicit ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-zinc-300">
                  {formatExplicitSourceLabel(explicitSource)}
                </span>
                {explicitManual && (
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                    Trava manual
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={detectingExplicit || saving}
                data-testid="metadata-detect-explicit-btn"
                onClick={() => void handleDetectExplicit()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
              >
                <RefreshIcon className="h-3.5 w-3.5" />
                <span>{detectingExplicit ? 'Consultando…' : 'Reconsultar bases agora'}</span>
              </button>
            </div>
          </div>

          {error && <p className="rounded-xl bg-red-500/15 px-3 py-2 text-xs text-red-200">{error}</p>}

          <div className="mt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-white/20 disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-50"
            >
              {saving ? 'Salvando…' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
