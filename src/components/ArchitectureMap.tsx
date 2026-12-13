import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as KeyboardEventType,
  type PointerEvent as PointerEventType,
} from 'react';
import {
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useViewport,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import type { CSSProperties } from 'react';
import '@xyflow/react/dist/style.css';
import {
  getAnalysisSource,
  getAnalysisGraph,
  searchAnalysisFiles,
  type AnalysisGraph,
  type AnalysisGraphNode,
  type AnalysisSource,
  type ScannedFile,
} from '@/lib/analysis';

type FileNodeData = {
  kind: 'file';
  file: AnalysisGraphNode;
};
type FolderNodeData = {
  kind: 'folder';
  path: string;
  fileCount: number;
};
type MapNodeData = FileNodeData | FolderNodeData;
type MapNode = Node<MapNodeData, 'file' | 'folder'>;
type ExplorerGroup = {
  name: string;
  files: AnalysisGraphNode[];
};
type LanguageFilter = 'typescript' | 'javascript';
type ExplorerTab = 'explorer' | 'filters';
const OVERVIEW_NODE_LIMIT = 10_000;
const EXPLORER_FILE_LIMIT = 200;
type ResizablePane = 'explorer' | 'inspector' | 'details';

const nodeTypes = { file: FileCard, folder: FolderCard };

export default function ArchitectureMap({
  projectId,
  analysisId,
}: {
  projectId: string;
  analysisId: string;
}) {
  const [graph, setGraph] = useState<AnalysisGraph | null>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [selected, setSelected] = useState<AnalysisGraphNode | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ScannedFile[]>([]);
  const [searchPerformed, setSearchPerformed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>('explorer');
  const [languageFilter, setLanguageFilter] = useState<Set<LanguageFilter>>(
    () => new Set(['typescript', 'javascript']),
  );
  const [showImports, setShowImports] = useState(true);
  const [showContains, setShowContains] = useState(true);
  const [source, setSource] = useState<AnalysisSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [visibleLineCount, setVisibleLineCount] = useState(180);
  const [explorerWidth, setExplorerWidth] = useState(210);
  const [inspectorWidth, setInspectorWidth] = useState(300);
  const [detailsWidth, setDetailsWidth] = useState(260);
  const [explorerCollapsed, setExplorerCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const graphRequestId = useRef(0);
  const searchRequestId = useRef(0);
  const paneResizeRef = useRef<{
    pane: ResizablePane;
    startX: number;
    startWidth: number;
    direction: 1 | -1;
  } | null>(null);

  const paneWidths = { explorer: explorerWidth, inspector: inspectorWidth, details: detailsWidth };
  const setPaneWidth = (pane: ResizablePane, width: number) => {
    const bounds =
      pane === 'explorer' ? [160, 340] : pane === 'inspector' ? [240, 520] : [200, 420];
    const next = Math.max(bounds[0], Math.min(bounds[1], width));
    if (pane === 'explorer') setExplorerWidth(next);
    else if (pane === 'inspector') setInspectorWidth(next);
    else setDetailsWidth(next);
  };

  const resizeSeparator = (pane: ResizablePane, direction: 1 | -1) => ({
    role: 'separator' as const,
    tabIndex: 0,
    'aria-label': `Resize ${pane} panel`,
    'aria-orientation': 'vertical' as const,
    'aria-valuemin': pane === 'explorer' ? 160 : pane === 'inspector' ? 240 : 200,
    'aria-valuemax': pane === 'explorer' ? 340 : pane === 'inspector' ? 520 : 420,
    'aria-valuenow': paneWidths[pane],
    className: `absolute ${direction === 1 ? 'right-0' : 'left-0'} top-0 z-20 hidden h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-300/50 focus-visible:bg-sky-300/50 xl:block`,
    onPointerDown: (event: PointerEventType<HTMLDivElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      paneResizeRef.current = {
        pane,
        startX: event.clientX,
        startWidth: paneWidths[pane],
        direction,
      };
    },
    onPointerMove: (event: PointerEventType<HTMLDivElement>) => {
      const start = paneResizeRef.current;
      if (start?.pane === pane) {
        setPaneWidth(pane, start.startWidth + (event.clientX - start.startX) * start.direction);
      }
    },
    onPointerUp: () => {
      paneResizeRef.current = null;
    },
    onPointerCancel: () => {
      paneResizeRef.current = null;
    },
    onLostPointerCapture: () => {
      paneResizeRef.current = null;
    },
    onKeyDown: (event: KeyboardEventType<HTMLDivElement>) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const delta = (event.key === 'ArrowRight' ? 16 : -16) * direction;
        setPaneWidth(pane, paneWidths[pane] + delta);
      }
    },
  });

  const loadGraph = useCallback(
    async (focusPath: string | null) => {
      const requestId = ++graphRequestId.current;
      setLoading(true);
      setError(null);
      try {
        const next = await getAnalysisGraph(projectId, analysisId, null, OVERVIEW_NODE_LIMIT);
        if (requestId !== graphRequestId.current) return;
        setGraph(next);
        setFocusedPath(focusPath);
        setSelectedFolder(null);
        setSelected(
          focusPath ? (next.nodes.find((node) => node.relativePath === focusPath) ?? null) : null,
        );
      } catch {
        if (requestId === graphRequestId.current) {
          setError('The dependency map could not be loaded.');
        }
      } finally {
        if (requestId === graphRequestId.current) setLoading(false);
      }
    },
    [analysisId, projectId],
  );

  useEffect(() => {
    void loadGraph(null);
  }, [loadGraph]);

  useEffect(() => {
    if (!selected) {
      setSource(null);
      setSourceError(null);
      setSourceLoading(false);
      return;
    }

    let current = true;
    setSource(null);
    setSourceError(null);
    setSourceLoading(true);
    setVisibleLineCount(180);
    void getAnalysisSource(projectId, analysisId, selected.relativePath)
      .then((nextSource) => {
        if (current) setSource(nextSource);
      })
      .catch((error: unknown) => {
        if (!current) return;
        const message =
          typeof error === 'string'
            ? error
            : error && typeof error === 'object' && 'code' in error
              ? String(error.code)
              : '';
        setSourceError(
          message.includes('SOURCE_TOO_LARGE')
            ? 'This file is over the 512 KB preview limit.'
            : message.includes('SOURCE_READ_FAILED')
              ? 'This file is not valid UTF-8 text.'
              : 'Source is unavailable. It may have moved since the last scan.',
        );
      })
      .finally(() => {
        if (current) setSourceLoading(false);
      });

    return () => {
      current = false;
    };
  }, [analysisId, projectId, selected]);

  const filteredFiles = useMemo(
    () => (graph?.nodes ?? []).filter((file) => languageFilter.has(file.language)),
    [graph, languageFilter],
  );
  const nodes = useMemo(
    () => layoutNodes(filteredFiles, focusedPath, selectedFolder),
    [filteredFiles, focusedPath, selectedFolder],
  );
  const visiblePaths = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  const filesByPath = useMemo(
    () => new Map((graph?.nodes ?? []).map((node) => [node.relativePath, node])),
    [graph],
  );
  const explorerGroups = useMemo(
    () => groupFiles(filteredFiles.slice(0, EXPLORER_FILE_LIMIT)),
    [filteredFiles],
  );
  const selectedFolderFiles = useMemo(
    () =>
      selectedFolder
        ? filteredFiles.filter((file) => file.relativePath.startsWith(`${selectedFolder}/`))
        : [],
    [filteredFiles, selectedFolder],
  );
  const containmentEdges = useMemo(
    () => buildContainmentEdges(nodes, showContains, focusedPath),
    [nodes, showContains, focusedPath],
  );
  const edges = useMemo<Edge[]>(() => {
    if (!showImports) return containmentEdges;
    const relations = new Map<string, AnalysisGraph['edges'][number]>();
    for (const edge of graph?.edges ?? []) {
      const isVisible =
        visiblePaths.has(fileNodeId(edge.fromPath)) &&
        visiblePaths.has(fileNodeId(edge.toPath)) &&
        (!focusedPath || edge.fromPath === focusedPath || edge.toPath === focusedPath);
      if (!isVisible) continue;
      const relationId = `${edge.fromPath}->${edge.toPath}`;
      if (!relations.has(relationId)) relations.set(relationId, edge);
    }
    const importEdges: Edge[] = [...relations.values()].map((edge) => {
      const sourceFile = filesByPath.get(edge.fromPath);
      const color = sourceFile?.language === 'typescript' ? '#7dd3fc' : '#c4b5fd';
      return {
        id: `${edge.fromPath}->${edge.toPath}`,
        source: fileNodeId(edge.fromPath),
        target: fileNodeId(edge.toPath),
        type: 'default',
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
        style: {
          stroke: color,
          strokeWidth: focusedPath ? 1.6 : 1,
          opacity: focusedPath ? 0.72 : 0.1,
        },
      };
    });
    return [...importEdges, ...containmentEdges];
  }, [containmentEdges, filesByPath, focusedPath, graph, showImports, visiblePaths]);
  const incomingEdges = useMemo(
    () => graph?.edges.filter((edge) => edge.toPath === selected?.relativePath) ?? [],
    [graph, selected],
  );
  const outgoingEdges = useMemo(
    () => graph?.edges.filter((edge) => edge.fromPath === selected?.relativePath) ?? [],
    [graph, selected],
  );

  async function runSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = query.trim();
    const requestId = ++searchRequestId.current;
    setError(null);
    setSearchPerformed(Boolean(normalized));
    if (!normalized) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const nextResults = await searchAnalysisFiles(projectId, analysisId, normalized);
      if (requestId === searchRequestId.current) setResults(nextResults);
    } catch {
      if (requestId === searchRequestId.current) setError('File search could not be completed.');
    } finally {
      if (requestId === searchRequestId.current) setSearching(false);
    }
  }

  const chooseFile = (path: string, language?: LanguageFilter) => {
    searchRequestId.current += 1;
    setResults([]);
    setQuery('');
    setSearchPerformed(false);
    setSearching(false);
    if (language && !languageFilter.has(language)) {
      setLanguageFilter((current) => new Set(current).add(language));
    }
    setFocusedPath(path);
    setSelectedFolder(null);
    setSelected(
      filesByPath.get(path) ?? {
        relativePath: path,
        language: language ?? 'typescript',
        sizeBytes: 0,
        inDegree: 0,
        outDegree: 0,
      },
    );
  };

  const chooseFolder = (path: string) => {
    setFocusedPath(null);
    setSelected(null);
    setSelectedFolder(path);
  };

  return (
    <section className="mt-2" aria-labelledby="map-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="map-heading" className="text-lg font-semibold">
            Dependency galaxy
          </h3>
          <p className="mt-1 max-w-2xl text-sm leading-5 text-muted-foreground">
            Zoom with the wheel, drag to move, or search for a file to focus its imports.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {explorerCollapsed && (
            <button
              className="rounded border border-border px-3 py-2 text-sm hover:bg-border"
              type="button"
              onClick={() => setExplorerCollapsed(false)}
            >
              Show explorer
            </button>
          )}
          {inspectorCollapsed && (
            <button
              className="hidden rounded border border-border px-3 py-2 text-sm hover:bg-border xl:inline-flex"
              type="button"
              onClick={() => setInspectorCollapsed(false)}
            >
              Show code inspector
            </button>
          )}
          {detailsCollapsed && (
            <button
              className="rounded border border-border px-3 py-2 text-sm hover:bg-border"
              type="button"
              onClick={() => setDetailsCollapsed(false)}
            >
              Show details
            </button>
          )}
          {focusedPath && (
            <button
              className="rounded border border-border px-3 py-2 text-sm hover:bg-border"
              type="button"
              onClick={() => void loadGraph(null)}
            >
              Show overview
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="mt-3 text-sm text-muted-foreground" role="alert">
          {error}
        </p>
      )}

      <div
        className="mt-3 grid min-h-0 gap-3 xl:grid-cols-[var(--explorer-width)_var(--inspector-width)_minmax(360px,1fr)_var(--details-width)] 2xl:grid-cols-[var(--explorer-width)_var(--inspector-width)_minmax(400px,1fr)_var(--details-width)]"
        style={
          {
            '--explorer-width': explorerCollapsed ? '0px' : `${explorerWidth}px`,
            '--inspector-width': inspectorCollapsed ? '0px' : `${inspectorWidth}px`,
            '--details-width': detailsCollapsed ? '0px' : `${detailsWidth}px`,
          } as CSSProperties
        }
      >
        <aside
          className={`relative ${explorerCollapsed ? 'hidden xl:flex xl:invisible' : 'flex'} h-[clamp(440px,calc(100dvh-300px),1200px)] min-w-0 flex-col overflow-hidden rounded-md border border-border bg-card`}
        >
          <div className="border-b border-border p-3">
            <div className="flex gap-1" role="tablist" aria-label="Graph sidebar">
              {(['explorer', 'filters'] as const).map((tab) => (
                <button
                  key={tab}
                  role="tab"
                  aria-selected={explorerTab === tab}
                  type="button"
                  onClick={() => setExplorerTab(tab)}
                  className={`rounded px-3 py-2 text-sm font-medium capitalize ${explorerTab === tab ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {tab}
                </button>
              ))}
              <button
                aria-label="Collapse explorer panel"
                className="ml-auto rounded px-2 py-1 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                title="Collapse explorer"
                type="button"
                onClick={() => setExplorerCollapsed(true)}
              >
                ‹
              </button>
            </div>
            {explorerTab === 'explorer' && (
              <form className="mt-3 flex" onSubmit={(event) => void runSearch(event)} role="search">
                <label className="sr-only" htmlFor="map-file-search">
                  Search all scanned files
                </label>
                <input
                  id="map-file-search"
                  className="min-w-0 flex-1 rounded-l border border-border bg-background px-2.5 py-2 text-sm outline-none focus:border-muted-foreground"
                  value={query}
                  onChange={(event) => {
                    searchRequestId.current += 1;
                    setQuery(event.target.value);
                    setSearchPerformed(false);
                    setResults([]);
                    setSearching(false);
                  }}
                  placeholder="Search files…"
                />
                <button
                  className="rounded-r border border-l-0 border-border px-2.5 text-sm hover:bg-border disabled:opacity-60"
                  type="submit"
                  disabled={searching}
                >
                  {searching ? '…' : 'Search'}
                </button>
              </form>
            )}
          </div>

          {explorerTab === 'filters' ? (
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Node types
              </h4>
              <button
                type="button"
                aria-pressed={languageFilter.size === 2}
                onClick={() =>
                  setLanguageFilter(
                    languageFilter.size === 2
                      ? new Set()
                      : new Set<LanguageFilter>(['typescript', 'javascript']),
                  )
                }
                className="mt-2 flex w-full items-center justify-between rounded px-2 py-2.5 text-sm text-muted-foreground hover:bg-background"
              >
                <span>All supported files</span>
                <span
                  className={`h-2 w-2 rounded-full ${languageFilter.size === 2 ? 'bg-sky-300' : 'bg-border'}`}
                />
              </button>
              {(['typescript', 'javascript'] as const).map((language) => (
                <label
                  key={language}
                  className="flex cursor-pointer items-center justify-between rounded px-2 py-2.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${language === 'typescript' ? 'bg-sky-300' : 'bg-violet-300'}`}
                    />
                    {language === 'typescript' ? 'TypeScript' : 'JavaScript'}
                  </span>
                  <input
                    className="h-4 w-4 accent-sky-300"
                    type="checkbox"
                    checked={languageFilter.has(language)}
                    onChange={() => {
                      const next = new Set(languageFilter);
                      if (next.has(language)) next.delete(language);
                      else next.add(language);
                      setLanguageFilter(next);
                      if (selected && !next.has(selected.language)) void loadGraph(null);
                    }}
                  />
                </label>
              ))}
              <h4 className="mt-5 border-t border-border pt-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Relationships
              </h4>
              <label className="mt-2 flex cursor-pointer items-center gap-2 rounded px-1 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showImports}
                  onChange={(event) => setShowImports(event.target.checked)}
                />
                Resolved imports
              </label>
              <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showContains}
                  onChange={(event) => setShowContains(event.target.checked)}
                />
                Folder contents
              </label>
              <div className="mt-4 border-t border-border pt-4">
                <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  Focus
                </h4>
                <button
                  type="button"
                  aria-pressed={!focusedPath}
                  onClick={() => void loadGraph(null)}
                  className={`mt-2 rounded px-3 py-2 text-sm ${!focusedPath ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:bg-background'}`}
                >
                  All files
                </button>
                <button
                  type="button"
                  aria-pressed={Boolean(focusedPath)}
                  disabled={!selected}
                  onClick={() => selected && chooseFile(selected.relativePath, selected.language)}
                  className={`ml-1 rounded px-3 py-2 text-sm ${focusedPath ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:bg-background disabled:opacity-40'}`}
                >
                  Direct links
                </button>
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto p-2">
              {results.length > 0 ? (
                <div>
                  <p className="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Search results
                  </p>
                  <ul className="divide-y divide-border">
                    {results.map((file) => (
                      <li key={file.relativePath}>
                        <button
                          type="button"
                          onClick={() => chooseFile(file.relativePath, file.language)}
                          className="w-full rounded px-2 py-2 text-left hover:bg-background"
                        >
                          <span className="block truncate font-mono text-xs">
                            {file.relativePath}
                          </span>
                          <span className="mt-1 block text-[11px] text-muted-foreground">
                            {file.language} · {formatBytes(file.sizeBytes)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : searching ? (
                <p className="px-2 py-3 text-xs text-muted-foreground" role="status">
                  Searching scanned files…
                </p>
              ) : searchPerformed ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  No files match “{query.trim()}”. Try part of the folder or file name.
                </p>
              ) : explorerGroups.length > 0 ? (
                <>
                  <div className="flex items-center justify-between px-2 py-1.5">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Connected files
                    </p>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {Math.min(filteredFiles.length, EXPLORER_FILE_LIMIT)}
                    </span>
                  </div>
                  {explorerGroups.map((group) => (
                    <details className="group" key={group.name} open>
                      <summary className="flex cursor-pointer list-none items-center justify-between rounded px-2 py-2 text-sm font-medium hover:bg-background">
                        <span className="min-w-0 truncate">{group.name}</span>
                        <span className="ml-2 tabular-nums text-muted-foreground">
                          {group.files.length}
                        </span>
                      </summary>
                      <ul className="ml-2 border-l border-border pl-1">
                        {group.files.map((file) => (
                          <li key={file.relativePath}>
                            <button
                              type="button"
                              aria-current={focusedPath === file.relativePath ? 'true' : undefined}
                              onClick={() => chooseFile(file.relativePath, file.language)}
                              className={`flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-background ${focusedPath === file.relativePath ? 'bg-background text-foreground' : 'text-muted-foreground'}`}
                              title={file.relativePath}
                            >
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${file.language === 'typescript' ? 'bg-sky-300' : 'bg-violet-300'}`}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1 truncate font-mono">
                                {file.relativePath.split('/').at(-1)}
                              </span>
                              <span className="shrink-0 tabular-nums text-[11px]">
                                {file.inDegree + file.outDegree}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                  <p className="px-2 pb-2 pt-3 text-xs leading-5 text-muted-foreground">
                    Showing {Math.min(filteredFiles.length, EXPLORER_FILE_LIMIT)} of{' '}
                    {filteredFiles.length.toLocaleString()} files, ordered by connections. Search
                    finds any scanned file.
                  </p>
                </>
              ) : (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  No files are available in this scan.
                </p>
              )}
            </div>
          )}
          {!explorerCollapsed && <div {...resizeSeparator('explorer', 1)} />}
        </aside>

        <div
          className={`relative hidden h-[clamp(440px,calc(100dvh-300px),1200px)] min-w-0 overflow-hidden rounded-md border border-border bg-card xl:block ${inspectorCollapsed ? 'invisible' : ''}`}
        >
          {!inspectorCollapsed && (
            <CodeInspector
              selected={selected}
              source={source}
              sourceLoading={sourceLoading}
              sourceError={sourceError}
              outgoingEdges={outgoingEdges}
              visibleLineCount={visibleLineCount}
              onShowMore={() => setVisibleLineCount((count) => count + 180)}
              onCollapse={() => setInspectorCollapsed(true)}
            />
          )}
          {!inspectorCollapsed && <div {...resizeSeparator('inspector', 1)} />}
        </div>

        <div className="min-w-0 overflow-hidden rounded-md border border-border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5">
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                {filteredFiles.length.toLocaleString()} files ·{' '}
                {nodes.filter((node) => node.data.kind === 'folder').length.toLocaleString()}{' '}
                folders
              </span>
              <span className="text-border">/</span>
              <span>{edges.length.toLocaleString()} file links shown</span>
            </div>
            {focusedPath && (
              <span className="max-w-full truncate font-mono text-[11px] text-foreground">
                Focus: {focusedPath}
              </span>
            )}
          </div>
          <div
            className="code-graph-canvas relative"
            aria-label="Interactive file dependency graph"
          >
            {loading && (
              <div
                className="absolute inset-0 z-10 grid place-items-center bg-background/80 text-sm text-muted-foreground"
                role="status"
              >
                Loading saved relationships…
              </div>
            )}
            {!loading && nodes.length === 0 ? (
              <div className="grid h-full place-items-center px-8 text-center text-sm text-muted-foreground">
                This scan contains no supported source files to display.
              </div>
            ) : (
              <ReactFlow<MapNode, Edge>
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
                minZoom={0.02}
                maxZoom={2.4}
                nodesDraggable={false}
                onlyRenderVisibleElements
                onNodeClick={(_, node) => {
                  if (node.data.kind === 'file') {
                    chooseFile(node.data.file.relativePath, node.data.file.language);
                  } else {
                    chooseFolder(node.data.path);
                  }
                }}
                proOptions={{ hideAttribution: true }}
              >
                <Controls showInteractive={false} />
                {nodes.length <= 600 && (
                  <MiniMap
                    pannable
                    zoomable
                    nodeColor={(node) => {
                      const data = node.data as MapNodeData;
                      if (data.kind === 'folder') return '#f0bd68';
                      if (node.id === fileNodeId(focusedPath ?? '')) return '#f3d9a4';
                      return data.file.language === 'typescript' ? '#7dd3fc' : '#c4b5fd';
                    }}
                    maskColor="rgb(10 11 13 / 70%)"
                    className="!bg-card"
                  />
                )}
              </ReactFlow>
            )}
          </div>
        </div>

        <aside
          className={`relative ${detailsCollapsed ? 'hidden xl:flex xl:invisible' : 'flex'} h-[clamp(440px,calc(100dvh-300px),1200px)] min-w-0 flex-col overflow-hidden rounded-md border border-border bg-card`}
        >
          <div className="flex min-h-11 items-center justify-between border-b border-border px-3">
            <h4 className="text-sm font-semibold">Details</h4>
            <button
              aria-label="Collapse details panel"
              className="rounded px-2 py-1 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
              title="Collapse details"
              type="button"
              onClick={() => setDetailsCollapsed(true)}
            >
              ›
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-auto p-2">
            <section
              className="rounded-md border border-border bg-card p-4"
              aria-labelledby="selected-file-heading"
            >
              <h4
                id="selected-file-heading"
                className="text-sm font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {selectedFolder ? 'Selected folder' : 'Selected file'}
              </h4>
              {selectedFolder ? (
                <>
                  <p className="mt-3 break-all font-mono text-sm font-medium leading-5">
                    {selectedFolder}/
                  </p>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {selectedFolderFiles.length.toLocaleString()} files in this folder and its
                    subfolders
                  </p>
                  <ul className="mt-3 max-h-72 space-y-1 overflow-auto border-t border-border pt-3">
                    {selectedFolderFiles.slice(0, 100).map((file) => (
                      <li key={file.relativePath}>
                        <button
                          className="w-full truncate rounded px-2 py-1.5 text-left font-mono text-xs text-muted-foreground hover:bg-background hover:text-foreground"
                          type="button"
                          onClick={() => chooseFile(file.relativePath, file.language)}
                          title={file.relativePath}
                        >
                          {file.relativePath}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : selected ? (
                <>
                  <p className="mt-3 break-all font-mono text-sm font-medium leading-5">
                    {selected.relativePath}
                  </p>
                  <p className="mt-2 inline-flex items-center gap-2 text-sm text-muted-foreground">
                    <span
                      className={`h-2 w-2 rounded-full ${selected.language === 'typescript' ? 'bg-sky-300' : 'bg-violet-300'}`}
                    />
                    {selected.language} · {formatBytes(selected.sizeBytes)}
                  </p>
                  <dl className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
                    <MapCount label="Source lines" value={source?.lineCount ?? 0} />
                    <MapCount label="Imported by" value={selected.inDegree} />
                    <MapCount label="Imports" value={selected.outDegree} />
                  </dl>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    {focusedPath
                      ? 'The graph is focused on this file and its direct neighbors.'
                      : 'Select a file to focus the graph on its direct neighbors.'}
                  </p>
                  <RelationshipList
                    title="Imports"
                    edges={outgoingEdges}
                    pathKey="toPath"
                    emptyText="No resolved local imports from this file."
                    onChoose={(path) => chooseFile(path, filesByPath.get(path)?.language)}
                  />
                  <RelationshipList
                    title="Imported by"
                    edges={incomingEdges}
                    pathKey="fromPath"
                    emptyText="No resolved local imports point to this file."
                    onChoose={(path) => chooseFile(path, filesByPath.get(path)?.language)}
                  />
                  <details className="mt-4 border-t border-border pt-3 xl:hidden">
                    <summary className="cursor-pointer text-sm font-semibold">
                      Open code inspector
                    </summary>
                    <div className="mt-3 flex h-[45dvh] max-h-[520px] min-h-[240px] overflow-hidden rounded border border-border bg-background">
                      <CodeInspector
                        selected={selected}
                        source={source}
                        sourceLoading={sourceLoading}
                        sourceError={sourceError}
                        outgoingEdges={outgoingEdges}
                        visibleLineCount={visibleLineCount}
                        onShowMore={() => setVisibleLineCount((count) => count + 180)}
                      />
                    </div>
                  </details>
                </>
              ) : (
                <p className="mt-3 text-sm leading-5 text-muted-foreground">
                  Select a graph node or a file in the explorer to see its location and import
                  counts.
                </p>
              )}
            </section>

            <section className="rounded-md border border-border bg-card p-4">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Legend
              </h4>
              <ul className="mt-3 space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-sky-300" /> TypeScript file
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-violet-300" /> JavaScript file
                </li>
                <li className="pt-1 text-muted-foreground">
                  Arrow direction shows which file imports the other.
                </li>
              </ul>
            </section>

            <details className="rounded-md border border-border bg-card p-4">
              <summary className="cursor-pointer text-sm font-semibold">
                How to read this graph
              </summary>
              <p className="mt-3 text-sm leading-5 text-muted-foreground">
                A line appears only when ASTRYX resolved a local import in the scan. External
                package imports and unresolved paths are not shown as file connections.
              </p>
            </details>
          </div>
          {!detailsCollapsed && <div {...resizeSeparator('details', -1)} />}
        </aside>
      </div>
    </section>
  );
}

function FileCard({ data, selected }: NodeProps<Node<FileNodeData, 'file'>>) {
  const { zoom } = useViewport();
  const galaxyMode = zoom < 0.42;
  const degree = data.file.inDegree + data.file.outDegree;
  const dotSize = Math.min(16, 8 + Math.log2(degree + 1));
  const languageClass =
    data.file.language === 'typescript'
      ? 'code-node__dot--typescript'
      : 'code-node__dot--javascript';

  return (
    <div
      className={`code-node ${galaxyMode ? 'code-node--galaxy' : ''} ${selected ? 'code-node--selected' : ''}`}
      title={`${data.file.relativePath} · ${degree} resolved imports`}
    >
      <Handle type="target" position={Position.Left} className="code-node__handle" />
      <span
        className={`code-node__dot ${languageClass}`}
        style={
          {
            '--dot-size': `${dotSize}px`,
            '--dot-scale': galaxyMode ? Math.min(5, 0.45 / Math.max(zoom, 0.02)) : 1,
          } as CSSProperties
        }
        aria-hidden="true"
      />
      {!galaxyMode && (
        <span className="code-node__label">
          <strong>{data.file.relativePath.split('/').at(-1)}</strong>
          <small>{data.file.relativePath}</small>
        </span>
      )}
      <Handle type="source" position={Position.Right} className="code-node__handle" />
    </div>
  );
}

function FolderCard({ data, selected }: NodeProps<Node<FolderNodeData, 'folder'>>) {
  const { zoom } = useViewport();
  const galaxyMode = zoom < 0.42;

  return (
    <div
      className={`code-folder-node ${galaxyMode ? 'code-folder-node--galaxy' : ''} ${selected ? 'code-folder-node--selected' : ''}`}
      title={`${data.path}/ · ${data.fileCount.toLocaleString()} files`}
    >
      <Handle type="target" position={Position.Left} className="code-node__handle" />
      {!galaxyMode && (
        <span className="code-folder-node__label">
          <span aria-hidden="true">▰</span>
          <strong>{data.path.split('/').at(-1)}/</strong>
          <small>{data.fileCount.toLocaleString()} files</small>
        </span>
      )}
      <Handle type="source" position={Position.Right} className="code-node__handle" />
    </div>
  );
}

function fileNodeId(path: string) {
  return `file:${path}`;
}

function folderNodeId(path: string) {
  return `folder:${path}`;
}

function layoutNodes(
  files: AnalysisGraphNode[],
  focusedPath: string | null,
  selectedFolder: string | null,
): MapNode[] {
  const folderPaths = new Set<string>();
  const folderCounts = new Map<string, number>();

  for (const file of files) {
    const parts = file.relativePath.split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folderPath = parts.slice(0, depth).join('/');
      folderPaths.add(folderPath);
      folderCounts.set(folderPath, (folderCounts.get(folderPath) ?? 0) + 1);
    }
  }

  const folders: MapNode[] = [...folderPaths]
    .sort((left, right) => left.localeCompare(right))
    .map((path) => ({
      id: folderNodeId(path),
      type: 'folder',
      position: { x: 0, y: 0 },
      data: { kind: 'folder', path, fileCount: folderCounts.get(path) ?? 0 },
      selected: path === selectedFolder,
    }));
  const fileNodes: MapNode[] = files.map((file) => ({
    id: fileNodeId(file.relativePath),
    type: 'file',
    position: { x: 0, y: 0 },
    data: { kind: 'file', file },
    selected: file.relativePath === focusedPath,
  }));
  const allNodes = [...folders, ...fileNodes];

  // Phyllotaxis keeps positions stable while adding folder nodes remains inexpensive.
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  return allNodes.map((node, index) => ({
    ...node,
    position: {
      x: Math.cos(index * goldenAngle) * 78 * Math.sqrt(index),
      y: Math.sin(index * goldenAngle) * 78 * Math.sqrt(index),
    },
  }));
}

function buildContainmentEdges(
  nodes: MapNode[],
  showContains: boolean,
  focusedPath: string | null,
): Edge[] {
  if (!showContains) return [];
  const folders = new Map(
    nodes
      .filter((node): node is Node<FolderNodeData, 'folder'> => node.data.kind === 'folder')
      .map((node) => [node.data.path, node]),
  );
  const edges: Edge[] = [];

  for (const node of nodes) {
    if (node.data.kind === 'folder') {
      const parentPath = node.data.path.includes('/')
        ? node.data.path.slice(0, node.data.path.lastIndexOf('/'))
        : null;
      if (parentPath && folders.has(parentPath)) {
        edges.push({
          id: `contains:${parentPath}->${node.data.path}`,
          source: folderNodeId(parentPath),
          target: node.id,
          type: 'default',
          style: { stroke: '#e2b665', strokeWidth: 1.3, opacity: 0.32 },
        });
      }
      continue;
    }

    const slashIndex = node.data.file.relativePath.lastIndexOf('/');
    if (slashIndex < 0) continue;
    const parentPath = node.data.file.relativePath.slice(0, slashIndex);
    const isFocused = Boolean(focusedPath && node.data.file.relativePath === focusedPath);
    if (folders.has(parentPath)) {
      edges.push({
        id: `contains:${parentPath}->${node.data.file.relativePath}`,
        source: folderNodeId(parentPath),
        target: node.id,
        type: 'default',
        style: {
          stroke: '#e2b665',
          strokeWidth: isFocused ? 1.8 : 1,
          opacity: isFocused ? 0.8 : 0.22,
        },
      });
    }
  }

  return edges;
}

function groupFiles(files: AnalysisGraphNode[]): ExplorerGroup[] {
  const groups = new Map<string, AnalysisGraphNode[]>();

  for (const file of files) {
    const parts = file.relativePath.split('/');
    const directory = parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0] || '(root)';
    const group = groups.get(directory) ?? [];
    group.push(file);
    groups.set(directory, group);
  }

  return [...groups.entries()]
    .map(([name, groupedFiles]) => ({
      name,
      files: groupedFiles.sort((left, right) =>
        left.relativePath.localeCompare(right.relativePath),
      ),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function MapCount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value.toLocaleString()}</dd>
    </div>
  );
}

function CodeInspector({
  selected,
  source,
  sourceLoading,
  sourceError,
  outgoingEdges,
  visibleLineCount,
  onShowMore,
  onCollapse,
}: {
  selected: AnalysisGraphNode | null;
  source: AnalysisSource | null;
  sourceLoading: boolean;
  sourceError: string | null;
  outgoingEdges: AnalysisGraph['edges'];
  visibleLineCount: number;
  onShowMore: () => void;
  onCollapse?: () => void;
}) {
  const sourceLines = source?.content ? source.content.split(/\r?\n/) : [];
  if (source?.content.endsWith('\n')) sourceLines.pop();
  const visibleLines = sourceLines.slice(0, visibleLineCount);
  const importLines = new Set(outgoingEdges.map((edge) => edge.line));

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="Code inspector">
      <header className="flex min-h-11 items-center justify-between gap-2 border-b border-border px-3 pr-4">
        <h4 className="text-sm font-semibold">Code inspector</h4>
        <div className="flex items-center gap-2">
          {selected && (
            <span className="rounded bg-background px-2 py-1 text-[11px] uppercase tracking-wide text-muted-foreground">
              {selected.language === 'typescript' ? 'TS' : 'JS'}
            </span>
          )}
          {onCollapse && (
            <button
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
              type="button"
              aria-label="Collapse code inspector"
              title="Collapse code inspector"
              onClick={onCollapse}
            >
              ‹
            </button>
          )}
        </div>
      </header>
      {selected ? (
        <>
          <div className="border-b border-border px-3 py-2">
            <p className="truncate font-mono text-sm font-medium" title={selected.relativePath}>
              {selected.relativePath}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {source
                ? `${source.lineCount.toLocaleString()} lines`
                : formatBytes(selected.sizeBytes)}
              {' · '}Current local file; it may differ from the saved scan
            </p>
          </div>
          {sourceLoading ? (
            <p className="p-4 text-xs text-muted-foreground" role="status">
              Loading local source…
            </p>
          ) : sourceError ? (
            <p
              className="m-3 rounded border border-border p-3 text-xs leading-5 text-muted-foreground"
              role="status"
            >
              {sourceError}
            </p>
          ) : source ? (
            <>
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-[#101216]">
                <ol className="min-w-max py-2 font-mono text-xs leading-6">
                  {visibleLines.map((line, index) => {
                    const lineNumber = index + 1;
                    const isImport =
                      importLines.has(lineNumber) && /^(import|export)\b/.test(line.trim());
                    return (
                      <li
                        className={`grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 pr-4 ${isImport ? 'bg-sky-300/10 text-sky-100' : 'text-[#d6d8de]'}`}
                        key={lineNumber}
                      >
                        <span className="select-none text-right text-[#777e8a]">{lineNumber}</span>
                        <code className="whitespace-pre">{line || ' '}</code>
                      </li>
                    );
                  })}
                </ol>
              </div>
              {sourceLines.length > visibleLines.length && (
                <button
                  className="border-t border-border px-3 py-2 text-left text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                  type="button"
                  onClick={onShowMore}
                >
                  Show next lines ({visibleLines.length.toLocaleString()} of{' '}
                  {source.lineCount.toLocaleString()})
                </button>
              )}
              <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                Highlighted lines match resolved imports from the saved scan.
              </p>
            </>
          ) : (
            <p className="p-4 text-xs text-muted-foreground">No source text is available.</p>
          )}
        </>
      ) : (
        <div className="grid flex-1 place-items-center px-5 text-center text-xs leading-5 text-muted-foreground">
          Select a file in the explorer or graph to inspect its source.
        </div>
      )}
    </section>
  );
}

function RelationshipList({
  title,
  edges,
  pathKey,
  emptyText,
  onChoose,
}: {
  title: string;
  edges: AnalysisGraph['edges'];
  pathKey: 'fromPath' | 'toPath';
  emptyText: string;
  onChoose: (path: string) => void;
}) {
  return (
    <div className="mt-4 border-t border-border pt-3">
      <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title} <span className="ml-1 tabular-nums">{edges.length}</span>
      </h5>
      {edges.length > 0 ? (
        <ul className="mt-2 max-h-32 space-y-1 overflow-auto">
          {edges.map((edge) => {
            const path = edge[pathKey];
            return (
              <li key={`${path}:${edge.line}`}>
                <button
                  className="flex w-full items-start justify-between gap-2 rounded px-1.5 py-1.5 text-left text-xs hover:bg-background"
                  type="button"
                  onClick={() => onChoose(path)}
                  title={path}
                >
                  <span className="min-w-0 truncate font-mono">{path}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">:{edge.line}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{emptyText}</p>
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
