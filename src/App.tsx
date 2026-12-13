import { useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { addProject, listProjects, openProject, removeProject, type Project } from '@/lib/projects';
import { getAppInfo, isDesktopRuntime, type AppInfo } from '@/lib/tauri';

export default function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktopRuntime()) {
      setRuntimeError('Open ASTRYX with pnpm tauri:dev to connect to the desktop runtime.');
      setLoadingProjects(false);
      return;
    }

    void getAppInfo()
      .then(setAppInfo)
      .catch(() => setRuntimeError('The desktop bridge could not reach local storage.'));

    void listProjects()
      .then(setProjects)
      .catch((error: unknown) => setProjectError(readErrorMessage(error)))
      .finally(() => setLoadingProjects(false));
  }, []);

  async function handleAddProject() {
    setBusy(true);
    setProjectError(null);
    try {
      const selectedPath = await openDialog({
        directory: true,
        multiple: false,
        title: 'Add a local project',
      });
      if (typeof selectedPath !== 'string') return;

      const project = await addProject(selectedPath);
      setProjects(await listProjects());
      setActiveProject(project);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenProject(id: string) {
    setBusy(true);
    setProjectError(null);
    try {
      const project = await openProject(id);
      setActiveProject(project);
      setProjects(await listProjects());
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveProject(id: string) {
    setBusy(true);
    setProjectError(null);
    try {
      await removeProject(id);
      setProjects(await listProjects());
      if (activeProject?.id === id) setActiveProject(null);
      setConfirmRemoveId(null);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <section className="mx-auto min-h-screen max-w-5xl px-8 py-10">
        <header className="border-b border-border pb-6">
          <p className="text-xs font-medium tracking-[0.24em] text-muted-foreground">
            LOCAL CODE INTELLIGENCE
          </p>
          <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-4xl font-semibold tracking-tight">ASTRYX</h1>
              <p className="mt-2 text-sm text-muted-foreground">
                Understand your codebase. Keep your code yours.
              </p>
            </div>
            <p className="text-xs text-muted-foreground" role="status">
              {runtimeError ??
                (appInfo
                  ? `Desktop connected · SQLite ${appInfo.storageState}`
                  : 'Connecting to desktop…')}
            </p>
          </div>
        </header>

        <section className="py-8" aria-labelledby="projects-heading">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 id="projects-heading" className="text-xl font-semibold">
                Projects
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Local folders registered with ASTRYX.
              </p>
            </div>
            <button
              className="rounded-md border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-border disabled:cursor-not-allowed disabled:opacity-50"
              type="button"
              onClick={() => void handleAddProject()}
              disabled={busy || Boolean(runtimeError)}
            >
              Add project
            </button>
          </div>

          {projectError && (
            <p
              className="mt-5 rounded-md border border-border bg-card px-4 py-3 text-sm"
              role="alert"
            >
              {projectError}
            </p>
          )}

          <div className="mt-5 overflow-hidden rounded-md border border-border">
            {loadingProjects ? (
              <p className="px-4 py-6 text-sm text-muted-foreground">Loading projects…</p>
            ) : projects.length === 0 ? (
              <div className="px-4 py-8">
                <p className="text-sm font-medium">No projects yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Add a local folder to keep it in your project list.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {projects.map((project) => (
                  <li
                    key={project.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-4"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{project.displayName}</p>
                      <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                        {project.rootPath}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {confirmRemoveId === project.id ? (
                        <>
                          <span className="text-xs text-muted-foreground">Remove from ASTRYX?</span>
                          <button
                            className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border disabled:opacity-50"
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRemoveProject(project.id)}
                          >
                            Remove
                          </button>
                          <button
                            className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border"
                            type="button"
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border disabled:opacity-50"
                            type="button"
                            disabled={busy}
                            onClick={() => void handleOpenProject(project.id)}
                          >
                            Open
                          </button>
                          <button
                            className="rounded border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-border disabled:opacity-50"
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmRemoveId(project.id)}
                          >
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {activeProject && (
          <section className="rounded-md border border-border bg-card p-5" aria-live="polite">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Selected project
            </p>
            <h2 className="mt-2 text-lg font-semibold">{activeProject.displayName}</h2>
            <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
              {activeProject.rootPath}
            </p>
            <p className="mt-4 border-t border-border pt-4 text-sm text-muted-foreground">
              Project is registered. Repository analysis will be available in a later step.
            </p>
          </section>
        )}
      </section>
    </main>
  );
}

function readErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return 'The project operation could not be completed.';
}
