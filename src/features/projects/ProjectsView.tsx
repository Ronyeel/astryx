/**
 * Registered project list with per-project kebab actions and inline removal confirmation.
 */
import { useEffect, useRef, useState } from 'react';
import { MoreVerticalIcon } from '@/components/ui/Icons';
import type { Project } from '@/lib/projects';

export type ProjectsViewProps = {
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
};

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
}: ProjectsViewProps) {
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
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="btn btn-secondary"
            type="button"
            onClick={onOpenGitHubImport}
            disabled={busy || hasRunningAnalysis || hasRuntimeError}
          >
            {githubConnected ? 'GitHub repos' : 'Sign in with GitHub'}
          </button>
          <button
            className="btn btn-primary"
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
              className="btn btn-secondary mt-4"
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
                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                    {confirmRemoveId === project.id ? (
                      <>
                        <span className="w-full text-xs text-muted-foreground sm:w-auto">
                          Remove from list? Files stay untouched.
                        </span>
                        <button
                          className="btn btn-sm btn-danger"
                          type="button"
                          disabled={busy || hasRunningAnalysis}
                          onClick={() => onRemoveProject(project.id)}
                        >
                          Remove
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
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
                            className="btn btn-sm btn-secondary"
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
                            className={`btn-icon ${isMenuOpen ? 'bg-card text-foreground' : ''}`}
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
                                className="menu-item"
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
                                className="menu-item"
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
                                className="menu-item text-rose-300 hover:bg-rose-950/40"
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
