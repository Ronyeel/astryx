/**
 * On-demand Project Overview modal showing scan metrics, circular dependencies,
 * and historical snapshot selection.
 */
import { useEffect, type ReactNode } from 'react';
import { CloseIcon } from '@/components/ui/Icons';
import type { AnalysisHistoryItem, AnalysisSummary } from '@/lib/analysis';
import { formatBytes, formatDate } from '@/lib/format';
import type { Project } from '@/lib/projects';

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export type ProjectOverviewModalProps = {
  open: boolean;
  project: Project | null;
  summary: AnalysisSummary | null;
  history: AnalysisHistoryItem[];
  historyLoading: boolean;
  isScanning: boolean;
  busy: boolean;
  onClose: () => void;
  onOpenMap: () => void;
  onOpenAI: () => void;
  onRunScan: () => void;
  onOpenAnalysis: (analysisId: string) => void;
};

export function ProjectOverviewModal({
  open,
  project,
  summary,
  history,
  historyLoading,
  isScanning,
  busy,
  onClose,
  onOpenMap,
  onOpenAI,
  onRunScan,
  onOpenAnalysis,
}: ProjectOverviewModalProps) {
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open || !project) return null;

  const currentSummary = summary?.projectId === project.id ? summary : null;
  const notices: string[] = [];
  if (currentSummary) {
    if (currentSummary.filesWithSyntaxErrors > 0) {
      notices.push(
        `${pluralize(currentSummary.filesWithSyntaxErrors, 'file')} had syntax errors and may be partially parsed.`,
      );
    }
    if (currentSummary.oversizedFiles > 0) {
      notices.push(
        `${pluralize(currentSummary.oversizedFiles, 'file')} skipped for exceeding the 2 MB limit.`,
      );
    }
    if (currentSummary.filesSkippedByLimit > 0) {
      notices.push(
        `${pluralize(currentSummary.filesSkippedByLimit, 'file')} skipped to stay within scan limits.`,
      );
    }
    if (currentSummary.filesTimedOut > 0) {
      notices.push(`${pluralize(currentSummary.filesTimedOut, 'file')} timed out while parsing.`);
    }
    if (currentSummary.filesUnavailable > 0) {
      notices.push(`${pluralize(currentSummary.filesUnavailable, 'file')} could not be read.`);
    }
  }

  const statusLabel = currentSummary
    ? currentSummary.cancelled
      ? 'Partial'
      : currentSummary.truncated
        ? 'Bounded'
        : 'Ready'
    : null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overview-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-panel">
        <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2
                id="overview-modal-title"
                className="truncate text-sm font-semibold text-foreground"
              >
                {project.displayName}
              </h2>
              {statusLabel && (
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      statusLabel === 'Ready' ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                    aria-hidden="true"
                  />
                  {statusLabel}
                </span>
              )}
            </div>
            <p
              className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
              title={project.rootPath}
            >
              {project.rootPath}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close overview"
            className="btn-icon -mr-1.5 -mt-0.5"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-3 sm:px-5">
          {isScanning ? (
            <p className="py-6 text-xs text-muted-foreground">
              Scanning files and building the dependency graph…
            </p>
          ) : historyLoading && !currentSummary ? (
            <p className="py-6 text-xs text-muted-foreground">Loading project details…</p>
          ) : !currentSummary ? (
            <div className="flex flex-wrap items-center justify-between gap-3 py-5">
              <p className="text-xs text-muted-foreground">
                {history.length === 0
                  ? 'This project hasn’t been scanned yet.'
                  : 'The saved scan couldn’t be loaded.'}
              </p>
              <button
                className="btn btn-sm btn-primary"
                type="button"
                onClick={onRunScan}
                disabled={busy}
              >
                Scan now
              </button>
            </div>
          ) : (
            <div className="divide-y divide-border">
              <dl className="divide-y divide-border/60 text-xs">
                <PropertyRow label="Files">
                  <span className="tabular-nums text-foreground">
                    {currentSummary.sourceFiles.toLocaleString()}
                  </span>
                  {currentSummary.filesAnalyzed !== currentSummary.sourceFiles && (
                    <span className="ml-1.5 tabular-nums text-muted-foreground">
                      ({currentSummary.filesAnalyzed.toLocaleString()} parsed)
                    </span>
                  )}
                </PropertyRow>

                <PropertyRow label="Size">
                  <span className="tabular-nums text-foreground">
                    {formatBytes(currentSummary.totalSourceBytes)}
                  </span>
                  <span className="text-muted-foreground">
                    {' '}
                    across {pluralize(currentSummary.visitedDirectories, 'folder')}
                  </span>
                </PropertyRow>

                <PropertyRow label="Symbols">
                  <span className="tabular-nums text-foreground">
                    {currentSummary.symbolsFound.toLocaleString()}
                  </span>
                </PropertyRow>

                <PropertyRow label="Imports">
                  <span className="tabular-nums text-foreground">
                    {currentSummary.internalDependencies.toLocaleString()} internal
                  </span>
                  <span className="text-muted-foreground">
                    , {currentSummary.externalImports.toLocaleString()} external
                  </span>
                  {currentSummary.unresolvedLocalImports > 0 && (
                    <span className="text-amber-300">
                      , {currentSummary.unresolvedLocalImports.toLocaleString()} unresolved
                    </span>
                  )}
                </PropertyRow>

                <PropertyRow label="Circular imports">
                  {currentSummary.circularDependencyGroups === 0 ? (
                    <span className="text-muted-foreground">None</span>
                  ) : (
                    <span className="font-medium tabular-nums text-amber-300">
                      {pluralize(currentSummary.circularDependencyGroups, 'cycle')}
                    </span>
                  )}
                </PropertyRow>

                <PropertyRow label="Last scanned">
                  <span className="tabular-nums text-foreground">
                    {formatDate(currentSummary.analyzedAt)}
                  </span>
                </PropertyRow>
              </dl>

              {notices.length > 0 && (
                <div className="py-3 text-xs leading-5 text-muted-foreground">
                  {notices.map((note) => (
                    <p key={note} className="flex items-start gap-2">
                      <span
                        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400/80"
                        aria-hidden="true"
                      />
                      <span>{note}</span>
                    </p>
                  ))}
                </div>
              )}

              {currentSummary.circularGroups.length > 0 && (
                <section className="py-3" aria-labelledby="cycles-heading">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3
                      id="cycles-heading"
                      className="text-[11px] font-medium text-muted-foreground"
                    >
                      Dependency cycles
                    </h3>
                    {currentSummary.circularDependencyGroups >
                      currentSummary.circularGroups.length && (
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        Showing {currentSummary.circularGroups.length} of{' '}
                        {currentSummary.circularDependencyGroups}
                      </span>
                    )}
                  </div>
                  <ul className="mt-2 space-y-2">
                    {currentSummary.circularGroups.map((group, index) => (
                      <li
                        className="border-l-2 border-amber-400/50 pl-2.5 font-mono text-[11px] leading-5 text-foreground"
                        key={`${group.files.join('|')}:${index}`}
                      >
                        {group.files.join(' ↔ ')}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {history.length > 1 && (
                <details className="py-3">
                  <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
                    Scan history ({history.length})
                  </summary>
                  <ul className="mt-2 divide-y divide-border/60">
                    {history.map((item) => {
                      const isCurrent = currentSummary.analysisId === item.id;
                      return (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span
                              className={
                                isCurrent ? 'font-medium text-foreground' : 'text-muted-foreground'
                              }
                            >
                              {formatDate(item.createdAt)}
                            </span>
                            <span className="ml-2 tabular-nums text-[11px] text-muted-foreground">
                              {item.sourceFileCount.toLocaleString()} files
                              {item.cycleCount > 0 ? `, ${item.cycleCount} cycles` : ''}
                            </span>
                          </div>
                          {isCurrent ? (
                            <span className="text-[11px] text-muted-foreground">Current</span>
                          ) : (
                            <button
                              type="button"
                              disabled={historyLoading}
                              onClick={() => onOpenAnalysis(item.id)}
                              className="text-[11px] font-medium text-accent hover:underline disabled:opacity-45"
                            >
                              Load
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-border bg-card-subtle px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <button
            type="button"
            className="btn btn-sm btn-ghost -ml-2"
            disabled={busy || isScanning}
            onClick={onRunScan}
          >
            {isScanning ? 'Scanning…' : 'Rescan'}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={!currentSummary}
              onClick={onOpenAI}
            >
              Ask AI
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!currentSummary}
              onClick={onOpenMap}
            >
              Open map
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function PropertyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}
