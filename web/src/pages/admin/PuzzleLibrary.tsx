// Admin → System → Puzzle library: import the whole Lichess puzzle database
// for Train → Puzzles, watch the import, and turn the monthly refresh on or
// off (server: routes/puzzleLibrary.ts, puzzleRefresh.ts). Saves on its own,
// apart from the page's Save button.

import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Download, Loader2, Puzzle, Square } from 'lucide-react';
import { api } from '../../api';

interface Status {
  library: { puzzles: number; pool: number; themes: number; openings: number; imported_at: string; last_modified: string | null; bytes: number } | null;
  source: string;
  job: {
    state: 'running' | 'done' | 'error' | 'cancelled';
    started_at: string;
    progress: { phase: 'download' | 'index' | 'finish'; bytes: number; total: number | null; rows: number } | null;
    result: { puzzles: number; ms: number } | null;
    error: string | null;
  } | null;
  auto_refresh: boolean;
  auto_refresh_env: boolean;
}

const KEY = ['admin-puzzle-library'];

export default function PuzzleLibrary() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<Status>('/api/admin/puzzles'),
    refetchInterval: (q) => (q.state.data?.job?.state === 'running' ? 1000 : false),
  });
  const set = (s: Status) => qc.setQueryData(KEY, s);
  const running = data?.job?.state === 'running';
  const num = (n: number) => n.toLocaleString(i18n.language);
  const date = (s: string) => new Date(s).toLocaleDateString(i18n.language, { year: 'numeric', month: 'long', day: 'numeric' });

  async function startImport() {
    // 409 while one runs: the status that comes back is still current.
    set(await api.post<Status>('/api/admin/puzzles/import').catch(() => api.get<Status>('/api/admin/puzzles')));
  }

  const job = data?.job;
  const p = job?.progress;
  const percent = p?.total ? Math.min(100, Math.round((p.bytes / p.total) * 100)) : null;

  return (
    <section className="card overflow-hidden">
      <div className="flex items-center gap-3 border-b border-ink-100 bg-ink-50/60 px-5 py-3 dark:border-ink-700 dark:bg-ink-900/40">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600">
          <Puzzle className="h-4 w-4" />
        </div>
        <div>
          <h2 className="font-semibold">{t('puzzleLibrary.title')}</h2>
          <p className="text-xs text-ink-500">{t('puzzleLibrary.desc')}</p>
        </div>
      </div>
      <div className="space-y-4 p-5 text-sm">
        {data && (data.library ? (
          <div className="space-y-0.5">
            <div className="font-medium">{t('puzzleLibrary.count', { puzzles: num(data.library.puzzles), pool: num(data.library.pool) })}</div>
            <div className="text-xs text-ink-500">
              {t('puzzleLibrary.imported', { date: date(data.library.imported_at) })}
              {data.library.last_modified && <> · {t('puzzleLibrary.fileOf', { date: date(data.library.last_modified) })}</>}
              {' · '}{t('puzzleLibrary.size', { size: (data.library.bytes / 1e9).toFixed(1) })}
            </div>
          </div>
        ) : (
          <div className="text-ink-500">{t('puzzleLibrary.none')}</div>
        ))}

        {running && p && (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-ink-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {p.phase === 'download'
                ? t('puzzleLibrary.reading', { percent: percent ?? '…', rows: num(p.rows) })
                : t(`puzzleLibrary.phase.${p.phase}`)}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-700">
              <div className="h-full bg-accent-500 transition-all" style={{ width: `${p.phase === 'download' ? percent ?? 0 : 100}%` }} />
            </div>
          </div>
        )}
        {running && !p && <div className="flex items-center gap-2 text-xs text-ink-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('puzzleLibrary.starting')}</div>}
        {job?.state === 'done' && job.result && (
          <div className="flex items-center gap-1 text-accent-600"><CheckCircle2 className="h-4 w-4" />{t('puzzleLibrary.done', { puzzles: num(job.result.puzzles), seconds: Math.round(job.result.ms / 1000) })}</div>
        )}
        {job?.state === 'error' && (
          <div className="flex items-center gap-1 text-bad"><AlertCircle className="h-4 w-4" />{t('puzzleLibrary.failed', { error: job.error })}</div>
        )}
        {job?.state === 'cancelled' && <div className="text-ink-500">{t('puzzleLibrary.cancelled')}</div>}

        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <button onClick={async () => set(await api.post<Status>('/api/admin/puzzles/cancel'))} className="btn-secondary text-sm">
              <Square className="h-4 w-4" /> {t('common.cancel')}
            </button>
          ) : (
            <button onClick={() => void startImport()} disabled={!data} className="btn-primary text-sm">
              <Download className="h-4 w-4" /> {data?.library ? t('puzzleLibrary.refresh') : t('puzzleLibrary.import')}
            </button>
          )}
          <span className="text-xs text-ink-400">{t('puzzleLibrary.note')}</span>
        </div>

        <label className={`flex items-start justify-between gap-3 ${data?.auto_refresh_env ? 'opacity-50' : ''}`}>
          <div>
            <div className="text-sm font-medium">{t('puzzleLibrary.autoRefresh')}</div>
            <div className="text-xs text-ink-400">{data?.auto_refresh_env ? t('puzzleLibrary.autoRefreshEnv') : t('puzzleLibrary.autoRefreshHint')}</div>
          </div>
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 shrink-0"
            checked={data?.auto_refresh ?? false}
            disabled={!data || data.auto_refresh_env}
            onChange={async (e) => set(await api.patch<Status>('/api/admin/puzzles', { auto_refresh: e.target.checked }))}
          />
        </label>
        <p className="break-all text-[11px] text-ink-400">{t('puzzleLibrary.source', { source: data?.source ?? '' })}</p>
      </div>
    </section>
  );
}
