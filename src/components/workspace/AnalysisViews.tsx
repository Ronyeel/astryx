/**
 * Workspace project list (with per-project kebab actions) and the on-demand
 * Project Info / Overview modal dialog.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AnalysisHistoryItem, AnalysisSummary } from '@/lib/analysis';
import type { Project } from '@/lib/projects';
import { formatBytes, formatDate } from '@/lib/format';
import { CloseIcon, MoreVerticalIcon } from '@/components/architecture-map/Icons';

export function ProjectsView({
  hidden,
  loadingProjects,
  projects,
  activeProjectId,
  confirmRemoveId,
  busy,
  githubConnected,
  hasRunningAnalysis,
  hasRuntimeError,
  onAddProject,
  onOpenGitHubImport,
  onOpenProject,
  onViewOverview,
  onRescanProject,
  onConfirmRemove,
  onRemoveProject,
}: {
  hidden: boolean;
  loadingProjects: boolean;
  projects: Project[];
  activeProjectId: string | null;
  confirmRemoveId: string | null;
  busy: boolean;
  githubConnected: boolean;
  hasRunningAnalysis: boolean;
  hasRuntimeError: boolean;
  onAddProject: () => void;
  onOpenGitHubImport: () => void;
  onOpenProject: (id: string) => void;
  onViewOverview: (id: string) => void;
  onRescanProject: (id: string) => void;
  onConfirmRemove: (id: string | null) => void;
  onRemoveProject: (id: string) => void;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenuId) return;
    function handlePointerDown(event: MouseEvent) {
      if (
        menuContainerRef.current &&
        event.target instanceof Node &&
        !menuContainerRef.current.contains(event.target)
      ) {
        setOpenMenuId(null);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpenMenuId(null);
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  return (
    <section aria-labelledby="projects-heading" hidden={hidden}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="projects-heading" className="text-lg font-semibold tracking-tight">
          Projects
        </h1>
        <div className="flex items-center gap-2">
          <button
            className="rounded-md border border-border-strong bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
            type="button"
            onClick={onOpenGitHubImport}
            disabled={busy || hasRunningAnalysis || hasRuntimeError}
          >
            {githubConnected ? 'GitHub repos' : 'Sign in with GitHub'}
          </button>
          <button
            className="rounded-md bg-foreground px-3.5 py-2 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-45"
            type="button"
            onClick={onAddProject}
            disabled={busy || hasRunningAnalysis || hasRuntimeError}
          >
            Add folder
          </button>
        </div>
      </div>

      <div className="mt-5 rounded-lg border border-border bg-card">
        {loadingProjects ? (
          <p className="px-5 py-8 text-sm text-muted-foreground">Loading projects…</p>
        ) : projects.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium">No repositories added yet</p>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-muted-foreground">
              Add a local folder to automatically index its files, symbols, and dependency graph.
            </p>
            <button
              className="mt-4 rounded-md border border-border-strong bg-background px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
              type="button"
              onClick={onAddProject}
              disabled={busy || hasRunningAnalysis || hasRuntimeError}
            >
              Choose folder
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {projects.map((project) => {
              const isCurrent = activeProjectId === project.id;
              const isMenuOpen = openMenuId === project.id;
              return (
                <li
                  key={project.id}
                  className={`flex flex-col gap-3 px-4 py-3.5 transition-colors first:rounded-t-lg last:rounded-b-lg sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${isCurrent ? 'bg-card-subtle' : 'hover:bg-card-subtle/60'}`}
                  aria-current={isCurrent ? 'true' : undefined}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium">{project.displayName}</p>
                      {isCurrent && (
                        <span className="shrink-0 rounded bg-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                      {project.rootPath}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {confirmRemoveId === project.id ? (
                      <>
                        <span className="text-xs text-muted-foreground">
                          Remove from list? Files stay untouched.
                        </span>
                        <button
                          className="rounded-md border border-rose-500/40 bg-rose-950/30 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-950/50 disabled:opacity-50"
                          type="button"
                          disabled={busy || hasRunningAnalysis}
                          onClick={() => onRemoveProject(project.id)}
                        >
                          Remove
                        </button>
                        <button
                          className="rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                          type="button"
                          onClick={() => onConfirmRemove(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        {!isCurrent && (
                          <button
                            className="rounded-md border border-border-strong bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-card disabled:opacity-45"
                            type="button"
                            disabled={busy || hasRunningAnalysis}
                            onClick={() => onOpenProject(project.id)}
                          >
                            Open
                          </button>
                        )}
                        <div className="relative" ref={isMenuOpen ? menuContainerRef : undefined}>
                          <button
                            type="button"
                            aria-label={`More options for ${project.displayName}`}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            disabled={busy && !isMenuOpen}
                            onClick={() =>
                              setOpenMenuId((current) =>
                                current === project.id ? null : project.id,
                              )
                            }
                            className={`flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground disabled:opacity-45 ${isMenuOpen ? 'bg-background text-foreground' : ''}`}
                          >
                            <MoreVerticalIcon className="h-4 w-4" />
                          </button>
                          {isMenuOpen && (
                            <div
                              role="menu"
                              aria-label={`${project.displayName} actions`}
                              className="absolute right-0 top-full z-40 mt-1 w-40 rounded-md border border-border-strong bg-card py-1 shadow-lg"
                            >
                              <button
                                role="menuitem"
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onViewOverview(project.id);
                                }}
                                className="flex w-full items-center px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
                              >
                                View overview
                              </button>
                              <button
                                role="menuitem"
                                type="button"
                                disabled={busy || hasRunningAnalysis}
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onRescanProject(project.id);
                                }}
                                className="flex w-full items-center px-3 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
                              >
                                Rescan
                              </button>
                              <div className="my-1 border-t border-border" role="separator" />
                              <button
                                role="menuitem"
                                type="button"
                                disabled={busy || hasRunningAnalysis}
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onConfirmRemove(project.id);
                                }}
                                className="flex w-full items-center px-3 py-1.5 text-left text-xs text-rose-300 transition-colors hover:bg-rose-950/40 disabled:opacity-45"
                              >
                                Remove
                              </button>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export function OverviewModal({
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
}: {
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
}) {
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
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="overview-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-border-strong bg-background shadow-2xl sm:max-h-[82vh] sm:rounded-lg">
        <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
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
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {isScanning ? (
            <p className="py-6 text-xs text-muted-foreground">
              Scanning files and building the dependency graph…
            </p>
          ) : historyLoading && !currentSummary ? (
            <p className="py-6 text-xs text-muted-foreground">Loading project details…</p>
          ) : !currentSummary ? (
            <div className="flex items-center justify-between gap-4 py-5">
              <p className="text-xs text-muted-foreground">
                {history.length === 0
                  ? 'This project hasn’t been scanned yet.'
                  : 'The saved scan couldn’t be loaded.'}
              </p>
              <button
                className="shrink-0 rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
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

        <footer className="flex items-center justify-between gap-2 border-t border-border bg-card-subtle px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            className="text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-45"
            disabled={busy || isScanning}
            onClick={onRunScan}
          >
            {isScanning ? 'Scanning…' : 'Rescan'}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-md border border-border-strong bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-background disabled:opacity-45"
              disabled={!currentSummary}
              onClick={onOpenAI}
            >
              Ask AI
            </button>
            <button
              type="button"
              className="rounded-md bg-foreground px-3.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-45"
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
