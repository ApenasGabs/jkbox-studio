import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { parsePlaylistLinks } from '../lib/playlistImport';
import type { PlaylistDownloadPriority } from '../lib/types';
import { DownloadPriorityPicker } from './DownloadPriorityPicker';

export interface PlaylistImportOptions {
  enqueue: boolean;
  priority: PlaylistDownloadPriority;
}

export type ImportPlaylistHandler = (url: string, options?: PlaylistImportOptions) => Promise<boolean>;

type JobStatus = 'waiting' | 'importing' | 'done' | 'failed';

interface Job {
  id: number;
  url: string;
  label: string;
  options: PlaylistImportOptions;
  status: JobStatus;
}

const STATUS_LABEL: Record<JobStatus, string> = {
  waiting: 'Na espera',
  importing: 'Importando…',
  done: 'Importada',
  failed: 'Falhou',
};

const STATUS_CLASS: Record<JobStatus, string> = {
  waiting: 'bg-white/10 text-zinc-300',
  importing: 'bg-accent/25 text-white',
  done: 'bg-emerald-500/20 text-emerald-200',
  failed: 'bg-red-500/20 text-red-200',
};

interface Props {
  onImport: ImportPlaylistHandler;
  /** "Salvar só no Acervo" is the default everywhere except where the caller opts in (#101). */
  defaultEnqueue?: boolean;
  onToast?: (message: string, error?: boolean) => void;
  /** Called after each successful import (e.g. to refresh playlist lists). */
  onImported?: () => void;
}

/**
 * Imports one or many YouTube/Spotify playlists (one link per line). Links are imported one after the
 * other in the background, so the user can paste another batch while the first is still running.
 */
export function PlaylistImportForm({ onImport, defaultEnqueue = false, onToast, onImported }: Props) {
  const textareaId = useId();
  const [text, setText] = useState('');
  const [enqueue, setEnqueue] = useState(defaultEnqueue);
  const [priority, setPriority] = useState<PlaylistDownloadPriority>('normal');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [invalid, setInvalid] = useState<string[]>([]);
  const nextId = useRef(1);
  const running = useRef(false);
  const mounted = useRef(true);
  const onImportRef = useRef(onImport);
  const onImportedRef = useRef(onImported);
  onImportRef.current = onImport;
  onImportedRef.current = onImported;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const updateJob = (id: number, status: JobStatus) => {
    if (!mounted.current) return;
    setJobs((prev) => prev.map((job) => (job.id === id ? { ...job, status } : job)));
  };

  // Drains waiting jobs one by one (the server extracts each playlist with yt-dlp/Spotify).
  const drain = async (queue: Job[]) => {
    if (running.current) return;
    running.current = true;
    try {
      while (queue.length > 0) {
        const job = queue.shift()!;
        updateJob(job.id, 'importing');
        const ok = await onImportRef.current(job.url, job.options);
        updateJob(job.id, ok ? 'done' : 'failed');
        if (ok) onImportedRef.current?.();
      }
    } finally {
      running.current = false;
    }
  };
  const pendingQueue = useRef<Job[]>([]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const { links, invalid: bad } = parsePlaylistLinks(text);
    setInvalid(bad);
    if (links.length === 0) {
      onToast?.(
        bad.length > 0
          ? 'Nenhum link reconhecido. Use links de playlist do YouTube/Spotify ou álbum do Spotify.'
          : 'Cole ao menos um link de playlist do YouTube ou Spotify',
        true,
      );
      return;
    }
    const options = { enqueue, priority };
    const newJobs: Job[] = links.map((link) => ({
      id: nextId.current++,
      url: link.url,
      label: `${link.source === 'youtube' ? 'YouTube' : 'Spotify'} · ${link.kind === 'album' ? 'álbum' : 'playlist'} ${link.id}`,
      options,
      status: 'waiting',
    }));
    setJobs((prev) => [...prev.filter((job) => job.status === 'waiting' || job.status === 'importing'), ...newJobs]);
    setText('');
    pendingQueue.current.push(...newJobs);
    void drain(pendingQueue.current);
  };

  const linkCount = parsePlaylistLinks(text).links.length;
  const busy = jobs.some((job) => job.status === 'importing' || job.status === 'waiting');
  const submitLabel =
    linkCount > 1 ? `Importar ${linkCount} playlists` : enqueue ? 'Importar e enfileirar' : 'Salvar no acervo';

  return (
    <form onSubmit={handleSubmit} className="glass flex flex-col gap-3 p-3" aria-label="Importar playlists">
      <div className="flex flex-col gap-1">
        <label htmlFor={textareaId} className="text-xs font-semibold text-zinc-200">
          Links de playlist ou álbum
        </label>
        <textarea
          id={textareaId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          placeholder={'https://www.youtube.com/playlist?list=…\nhttps://open.spotify.com/playlist/…'}
          aria-describedby={`${textareaId}-hint`}
          className="min-h-16 resize-y rounded-xl bg-white/10 px-3 py-2 text-sm text-white outline-none placeholder:text-zinc-500 focus:ring-2 focus:ring-accent"
        />
        <span id={`${textareaId}-hint`} className="text-[11px] text-zinc-400">
          Um link por linha. Dá para colar mais links enquanto as anteriores importam.
        </span>
      </div>

      {invalid.length > 0 && (
        <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-xs text-red-200">
          {invalid.length === 1 ? 'Link ignorado' : `${invalid.length} links ignorados`} (não é playlist do YouTube/Spotify nem
          álbum do Spotify): <span className="break-all font-mono">{invalid.slice(0, 3).join(', ')}</span>
        </p>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Destino da importação">
          <span className="text-xs text-zinc-400">Destino:</span>
          {[
            { value: false, label: 'Só no acervo' },
            { value: true, label: 'Acervo + fila' },
          ].map((option) => (
            <button
              key={String(option.value)}
              type="button"
              aria-pressed={enqueue === option.value}
              onClick={() => setEnqueue(option.value)}
              className={`min-h-11 rounded-full border px-3 text-xs font-semibold transition sm:min-h-8 ${
                enqueue === option.value
                  ? 'border-accent bg-accent text-white shadow-sm'
                  : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <DownloadPriorityPicker
          value={priority}
          onChange={setPriority}
          caption="Download:"
          label="Prioridade de download das playlists importadas"
        />
      </div>
      <p className="text-[11px] text-zinc-400">
        {enqueue
          ? 'Até 50 faixas entram na fila agora e baixam primeiro; o resto baixa com a prioridade escolhida.'
          : 'Nada entra na fila de reprodução. As faixas baixam em segundo plano, depois do que já vai tocar.'}
      </p>

      <button
        type="submit"
        disabled={linkCount === 0}
        className="min-h-11 rounded-xl bg-accent px-4 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 sm:self-end"
      >
        {submitLabel}
      </button>

      {jobs.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-live="polite" aria-label="Importações em andamento">
          {jobs.map((job) => (
            <li key={job.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-3 py-1.5">
              <span className="min-w-0 truncate text-xs text-zinc-200" title={job.url}>
                {job.label}
              </span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASS[job.status]}`}>
                {STATUS_LABEL[job.status]}
              </span>
            </li>
          ))}
          {!busy && (
            <li className="flex justify-end">
              <button
                type="button"
                onClick={() => setJobs([])}
                className="min-h-11 rounded-lg px-2 text-[11px] text-zinc-400 hover:text-white sm:min-h-0"
              >
                Limpar lista
              </button>
            </li>
          )}
        </ul>
      )}
    </form>
  );
}
