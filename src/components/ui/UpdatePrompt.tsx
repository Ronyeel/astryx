import { useEffect, useRef, useState } from 'react';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { readErrorMessage } from '@/lib/format';
import { isDesktopRuntime } from '@/lib/tauri';
import { CloseIcon } from './Icons';

type UpdatePhase = 'idle' | 'available' | 'downloading' | 'installing' | 'error';

export function UpdatePrompt() {
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [version, setVersion] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const updateRef = useRef<Update | null>(null);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let active = true;

    const timer = window.setTimeout(() => {
      void check()
        .then((update) => {
          if (!active || !update) return;
          updateRef.current = update;
          setVersion(update.version);
          const cleanNotes = (update.body ?? '')
            .replace(/^#+\s*/gm, '')
            .replace(/\*\*/g, '')
            .trim();
          setNotes(cleanNotes.slice(0, 160));
          setPhase('available');
        })
        .catch(() => {
          // Silently ignore offline / network / unsigned dev build errors on startup.
        });
    }, 3_500);

    return () => {
      active = false;
      window.clearTimeout(timer);
      const pending = updateRef.current;
      updateRef.current = null;
      if (pending) {
        void pending.close().catch(() => undefined);
      }
    };
  }, []);

  if (dismissed || phase === 'idle') return null;

  async function installUpdate() {
    const update = updateRef.current;
    if (!update) return;
    setError(null);
    setPhase('downloading');
    setProgress(0);

    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          setProgress(0);
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            setProgress(Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else if (event.event === 'Finished') {
          setProgress(100);
          setPhase('installing');
        }
      });
      await relaunch();
    } catch (err: unknown) {
      setError(readErrorMessage(err));
      setPhase('error');
    }
  }

  const busy = phase === 'downloading' || phase === 'installing';

  return (
    <aside
      role="dialog"
      aria-label="Application update available"
      className="dropdown-surface fixed bottom-4 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] p-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-foreground">Update available</h3>
            <span className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              v{version}
            </span>
          </div>
          {notes && phase === 'available' && (
            <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{notes}</p>
          )}
        </div>
        {!busy && (
          <button
            type="button"
            className="btn-icon h-6 w-6"
            aria-label="Dismiss update notification"
            onClick={() => setDismissed(true)}
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {busy && (
        <div className="mt-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{phase === 'installing' ? 'Installing update…' : 'Downloading update…'}</span>
            {progress !== null && <span className="tabular-nums">{progress}%</span>}
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-background">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-150"
              style={{ width: `${progress ?? 15}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <p className="alert-error mt-2.5" role="alert">
          {error}
        </p>
      )}

      {!busy && (
        <div className="mt-3 flex items-center justify-end gap-1.5">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDismissed(true)}>
            Later
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void installUpdate()}
          >
            {phase === 'error' ? 'Retry update' : 'Update & restart'}
          </button>
        </div>
      )}
    </aside>
  );
}
