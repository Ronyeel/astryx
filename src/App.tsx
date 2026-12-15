import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { addProject, listProjects, openProject, removeProject, type Project } from '@/lib/projects';
import {
  analyzeProject,
  cancelAnalysis,
  getAnalysis,
  listAnalysisHistory,
  type AnalysisHistoryItem,
  type AnalysisSummary,
  type AnalysisProgressEvent,
} from '@/lib/analysis';
import { readErrorMessage } from '@/lib/format';
import type { MapFocusContext } from '@/lib/gemini';
import { getAppInfo, isDesktopRuntime } from '@/lib/tauri';
import { RefreshIcon, TabIcon } from '@/components/architecture-map/Icons';
import { OverviewModal, ProjectsView } from '@/components/workspace/AnalysisViews';
import brandLogo from '@/assets/brand/astryx-logo.webp';

const AIWorkspace = lazy(() =>
  import('@/components/AIWorkspace').then((module) => ({ default: module.AIWorkspace })),
);
const ArchitectureMap = lazy(() => import('@/components/architecture-map/ArchitectureMap'));
const GitHubImportModal = lazy(() =>
  import('@/components/workspace/GitHubImportModal').then((module) => ({
    default: module.GitHubImportModal,
  })),
);

type WorkspacePage = 'projects' | 'map' | 'ai';

const workspacePages: { id: WorkspacePage; label: string }[] = [
  { id: 'projects', label: 'Projects' },
  { id: 'map', label: 'Map' },
  { id: 'ai', label: 'AI' },
];

export default function App() {
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [analysisProjectId, setAnalysisProjectId] = useState<string | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgressEvent | null>(null);
  const [analysisSummary, setAnalysisSummary] = useState<AnalysisSummary | null>(null);
  const [analysisHistory, setAnalysisHistory] = useState<AnalysisHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [activePage, setActivePage] = useState<WorkspacePage>('projects');
  const [overviewProjectId, setOverviewProjectId] = useState<string | null>(null);
  const [githubImportOpen, setGithubImportOpen] = useState(false);
  const [githubConnected, setGithubConnected] = useState(false);
  const [mapFocus, setMapFocus] = useState<MapFocusContext | null>(null);
  const projectRequestIdRef = useRef(0);

  useEffect(() => {
    if (!isDesktopRuntime()) {
      setRuntimeError('Open ASTRYX with pnpm tauri:dev to connect to the desktop runtime.');
      setLoadingProjects(false);
      return;
    }

    void getAppInfo().catch(() =>
      setRuntimeError('The desktop bridge could not reach local storage.'),
    );

    void import('@/lib/supabase')
      .then((module) => {
        void module.initGoogleAuthListener();
        setGithubConnected(Boolean(module.getGitHubAccessToken()));
        module.subscribeGoogleAuth(
          () => {
            const connected = Boolean(module.getGitHubAccessToken());
            setGithubConnected(connected);
          },
          () => undefined,
        );
      })
      .catch(() => undefined);

    void listProjects()
      .then(setProjects)
      .catch((error: unknown) => setProjectError(readErrorMessage(error)))
      .finally(() => setLoadingProjects(false));
  }, []);

  async function handleAddProject() {
    setBusy(true);
    setProjectError(null);
    let addedProjectId: string | null = null;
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
      setActivePage('map');
      setMapFocus(null);
      setAnalysisSummary(null);
      setAnalysisHistory([]);
      addedProjectId = project.id;
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }

    if (addedProjectId) {
      void handleAnalyzeProject(addedProjectId);
    }
  }

  async function handleGitHubButtonClick() {
    if (githubConnected) {
      setGithubImportOpen(true);
      return;
    }
    setProjectError(null);
    try {
      const module = await import('@/lib/supabase');
      if (module.getGitHubAccessToken()) {
        setGithubConnected(true);
        setGithubImportOpen(true);
        return;
      }
      await module.signInWithGitHub(true);
      setGithubImportOpen(true);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    }
  }

  async function handleGitHubImported(project: Project) {
    setGithubImportOpen(false);
    setProjectError(null);
    setProjects(await listProjects());
    setActiveProject(project);
    setActivePage('map');
    setMapFocus(null);
    setAnalysisSummary(null);
    setAnalysisHistory([]);
    void handleAnalyzeProject(project.id);
  }

  async function handleOpenProject(
    id: string,
    options?: { targetPage?: WorkspacePage; skipAutoScan?: boolean },
  ) {
    const requestId = ++projectRequestIdRef.current;
    const nextPage = options?.targetPage ?? 'map';
    setBusy(true);
    setProjectError(null);
    let shouldAutoScan = false;
    try {
      const project = await openProject(id);
      if (requestId !== projectRequestIdRef.current) return;
      setActiveProject(project);
      setActivePage(nextPage);
      setMapFocus(null);
      setProjects(await listProjects());
      if (requestId !== projectRequestIdRef.current) return;
      setAnalysisSummary(null);
      setAnalysisHistory([]);
      setHistoryLoading(true);
      const history = await listAnalysisHistory(project.id);
      if (requestId !== projectRequestIdRef.current) return;
      setAnalysisHistory(history);
      if (history[0]) {
        const latest = await getAnalysis(project.id, history[0].id);
        if (requestId === projectRequestIdRef.current) setAnalysisSummary(latest);
      } else if (!options?.skipAutoScan) {
        shouldAutoScan = true;
      }
    } catch (error) {
      if (requestId === projectRequestIdRef.current) setProjectError(readErrorMessage(error));
    } finally {
      if (requestId === projectRequestIdRef.current) {
        setHistoryLoading(false);
        setBusy(false);
      }
    }

    if (shouldAutoScan && requestId === projectRequestIdRef.current) {
      void handleAnalyzeProject(id);
    }
  }

  function handleViewOverview(id: string) {
    setOverviewProjectId(id);
    if (activeProject?.id !== id) {
      void handleOpenProject(id, { targetPage: 'projects' });
    }
  }

  async function handleRescanProject(id: string) {
    if (activeProject?.id !== id) {
      await handleOpenProject(id, { targetPage: 'projects', skipAutoScan: true });
    }
    void handleAnalyzeProject(id);
  }

  async function handleRemoveProject(id: string) {
    setBusy(true);
    setProjectError(null);
    try {
      await removeProject(id);
      setProjects(await listProjects());
      if (activeProject?.id === id) {
        setActiveProject(null);
        setActivePage('projects');
        setOverviewProjectId(null);
        setMapFocus(null);
        setAnalysisSummary(null);
        setAnalysisHistory([]);
      }
      if (overviewProjectId === id) setOverviewProjectId(null);
      setConfirmRemoveId(null);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleAnalyzeProject(targetProjectId?: string) {
    const projectId = targetProjectId ?? activeProject?.id;
    if (!projectId || analysisProjectId) return;

    setProjectError(null);
    setAnalysisSummary(null);
    setAnalysisProgress({
      projectId,
      phase: 'discovering',
      processedFiles: 0,
      totalFiles: 0,
      symbolsFound: 0,
    });
    setAnalysisProjectId(projectId);
    try {
      const unlisten = await listen<AnalysisProgressEvent>('analysis-progress', ({ payload }) => {
        if (payload.projectId === projectId) setAnalysisProgress(payload);
      });
      try {
        const summary = await analyzeProject(projectId);
        setAnalysisSummary(summary);
        setAnalysisHistory(await listAnalysisHistory(projectId));
      } finally {
        unlisten();
      }
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setAnalysisProjectId(null);
    }
  }

  async function handleOpenAnalysis(analysisId: string) {
    if (!activeProject) return;
    const requestId = ++projectRequestIdRef.current;
    setHistoryLoading(true);
    setProjectError(null);
    try {
      const summary = await getAnalysis(activeProject.id, analysisId);
      if (requestId !== projectRequestIdRef.current) return;
      setAnalysisSummary(summary);
    } catch (error) {
      if (requestId === projectRequestIdRef.current) setProjectError(readErrorMessage(error));
    } finally {
      if (requestId === projectRequestIdRef.current) setHistoryLoading(false);
    }
  }

  async function handleCancelAnalysis() {
    if (!analysisProjectId) return;
    try {
      await cancelAnalysis(analysisProjectId);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    }
  }

  const isMapPage = activePage === 'map';
  const isAiPage = activePage === 'ai';
  const isFullHeightPage = isMapPage || isAiPage;
  const isScanningActiveProject = Boolean(activeProject && analysisProjectId === activeProject.id);

  useEffect(() => {
    const pageLabel = workspacePages.find((page) => page.id === activePage)?.label ?? 'Projects';
    const focusName = mapFocus?.selectedPath
      ? (mapFocus.selectedPath.split('/').at(-1) ?? mapFocus.selectedPath)
      : mapFocus?.selectedFolder
        ? `${mapFocus.selectedFolder.split('/').at(-1) ?? mapFocus.selectedFolder}/`
        : null;
    const nextTitle = activeProject
      ? `${activeProject.displayName} - ASTRYX - ${focusName ?? pageLabel}`
      : 'ASTRYX';

    document.title = nextTitle;
    if (isDesktopRuntime()) {
      void getCurrentWindow()
        .setTitle(nextTitle)
        .catch(() => undefined);
    }
  }, [activePage, activeProject, mapFocus]);

  useEffect(() => {
    const pageLabel = workspacePages.find((page) => page.id === activePage)?.label ?? 'Projects';
    const focusName = mapFocus?.selectedPath
      ? (mapFocus.selectedPath.split('/').at(-1) ?? mapFocus.selectedPath)
      : mapFocus?.selectedFolder
        ? `${mapFocus.selectedFolder.split('/').at(-1) ?? mapFocus.selectedFolder}/`
        : null;
    const nextTitle = activeProject
      ? `${activeProject.displayName} - ASTRYX - ${focusName ?? pageLabel}`
      : 'ASTRYX';

    document.title = nextTitle;
    if (isDesktopRuntime()) {
      void getCurrentWindow()
        .setTitle(nextTitle)
        .catch(() => undefined);
    }
  }, [activePage, activeProject, mapFocus]);

  return (
    <main
      className={`flex w-full flex-col bg-background text-foreground ${isFullHeightPage ? 'h-dvh overflow-hidden' : 'min-h-dvh'}`}
    >
      <header className="sticky top-0 z-30 shrink-0 bg-card-subtle pt-[env(safe-area-inset-top)]">
        {/* Slim workbench title bar */}
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border px-3 py-1.5 sm:px-4 md:h-10 md:flex-nowrap md:py-0">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setActivePage(activeProject ? 'map' : 'projects')}
              className="flex shrink-0 items-center gap-1.5 rounded py-0.5 pr-1 text-left hover:text-foreground"
              title="ASTRYX"
            >
              <img className="h-5 w-5 object-contain" src={brandLogo} alt="" />
              <span className="text-xs font-semibold tracking-tight">ASTRYX</span>
            </button>
            {activeProject && (
              <>
                <span className="text-border-strong select-none text-xs" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  onClick={() => setActivePage('projects')}
                  className="min-w-0 max-w-36 truncate rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-card hover:text-foreground sm:max-w-64"
                  title={activeProject.rootPath}
                >
                  {activeProject.displayName}
                </button>
              </>
            )}
          </div>

          {isMapPage && (
            <div
              id="map-node-search-slot"
              className="order-last w-full min-w-0 md:order-none md:mx-2 md:w-auto md:max-w-lg md:flex-1"
              aria-label="Search map nodes"
            />
          )}

          <div className="flex shrink-0 items-center gap-2">
            {activeProject && (
              <button
                className="inline-flex items-center gap-1.5 rounded border border-border bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground disabled:opacity-45"
                type="button"
                aria-label={isScanningActiveProject ? 'Scanning project' : 'Rescan project'}
                title={isScanningActiveProject ? 'Scanning project' : 'Rescan project'}
                onClick={() => void handleAnalyzeProject()}
                disabled={busy || Boolean(analysisProjectId)}
              >
                <RefreshIcon
                  className={`h-3 w-3 ${isScanningActiveProject ? 'animate-spin' : ''}`}
                />
                <span className="hidden sm:inline">
                  {isScanningActiveProject ? 'Scanning' : 'Rescan'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* VS Code-style flush editor tab bar (equal-width touch targets on mobile) */}
        <nav
          className="flex h-10 items-stretch overflow-x-auto bg-card-subtle sm:h-9"
          role="tablist"
          aria-label="Workspace tabs"
        >
          {workspacePages.map((page) => {
            const current = activePage === page.id;
            const disabled = page.id !== 'projects' && !activeProject;
            return (
              <button
                key={page.id}
                role="tab"
                type="button"
                aria-selected={current}
                aria-current={current ? 'page' : undefined}
                disabled={disabled}
                onClick={() => setActivePage(page.id)}
                className={`group relative flex flex-1 shrink-0 items-center justify-center gap-2 border-r border-b px-3 text-xs font-medium transition-colors sm:flex-none sm:justify-start sm:px-3.5 ${
                  current
                    ? 'border-r-border border-b-background bg-background text-foreground'
                    : 'border-r-border border-b-border bg-card-subtle text-muted-foreground hover:bg-card hover:text-foreground'
                } disabled:opacity-35 disabled:hover:bg-card-subtle disabled:hover:text-muted-foreground`}
              >
                {current && (
                  <span
                    className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-accent"
                    aria-hidden="true"
                  />
                )}
                <TabIcon
                  name={page.id}
                  className={`h-3.5 w-3.5 shrink-0 ${current ? 'text-accent' : 'text-muted-foreground group-hover:text-foreground'}`}
                />
                <span>{page.label}</span>
              </button>
            );
          })}
          <div
            className="hidden min-w-4 flex-1 border-b border-border bg-card-subtle sm:block"
            aria-hidden="true"
          />
        </nav>
      </header>

      {runtimeError && (
        <div
          className="border-b border-border bg-card-subtle px-4 py-2 text-xs text-muted-foreground"
          role="status"
        >
          {runtimeError}
        </div>
      )}

      {isScanningActiveProject && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2"
          role="status"
          aria-live="polite"
        >
          <div className="flex min-w-48 flex-1 items-center gap-3">
            <span className="text-xs font-medium text-foreground">
              {analysisProgress?.phase === 'parsing'
                ? `Indexing ${analysisProgress.processedFiles.toLocaleString()} of ${analysisProgress.totalFiles.toLocaleString()} files`
                : `Discovering source files${analysisProgress?.processedFiles ? ` (${analysisProgress.processedFiles.toLocaleString()})` : '…'}`}
            </span>
            {analysisProgress?.phase === 'parsing' && (
              <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
                {analysisProgress.symbolsFound.toLocaleString()} symbols
              </span>
            )}
            <div className="h-1 max-w-xs flex-1 overflow-hidden rounded-full bg-border">
              {analysisProgress?.phase === 'parsing' ? (
                <div
                  className="h-full bg-accent transition-[width] duration-150"
                  style={{
                    width: `${Math.min(100, Math.round((analysisProgress.processedFiles / Math.max(analysisProgress.totalFiles, 1)) * 100))}%`,
                  }}
                />
              ) : (
                <div className="h-full w-1/3 bg-accent/70" />
              )}
            </div>
          </div>
          <button
            className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
            type="button"
            onClick={() => void handleCancelAnalysis()}
          >
            Cancel
          </button>
        </div>
      )}

      <section
        className={
          isMapPage
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden sm:px-2 sm:py-2 md:px-3'
            : isAiPage
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : 'mx-auto w-full max-w-5xl flex-1 px-3 py-5 sm:px-6 lg:py-8'
        }
      >
        {projectError && (
          <div
            className="mb-5 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-950/20 px-4 py-3 text-sm text-rose-200"
            role="alert"
          >
            <span>{projectError}</span>
            {activeProject && !analysisProjectId && (
              <button
                type="button"
                className="rounded-md border border-rose-500/40 px-2.5 py-1 text-xs font-medium text-rose-100 hover:bg-rose-950/40"
                onClick={() => void handleOpenProject(activeProject.id)}
              >
                Retry
              </button>
            )}
          </div>
        )}

        <ProjectsView
          hidden={activePage !== 'projects'}
          loadingProjects={loadingProjects}
          projects={projects}
          activeProjectId={activeProject?.id ?? null}
          confirmRemoveId={confirmRemoveId}
          busy={busy}
          githubConnected={githubConnected}
          hasRunningAnalysis={Boolean(analysisProjectId)}
          hasRuntimeError={Boolean(runtimeError)}
          onAddProject={() => void handleAddProject()}
          onOpenGitHubImport={() => void handleGitHubButtonClick()}
          onOpenProject={(id) => void handleOpenProject(id)}
          onViewOverview={handleViewOverview}
          onRescanProject={(id) => void handleRescanProject(id)}
          onConfirmRemove={setConfirmRemoveId}
          onRemoveProject={(id) => void handleRemoveProject(id)}
        />

        {activeProject && activePage !== 'projects' && (
          <div
            className={isFullHeightPage ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : ''}
            aria-live="polite"
          >
            {!analysisSummary &&
              !historyLoading &&
              !isScanningActiveProject &&
              activePage !== 'ai' && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card px-5 py-4">
                  <p className="text-sm text-muted-foreground">
                    {analysisHistory.length === 0
                      ? 'No scan has been saved for this project yet.'
                      : 'The saved scan could not be loaded.'}
                  </p>
                  <button
                    className="rounded-md bg-foreground px-3.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                    type="button"
                    onClick={() => void handleAnalyzeProject()}
                    disabled={Boolean(analysisProjectId) || busy}
                  >
                    Run scan
                  </button>
                </div>
              )}

            {analysisSummary?.projectId === activeProject.id && (
              <>
                {activePage === 'ai' && (
                  <Suspense
                    fallback={
                      <p
                        className="rounded-lg border border-border bg-card px-4 py-5 text-sm text-muted-foreground"
                        role="status"
                      >
                        Loading Architecture AI…
                      </p>
                    }
                  >
                    <AIWorkspace
                      projectId={activeProject.id}
                      analysisId={analysisSummary.analysisId}
                      projectName={activeProject.displayName}
                      mapSelectedPath={mapFocus?.selectedPath ?? null}
                      mapFocus={mapFocus}
                    />
                  </Suspense>
                )}

                {activePage === 'map' && (
                  <Suspense
                    fallback={
                      <p
                        className="mt-4 rounded-lg border border-border bg-card px-4 py-5 text-sm text-muted-foreground"
                        role="status"
                      >
                        Loading dependency map…
                      </p>
                    }
                  >
                    <ArchitectureMap
                      key={analysisSummary.analysisId}
                      projectId={activeProject.id}
                      analysisId={analysisSummary.analysisId}
                      onFocusChange={setMapFocus}
                    />
                  </Suspense>
                )}
              </>
            )}

            {activePage === 'ai' &&
              analysisSummary?.projectId !== activeProject.id &&
              !isScanningActiveProject && (
                <section className="mx-auto mt-8 w-full max-w-lg rounded-lg border border-border bg-card p-6">
                  <h2 className="text-base font-semibold">Scan required for AI analysis</h2>
                  <p className="mt-1.5 max-w-xl text-sm leading-6 text-muted-foreground">
                    Run a local scan first so ASTRYX can answer questions using your project&apos;s
                    dependency graph and source evidence.
                  </p>
                  <button
                    className="mt-4 rounded-md bg-foreground px-3.5 py-2 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                    type="button"
                    onClick={() => void handleAnalyzeProject()}
                    disabled={Boolean(analysisProjectId) || busy}
                  >
                    Scan project
                  </button>
                </section>
              )}
          </div>
        )}
      </section>

      {githubImportOpen && (
        <Suspense fallback={null}>
          <GitHubImportModal
            open={githubImportOpen}
            busy={busy || Boolean(analysisProjectId)}
            onClose={() => setGithubImportOpen(false)}
            onImported={(project) => void handleGitHubImported(project)}
          />
        </Suspense>
      )}

      <OverviewModal
        open={Boolean(overviewProjectId)}
        project={
          overviewProjectId
            ? (projects.find((p) => p.id === overviewProjectId) ??
              (activeProject?.id === overviewProjectId ? activeProject : null))
            : null
        }
        summary={analysisSummary}
        history={activeProject?.id === overviewProjectId ? analysisHistory : []}
        historyLoading={
          historyLoading || (Boolean(overviewProjectId) && activeProject?.id !== overviewProjectId)
        }
        isScanning={Boolean(overviewProjectId && analysisProjectId === overviewProjectId)}
        busy={busy || Boolean(analysisProjectId)}
        onClose={() => setOverviewProjectId(null)}
        onOpenMap={() => {
          setOverviewProjectId(null);
          setActivePage('map');
        }}
        onOpenAI={() => {
          setOverviewProjectId(null);
          setActivePage('ai');
        }}
        onRunScan={() => void handleAnalyzeProject(overviewProjectId ?? undefined)}
        onOpenAnalysis={(id) => void handleOpenAnalysis(id)}
      />

      {githubImportOpen && (
        <Suspense fallback={null}>
          <GitHubImportModal
            open={githubImportOpen}
            busy={busy || Boolean(analysisProjectId)}
            onClose={() => setGithubImportOpen(false)}
            onImported={(project) => void handleGitHubImported(project)}
          />
        </Suspense>
      )}

      <OverviewModal
        open={Boolean(overviewProjectId)}
        project={
          overviewProjectId
            ? (projects.find((p) => p.id === overviewProjectId) ??
              (activeProject?.id === overviewProjectId ? activeProject : null))
            : null
        }
        summary={analysisSummary}
        history={activeProject?.id === overviewProjectId ? analysisHistory : []}
        historyLoading={
          historyLoading || (Boolean(overviewProjectId) && activeProject?.id !== overviewProjectId)
        }
        isScanning={Boolean(overviewProjectId && analysisProjectId === overviewProjectId)}
        busy={busy || Boolean(analysisProjectId)}
        onClose={() => setOverviewProjectId(null)}
        onOpenMap={() => {
          setOverviewProjectId(null);
          setActivePage('map');
        }}
        onOpenAI={() => {
          setOverviewProjectId(null);
          setActivePage('ai');
        }}
        onRunScan={() => void handleAnalyzeProject(overviewProjectId ?? undefined)}
        onOpenAnalysis={(id) => void handleOpenAnalysis(id)}
      />
    </main>
  );
}
