import { lazy, Suspense, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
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
import { getAppInfo, isDesktopRuntime } from '@/lib/tauri';
import { RefreshIcon } from '@/components/architecture-map/Icons';
import brandLogo from '@/assets/brand/astryx-logo.webp';
import { AIWorkspace } from '@/components/AIWorkspace';

const ArchitectureMap = lazy(() => import('@/components/ArchitectureMap'));

type WorkspacePage = 'projects' | 'overview' | 'map' | 'ai' | 'structure' | 'symbols' | 'history';

const workspacePages: { id: WorkspacePage; label: string }[] = [
  { id: 'projects', label: 'Projects' },
  { id: 'overview', label: 'Overview' },
  { id: 'map', label: 'Map' },
  { id: 'ai', label: 'AI assistant' },
  { id: 'structure', label: 'Structure' },
  { id: 'symbols', label: 'Files & symbols' },
  { id: 'history', label: 'History' },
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

  useEffect(() => {
    if (!isDesktopRuntime()) {
      setRuntimeError('Open ASTRYX with pnpm tauri:dev to connect to the desktop runtime.');
      setLoadingProjects(false);
      return;
    }

    void getAppInfo().catch(() =>
      setRuntimeError('The desktop bridge could not reach local storage.'),
    );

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
      setActivePage('overview');
      setAnalysisSummary(null);
      setAnalysisHistory([]);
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
      setActivePage('overview');
      setProjects(await listProjects());
      setAnalysisSummary(null);
      setAnalysisHistory([]);
      setHistoryLoading(true);
      const history = await listAnalysisHistory(project.id);
      setAnalysisHistory(history);
      if (history[0]) setAnalysisSummary(await getAnalysis(project.id, history[0].id));
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setHistoryLoading(false);
      setBusy(false);
    }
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
        setAnalysisSummary(null);
        setAnalysisHistory([]);
      }
      setConfirmRemoveId(null);
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleAnalyzeProject() {
    if (!activeProject || analysisProjectId) return;

    const projectId = activeProject.id;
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
    setHistoryLoading(true);
    setProjectError(null);
    try {
      setAnalysisSummary(await getAnalysis(activeProject.id, analysisId));
      setActivePage('overview');
    } catch (error) {
      setProjectError(readErrorMessage(error));
    } finally {
      setHistoryLoading(false);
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

  return (
    <main className="min-h-dvh w-full bg-background text-foreground">
      <section
        className={`w-full ${activePage === 'map' ? 'h-dvh overflow-hidden px-2 py-2 sm:px-3 lg:px-3' : 'min-h-dvh px-3 py-4 sm:px-5 lg:px-7 lg:py-5'}`}
      >
        <header
          className={`border-b border-border ${activePage === 'map' ? 'flex min-h-11 items-center gap-2 pb-2 sm:gap-4' : 'pb-6'}`}
        >
          {activePage === 'map' ? (
            <>
              <div className="flex min-w-0 items-center gap-4">
                <div className="flex shrink-0 items-center gap-2">
                  <img className="h-7 w-7 object-contain" src={brandLogo} alt="" />
                  <h1 className="text-lg font-semibold tracking-tight">ASTRYX</h1>
                </div>
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  {activeProject?.displayName ?? 'Local code intelligence'}
                </span>
              </div>
              <div
                id="map-node-search-slot"
                className="mx-1 min-w-0 flex-1 sm:mx-3"
                aria-label="Search map nodes"
              />
              <div className="flex shrink-0 items-center gap-2">
                <nav className="flex items-center gap-1" aria-label="Project navigation">
                  <button
                    className="rounded border border-border px-2.5 py-1.5 text-xs hover:bg-card"
                    type="button"
                    onClick={() => setActivePage('overview')}
                  >
                    Overview
                  </button>
                  <button
                    className="rounded border border-border px-2.5 py-1.5 text-xs hover:bg-card"
                    type="button"
                    onClick={() => setActivePage('projects')}
                  >
                    Projects
                  </button>
                </nav>
                <button
                  className="rounded border border-border p-1.5 text-muted-foreground hover:bg-card hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                  type="button"
                  aria-label={
                    analysisProjectId === activeProject?.id ? 'Scanning project' : 'Scan again'
                  }
                  title={
                    analysisProjectId === activeProject?.id ? 'Scanning project' : 'Scan again'
                  }
                  onClick={() => void handleAnalyzeProject()}
                  disabled={!activeProject || busy || Boolean(analysisProjectId)}
                >
                  <RefreshIcon className="h-4 w-4" />
                </button>
                {runtimeError && (
                  <p
                    className="hidden truncate text-xs text-muted-foreground sm:block"
                    role="status"
                  >
                    {runtimeError}
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
                <div>
                  <p className="text-xs font-medium tracking-[0.2em] text-muted-foreground">
                    LOCAL CODE INTELLIGENCE
                  </p>
                  <div className="mt-2 flex items-center gap-3">
                    <img className="h-12 w-12 object-contain" src={brandLogo} alt="" />
                    <h1 className="text-3xl font-semibold tracking-tight">ASTRYX</h1>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Understand your codebase. Keep your code yours.
                  </p>
                </div>
                <nav
                  className="flex max-w-full flex-wrap items-center gap-1"
                  aria-label="Main navigation"
                >
                  {workspacePages.map((page) => {
                    const current = activePage === page.id;
                    return (
                      <button
                        key={page.id}
                        className={`rounded-md border px-3 py-2 text-sm transition-colors ${
                          current
                            ? 'border-border bg-card text-foreground'
                            : 'border-transparent text-muted-foreground hover:border-border hover:bg-card hover:text-foreground'
                        } disabled:cursor-not-allowed disabled:opacity-40`}
                        type="button"
                        aria-current={current ? 'page' : undefined}
                        disabled={page.id !== 'projects' && !activeProject}
                        onClick={() => setActivePage(page.id)}
                      >
                        {page.label}
                      </button>
                    );
                  })}
                </nav>
              </div>
              {runtimeError && (
                <p className="mt-3 text-xs text-muted-foreground" role="status">
                  {runtimeError}
                </p>
              )}
            </>
          )}
        </header>

        <div
          className={`grid grid-cols-1 gap-4 ${activePage === 'map' ? 'mt-3 h-[calc(100dvh-5rem)] min-h-0' : 'mt-5'}`}
        >
          <div
            className={`min-w-0 ${activePage === 'map' ? 'h-full min-h-0 overflow-hidden' : ''}`}
          >
            {!activeProject && activePage !== 'projects' && (
              <section className="mt-8 rounded-md border border-border bg-card px-6 py-8 sm:px-8">
                <p
                  className={`text-xs font-medium uppercase tracking-wide text-muted-foreground ${activePage === 'map' ? 'sr-only' : ''}`}
                >
                  Get started
                </p>
                <h2 className="mt-2 text-xl font-semibold">Choose a project to explore</h2>
                <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                  Add a local folder to scan it on this device. Your project files are never
                  changed.
                </p>
                <ol className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
                  <OnboardingStep
                    number="1"
                    title="Add a folder"
                    detail="Choose a local project."
                  />
                  <OnboardingStep number="2" title="Scan" detail="Index supported source files." />
                  <OnboardingStep
                    number="3"
                    title="Explore"
                    detail="Review the map and findings."
                  />
                </ol>
                <button
                  className="mt-6 rounded-md border border-border bg-background px-4 py-2 text-sm font-medium hover:bg-border disabled:opacity-50"
                  type="button"
                  onClick={() => void handleAddProject()}
                  disabled={busy || Boolean(runtimeError)}
                >
                  Add a local project
                </button>
              </section>
            )}

            {projectError && (
              <div
                className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card px-4 py-3 text-sm"
                role="alert"
              >
                <span>{projectError}</span>
                {activeProject && !analysisProjectId && (
                  <button
                    type="button"
                    className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border"
                    onClick={() => void handleOpenProject(activeProject.id)}
                  >
                    Retry loading project
                  </button>
                )}
              </div>
            )}

            <section
              className="py-8"
              aria-labelledby="projects-heading"
              hidden={activePage !== 'projects'}
            >
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 id="projects-heading" className="text-xl font-semibold tracking-tight">
                    Projects
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Your local code folders. Analysis stays on this device.
                  </p>
                </div>
                <button
                  className="rounded-md border border-border bg-card px-4 py-2 text-sm font-medium hover:bg-border disabled:cursor-not-allowed disabled:opacity-50"
                  type="button"
                  onClick={() => void handleAddProject()}
                  disabled={busy || Boolean(analysisProjectId) || Boolean(runtimeError)}
                >
                  Add project
                </button>
              </div>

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
                        className={`flex flex-wrap items-center justify-between gap-4 px-4 py-4 ${activeProject?.id === project.id ? 'bg-card' : ''}`}
                        aria-current={activeProject?.id === project.id ? 'true' : undefined}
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
                              <span className="text-xs text-muted-foreground">
                                Remove this folder from ASTRYX? Its files will stay untouched.
                              </span>
                              <button
                                className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border disabled:opacity-50"
                                type="button"
                                disabled={busy || Boolean(analysisProjectId)}
                                onClick={() => void handleRemoveProject(project.id)}
                              >
                                Remove project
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
                                disabled={
                                  busy ||
                                  Boolean(analysisProjectId) ||
                                  activeProject?.id === project.id
                                }
                                onClick={() => void handleOpenProject(project.id)}
                              >
                                {activeProject?.id === project.id
                                  ? 'Current project'
                                  : 'Open project'}
                              </button>
                              <button
                                className="rounded border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-border disabled:opacity-50"
                                type="button"
                                disabled={busy || Boolean(analysisProjectId)}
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
              <section
                className={`rounded-md border border-border bg-card ${activePage === 'map' ? 'mt-0 flex h-full min-h-0 flex-col overflow-hidden border-0 bg-transparent p-0' : 'mt-8 p-5'}`}
                aria-live="polite"
                hidden={activePage === 'projects'}
              >
                <p
                  className={`text-xs font-medium uppercase tracking-wide text-muted-foreground ${activePage === 'map' ? 'sr-only' : ''}`}
                  hidden={activePage === 'ai'}
                >
                  {workspacePages.find((page) => page.id === activePage)?.label ?? 'Project'}
                </p>
                <div
                  className={`flex flex-wrap items-start justify-between gap-4 ${activePage === 'map' || activePage === 'ai' ? 'hidden' : 'mt-2'}`}
                >
                  <div className="min-w-0">
                    <h2 className={`${activePage === 'map' ? 'text-sm' : 'text-lg'} font-semibold`}>
                      {activeProject.displayName}
                    </h2>
                    <p
                      className={`mt-1 break-all font-mono text-xs text-muted-foreground ${activePage === 'map' ? 'hidden xl:block' : ''}`}
                    >
                      {activeProject.rootPath}
                    </p>
                  </div>
                  <button
                    className={`rounded border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-border ${activePage === 'map' ? 'hidden' : ''}`}
                    type="button"
                    onClick={() => setActivePage('projects')}
                  >
                    Change project
                  </button>
                </div>
                {!analysisSummary && !historyLoading && activePage !== 'ai' && (
                  <p className="mt-4 rounded border border-border px-4 py-3 text-sm text-muted-foreground">
                    {analysisHistory.length === 0
                      ? 'No scan has been saved for this project yet. Start a scan to build its local map.'
                      : 'The saved scan could not be loaded. Retry loading the project or run a fresh scan.'}
                  </p>
                )}
                {(activePage === 'ai'
                  ? analysisProjectId === activeProject.id
                  : activePage !== 'map' || analysisProjectId === activeProject.id) && (
                  <div
                    className={`flex flex-wrap items-center gap-3 ${activePage === 'map' ? 'shrink-0 py-2' : activePage === 'ai' ? 'mt-0' : 'mt-4 border-t border-border pt-4'}`}
                  >
                    {activePage !== 'map' && activePage !== 'ai' && (
                      <button
                        className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-border disabled:cursor-not-allowed disabled:opacity-50"
                        type="button"
                        onClick={() => void handleAnalyzeProject()}
                        disabled={Boolean(analysisProjectId) || busy}
                      >
                        {analysisProjectId === activeProject.id
                          ? 'Scanning…'
                          : analysisHistory.length > 0
                            ? 'Scan again'
                            : 'Scan project'}
                      </button>
                    )}
                    {analysisProjectId === activeProject.id && (
                      <>
                        <div className="min-w-48 flex-1" role="status" aria-live="polite">
                          <p className="text-sm text-muted-foreground">
                            {analysisProgress?.phase === 'parsing'
                              ? `Scanning ${analysisProgress.processedFiles.toLocaleString()} of ${analysisProgress.totalFiles.toLocaleString()} files | ${analysisProgress.symbolsFound.toLocaleString()} symbols found`
                              : `Finding source files${analysisProgress?.processedFiles ? ` | ${analysisProgress.processedFiles.toLocaleString()} found` : '…'}`}
                          </p>
                          {analysisProgress?.phase === 'parsing' ? (
                            <progress
                              className="mt-2 h-1.5 w-full accent-foreground"
                              max={Math.max(analysisProgress.totalFiles, 1)}
                              value={analysisProgress.processedFiles}
                              aria-label="Scan progress"
                            />
                          ) : (
                            <progress
                              className="mt-2 h-1.5 w-full accent-foreground"
                              aria-label="Finding source files"
                            />
                          )}
                        </div>
                        <button
                          className="rounded-md border border-border px-3 py-2 text-sm text-muted-foreground hover:bg-border"
                          type="button"
                          onClick={() => void handleCancelAnalysis()}
                        >
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                )}

                {analysisSummary?.projectId === activeProject.id && (
                  <div
                    className={`${activePage === 'map' ? 'mt-0 flex min-h-0 flex-1 flex-col overflow-hidden' : activePage === 'ai' ? 'mt-0' : 'mt-5 border-t border-border pt-4'}`}
                    aria-live="polite"
                  >
                    {activePage === 'ai' && (
                      <AIWorkspace
                        projectId={activeProject.id}
                        analysisId={analysisSummary.analysisId}
                      />
                    )}

                    {activePage === 'overview' && (
                      <>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <h3 className="text-sm font-semibold">
                            {analysisSummary.cancelled ? 'Partial scan' : 'Latest scan'}
                          </h3>
                          <span className="text-xs text-muted-foreground">
                            {analysisSummary.truncated
                              ? 'Some results were limited for safety'
                              : 'Saved on this device'}
                          </span>
                        </div>
                        <p className="mt-2 text-sm text-muted-foreground">
                          A structural summary of supported JavaScript and TypeScript files. Source
                          code stays on this device.
                        </p>
                        <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded border border-border bg-border sm:grid-cols-3 xl:grid-cols-5">
                          <Metric label="Source files" value={analysisSummary.sourceFiles} />
                          <Metric label="Symbols" value={analysisSummary.symbolsFound} />
                          <Metric label="Files parsed" value={analysisSummary.filesAnalyzed} />
                          <Metric
                            label="Resolved links"
                            value={analysisSummary.internalDependencies}
                          />
                          <Metric label="Cycles" value={analysisSummary.circularDependencyGroups} />
                        </dl>
                        <div className="mt-5 grid gap-3 sm:grid-cols-2">
                          <InfoCard
                            title="Imports"
                            value={`${analysisSummary.externalImports.toLocaleString()} external / ${analysisSummary.unresolvedLocalImports.toLocaleString()} unresolved`}
                            detail="Unresolved relative paths can include aliases or package configuration not handled by this scan."
                          />
                          <InfoCard
                            title="Scan completed"
                            value={formatDate(analysisSummary.analyzedAt)}
                            detail={`${analysisSummary.visitedDirectories.toLocaleString()} directories visited / ${formatBytes(analysisSummary.totalSourceBytes)} inspected`}
                          />
                        </div>
                        <button
                          type="button"
                          className="mt-4 text-sm font-medium underline underline-offset-4 decoration-border hover:decoration-foreground"
                          onClick={() => setActivePage('map')}
                        >
                          Open dependency map
                        </button>
                      </>
                    )}

                    {activePage === 'symbols' && analysisSummary.sampleSymbols.length > 0 ? (
                      <section className="mt-5" aria-labelledby="symbols-heading">
                        <div className="flex items-baseline justify-between gap-3">
                          <h4 id="symbols-heading" className="text-sm font-semibold">
                            Functions and classes
                          </h4>
                          <span className="text-xs text-muted-foreground">
                            Showing {analysisSummary.sampleSymbols.length} of{' '}
                            {analysisSummary.symbolsFound.toLocaleString()}
                          </span>
                        </div>
                        <ul className="mt-2 max-h-72 divide-y divide-border overflow-auto rounded border border-border">
                          {analysisSummary.sampleSymbols.map((symbol) => (
                            <li
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
                              key={`${symbol.relativePath}:${symbol.startLine}:${symbol.name}`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span className="rounded bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                  {symbol.kind}
                                </span>
                                <span className="truncate font-medium">{symbol.name}</span>
                                {symbol.exported && (
                                  <span className="text-xs text-muted-foreground">exported</span>
                                )}
                              </span>
                              <span className="max-w-full truncate font-mono text-xs text-muted-foreground">
                                {symbol.relativePath}:{symbol.startLine}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : activePage === 'symbols' ? (
                      <p className="mt-5 rounded border border-border px-3 py-3 text-sm text-muted-foreground">
                        {analysisSummary.sourceFiles === 0
                          ? 'No supported JavaScript or TypeScript files were found.'
                          : 'No functions or classes were found in the supported source files.'}
                      </p>
                    ) : null}

                    {activePage === 'structure' && (
                      <section aria-labelledby="structure-heading">
                        <div className="flex flex-wrap items-baseline justify-between gap-3">
                          <div>
                            <h3 id="structure-heading" className="text-base font-semibold">
                              Structural checks
                            </h3>
                            <p className="mt-1 text-sm text-muted-foreground">
                              Measured patterns from resolved local imports and scan limits.
                            </p>
                          </div>
                          <span className="text-xs text-muted-foreground">
                            {analysisSummary.circularDependencyGroups} cycles detected
                          </span>
                        </div>
                        {(analysisSummary.oversizedFiles > 0 ||
                          analysisSummary.filesSkippedByLimit > 0 ||
                          analysisSummary.filesWithSyntaxErrors > 0 ||
                          analysisSummary.filesTimedOut > 0 ||
                          analysisSummary.filesUnavailable > 0) && (
                          <ul className="mt-4 divide-y divide-border rounded border border-border">
                            {analysisSummary.oversizedFiles > 0 && (
                              <li className="px-3 py-3 text-sm">
                                {analysisSummary.oversizedFiles} file(s) exceeded the 2 MB scan
                                limit.
                              </li>
                            )}
                            {analysisSummary.filesSkippedByLimit > 0 && (
                              <li className="px-3 py-3 text-sm">
                                {analysisSummary.filesSkippedByLimit} file(s) were skipped to keep
                                the scan bounded.
                              </li>
                            )}
                            {analysisSummary.filesWithSyntaxErrors > 0 && (
                              <li className="px-3 py-3 text-sm">
                                {analysisSummary.filesWithSyntaxErrors} file(s) had syntax errors;
                                extracted structure may be partial.
                              </li>
                            )}
                            {(analysisSummary.filesTimedOut > 0 ||
                              analysisSummary.filesUnavailable > 0) && (
                              <li className="px-3 py-3 text-sm">
                                {analysisSummary.filesTimedOut} file(s) timed out |{' '}
                                {analysisSummary.filesUnavailable} became unavailable during
                                scanning.
                              </li>
                            )}
                          </ul>
                        )}
                        {analysisSummary.circularGroups.length > 0 ? (
                          <section className="mt-5" aria-labelledby="cycles-heading">
                            <h4 id="cycles-heading" className="text-sm font-semibold">
                              Circular dependencies
                            </h4>
                            <ul className="mt-2 divide-y divide-border rounded border border-border">
                              {analysisSummary.circularGroups.map((group, index) => (
                                <li className="px-3 py-3" key={`${group.files.join('|')}:${index}`}>
                                  <p className="text-xs font-medium text-muted-foreground">
                                    Cycle {index + 1}
                                  </p>
                                  <p className="mt-1 break-words font-mono text-xs leading-6">
                                    {group.files.join('  ↔  ')}
                                  </p>
                                </li>
                              ))}
                            </ul>
                            {analysisSummary.circularDependencyGroups >
                              analysisSummary.circularGroups.length && (
                              <p className="mt-2 text-xs text-muted-foreground">
                                Showing {analysisSummary.circularGroups.length} of{' '}
                                {analysisSummary.circularDependencyGroups} groups.
                              </p>
                            )}
                          </section>
                        ) : (
                          <p className="mt-4 rounded border border-border px-3 py-4 text-sm text-muted-foreground">
                            No circular dependencies were found in the resolved imports for this
                            scan.
                          </p>
                        )}
                        <p className="mt-4 text-xs text-muted-foreground">
                          A structural signal is evidence for review, not a claim that the design is
                          wrong.
                        </p>
                      </section>
                    )}
                    {activePage === 'map' && (
                      <Suspense
                        fallback={
                          <p
                            className="mt-6 rounded border border-border px-4 py-5 text-sm text-muted-foreground"
                            role="status"
                          >
                            Loading the dependency map…
                          </p>
                        }
                      >
                        <ArchitectureMap
                          key={analysisSummary.analysisId}
                          projectId={activeProject.id}
                          analysisId={analysisSummary.analysisId}
                          onOpenAI={() => setActivePage('ai')}
                        />
                      </Suspense>
                    )}

                    {activePage === 'ai' && analysisSummary?.projectId !== activeProject.id && (
                      <section className="mt-5 rounded-lg border border-border bg-background p-5 sm:p-6">
                        <h3 className="text-lg font-semibold">Scan this project to get started</h3>
                        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                          ASTRYX AI explains the latest local analysis. Run a scan first; your files
                          remain on this device unless you request an AI explanation.
                        </p>
                        <button
                          className="mt-4 rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-card disabled:opacity-50"
                          type="button"
                          onClick={() => void handleAnalyzeProject()}
                          disabled={Boolean(analysisProjectId) || busy}
                        >
                          {analysisProjectId === activeProject.id ? 'Scanning…' : 'Scan project'}
                        </button>
                      </section>
                    )}

                    {activePage === 'symbols' && (
                      <details className="mt-5 border-t border-border pt-4">
                        <summary className="cursor-pointer text-sm font-medium">
                          Imports and scanned files
                        </summary>
                        {analysisSummary.sampleImports.length > 0 && (
                          <>
                            <h5 className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              Imports
                            </h5>
                            <ul className="mt-2 max-h-48 divide-y divide-border overflow-auto rounded border border-border">
                              {analysisSummary.sampleImports.map((reference, index) => (
                                <li
                                  className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-3 py-2 text-xs"
                                  key={`${reference.relativePath}:${reference.line}:${index}`}
                                >
                                  <span className="min-w-0 truncate font-mono">
                                    {reference.source}
                                  </span>
                                  <span className="text-muted-foreground">
                                    {reference.resolution}
                                  </span>
                                  <span className="font-mono text-muted-foreground">
                                    {reference.relativePath}:{reference.line}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        {analysisSummary.sampleEdges.length > 0 && (
                          <>
                            <h5 className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              Resolved local dependencies
                            </h5>
                            <ul className="mt-2 max-h-48 divide-y divide-border overflow-auto rounded border border-border">
                              {analysisSummary.sampleEdges.map((edge, index) => (
                                <li
                                  className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-3 py-2 text-xs"
                                  key={`${edge.fromPath}:${edge.line}:${index}`}
                                >
                                  <span className="min-w-0 truncate font-mono">
                                    {edge.fromPath}
                                  </span>
                                  <span className="shrink-0 text-muted-foreground">→</span>
                                  <span className="min-w-0 truncate font-mono">{edge.toPath}</span>
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        {analysisSummary.unresolvedLocalImports > 0 && (
                          <p className="mt-3 text-xs text-muted-foreground">
                            Relative imports that could not be matched may use path aliases or
                            package configuration, which this version does not resolve yet.
                          </p>
                        )}
                        {analysisSummary.sampleFiles.length > 0 && (
                          <ul className="mt-3 max-h-48 divide-y divide-border overflow-auto rounded border border-border">
                            {analysisSummary.sampleFiles.map((file) => (
                              <li
                                className="flex items-center justify-between gap-3 px-3 py-2 font-mono text-xs"
                                key={file.relativePath}
                              >
                                <span className="min-w-0 truncate">{file.relativePath}</span>
                                <span className="shrink-0 text-muted-foreground">
                                  {formatBytes(file.sizeBytes)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {analysisSummary.sampleFiles.length < analysisSummary.sourceFiles && (
                          <p className="mt-2 text-xs text-muted-foreground">
                            The file list is limited to the first{' '}
                            {analysisSummary.sampleFiles.length} entries.
                          </p>
                        )}
                      </details>
                    )}
                  </div>
                )}
              </section>
            )}

            {activeProject && (
              <section
                className="mt-5 rounded-md border border-border p-5"
                aria-labelledby="history-heading"
                hidden={activePage !== 'history'}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <div>
                    <h2 id="history-heading" className="text-base font-semibold">
                      Analysis history
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Saved on this device. Select a previous run to review its results.
                    </p>
                  </div>
                  {historyLoading && (
                    <span className="text-xs text-muted-foreground" role="status">
                      Loading saved results…
                    </span>
                  )}
                </div>
                {analysisHistory.length > 0 ? (
                  <ul className="mt-4 divide-y divide-border rounded border border-border">
                    {analysisHistory.map((item) => (
                      <li
                        className="flex flex-wrap items-center justify-between gap-3 px-3 py-3"
                        key={item.id}
                      >
                        <div>
                          <p className="text-sm font-medium">
                            {formatDate(item.createdAt)}
                            {analysisSummary?.analysisId === item.id && (
                              <span className="ml-2 text-xs font-normal text-muted-foreground">
                                Viewing
                              </span>
                            )}
                          </p>
                          <button
                            className="shrink-0 rounded border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-card hover:text-foreground"
                            type="button"
                            onClick={() => setActivePage(activeProject ? 'overview' : 'projects')}
                          >
                            {activeProject ? 'Workspace' : 'Projects'}
                          </button>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {item.sourceFileCount.toLocaleString()} files |{' '}
                            {item.symbolCount.toLocaleString()} symbols |{' '}
                            {item.internalDependencyCount.toLocaleString()} local links |{' '}
                            {item.cycleCount.toLocaleString()} cycles | {item.status}
                          </p>
                        </div>
                        <button
                          className="rounded border border-border px-3 py-1.5 text-xs hover:bg-border disabled:opacity-50"
                          type="button"
                          disabled={historyLoading || analysisSummary?.analysisId === item.id}
                          onClick={() => void handleOpenAnalysis(item.id)}
                        >
                          View results
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : !historyLoading ? (
                  <p className="mt-4 text-sm text-muted-foreground">
                    No saved analyses yet. Your first run will appear here.
                  </p>
                ) : null}
              </section>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

function readErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return 'The requested operation could not be completed.';
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-card px-3 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value.toLocaleString()}</dd>
    </div>
  );
}

function InfoCard({ title, value, detail }: { title: string; value: string; detail: string }) {
  return (
    <article className="rounded-md border border-border p-4">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h4>
      <p className="mt-2 text-sm font-medium">{value}</p>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{detail}</p>
    </article>
  );
}

function OnboardingStep({
  number,
  title,
  detail,
}: {
  number: string;
  title: string;
  detail: string;
}) {
  return (
    <li className="rounded-md border border-border px-3 py-3">
      <span className="inline-grid h-6 w-6 place-items-center rounded-full border border-border text-xs font-medium tabular-nums">
        {number}
      </span>
      <h3 className="mt-2 text-sm font-medium">{title}</h3>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{detail}</p>
    </li>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}
