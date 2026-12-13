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
import { createPortal } from 'react-dom';
import {
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Edge,
  type ReactFlowInstance,
} from '@xyflow/react';
import type { CSSProperties } from 'react';
import '@xyflow/react/dist/style.css';
import {
  getAnalysisSource,
  getAnalysisGraph,
  listAnalysisFiles,
  searchAnalysisFiles,
  type AnalysisGraph,
  type AnalysisGraphNode,
  type AnalysisSource,
  type ScannedFile,
} from '@/lib/analysis';
import { CodeInspector, MapCount, RelationshipList, formatBytes } from './CodeInspector';
import { buildContainmentEdges, fileNodeId, groupFiles, layoutNodes } from './graph-model';
import { minimapNodeColor, nodeTypes } from './GraphNodes';
import { ChevronIcon, SearchIcon } from './Icons';
import { mapPalette } from './palette';
import type { ExplorerTab, LanguageFilter, MapNode, WorkspacePane } from './types';

type ResizablePane = 'explorer' | 'inspector' | 'details';
const OVERVIEW_NODE_LIMIT = 2_500;
const SMALL_OVERVIEW_NODE_LIMIT = 750;
const OVERVIEW_EDGE_LIMIT = 1_500;
const SMALL_OVERVIEW_EDGE_LIMIT = 500;
const FOCUSED_NODE_LIMIT = 800;
const FOCUSED_EDGE_LIMIT = 1_200;
const EXPLORER_PAGE_SIZE = 200;

export default function ArchitectureMap({
  projectId,
  analysisId,
}: {
  projectId: string;
  analysisId: string;
}) {
  const [graph, setGraph] = useState<AnalysisGraph | null>(null);
  const [explorerFiles, setExplorerFiles] = useState<ScannedFile[]>([]);
  const [explorerHasMore, setExplorerHasMore] = useState(false);
  const [explorerLoadingMore, setExplorerLoadingMore] = useState(false);
  const [focusedGraph, setFocusedGraph] = useState<AnalysisGraph | null>(null);
  const [folderGraph, setFolderGraph] = useState<AnalysisGraph | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [selected, setSelected] = useState<AnalysisGraphNode | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ScannedFile[]>([]);
  const [searchPerformed, setSearchPerformed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>('explorer');
  const [workspacePane, setWorkspacePane] = useState<WorkspacePane>('map');
  const [languageFilter, setLanguageFilter] = useState<Set<LanguageFilter>>(
    () => new Set(['typescript', 'javascript']),
  );
  const [showImports, setShowImports] = useState(true);
  const [showContains, setShowContains] = useState(true);
  const [showFolders, setShowFolders] = useState(true);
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
  const [headerSearchTarget, setHeaderSearchTarget] = useState<HTMLElement | null>(null);
  const [isSmallMap, setIsSmallMap] = useState(false);
  const sourceLines = useMemo(() => {
    if (!source?.content) return [];
    const lines = source.content.split(/\r?\n/);
    if (source.content.endsWith('\n')) lines.pop();
    return lines;
  }, [source]);
  const graphRequestId = useRef(0);
  const focusedGraphRequestId = useRef(0);
  const searchRequestId = useRef(0);
  const graphCanvasRef = useRef<HTMLDivElement | null>(null);
  const flowInstanceRef = useRef<ReactFlowInstance<MapNode, Edge> | null>(null);
  const zoomedOutRef = useRef<boolean | null>(null);
  const dotScaleRef = useRef(-1);
  const setGraphZoomMode = useCallback(
    (zoom: number) => {
      const canvas = graphCanvasRef.current;
      if (!canvas) return;
      const zoomedOut = zoom < (focusedPath || selectedFolder ? 0.42 : 0.82);
      if (zoomedOutRef.current !== zoomedOut) {
        canvas.classList.toggle('is-zoomed-out', zoomedOut);
        zoomedOutRef.current = zoomedOut;
      }
      const dotScale = Math.min(5, 0.45 / Math.max(zoom, 0.02));
      if (Math.abs(dotScaleRef.current - dotScale) >= 0.15) {
        canvas.style.setProperty('--dot-scale', String(dotScale));
        dotScaleRef.current = dotScale;
      }
    },
    [focusedPath, selectedFolder],
  );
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

  const loadGraph = useCallback(async () => {
    const requestId = ++graphRequestId.current;
    focusedGraphRequestId.current += 1;
    setLoading(true);
    setFolderLoading(false);
    setExplorerLoadingMore(false);
    setError(null);
    setFocusedGraph(null);
    setFolderGraph(null);
    try {
      const isSmallViewport = window.matchMedia('(max-width: 1279px)').matches;
      const [next, firstFilePage] = await Promise.all([
        getAnalysisGraph(
          projectId,
          analysisId,
          null,
          isSmallViewport ? SMALL_OVERVIEW_NODE_LIMIT : OVERVIEW_NODE_LIMIT,
        ),
        listAnalysisFiles(projectId, analysisId, 0, EXPLORER_PAGE_SIZE).catch(() => null),
      ]);
      if (requestId !== graphRequestId.current) return;
      setGraph(next);
      setExplorerFiles(firstFilePage ?? []);
      setExplorerHasMore(firstFilePage?.length === EXPLORER_PAGE_SIZE);
      if (!firstFilePage) setError('The repository file list could not be loaded.');
      setFocusedGraph(null);
      setFolderGraph(null);
      setFocusedPath(null);
      setSelectedFolder(null);
      setSelected(null);
    } catch {
      if (requestId === graphRequestId.current) {
        setError('The dependency map could not be loaded.');
        setExplorerFiles([]);
        setExplorerHasMore(false);
      }
    } finally {
      if (requestId === graphRequestId.current) setLoading(false);
    }
  }, [analysisId, projectId]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    const flow = flowInstanceRef.current;
    if (flow) setGraphZoomMode(flow.getViewport().zoom);
  }, [focusedPath, setGraphZoomMode]);

  useEffect(() => {
    setHeaderSearchTarget(document.getElementById('map-node-search-slot'));
    const media = window.matchMedia('(max-width: 1279px)');
    const update = () => setIsSmallMap(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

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

  const activeGraph = selectedFolder && folderGraph
    ? folderGraph
    : focusedPath && focusedGraph
      ? focusedGraph
      : graph;
  const focusedPaths = useMemo(() => {
    if (selectedFolder) {
      const prefix = `${selectedFolder}/`;
      return new Set(
        (activeGraph?.nodes ?? [])
          .filter((file) => file.relativePath.startsWith(prefix))
          .map((file) => file.relativePath),
      );
    }
    if (!focusedPath) return null;
    const paths = new Set([focusedPath]);
    for (const edge of activeGraph?.edges ?? []) {
      if (edge.fromPath === focusedPath) paths.add(edge.toPath);
      else if (edge.toPath === focusedPath) paths.add(edge.fromPath);
    }
    return paths;
  }, [activeGraph, focusedPath, selectedFolder]);
  const filteredFiles = useMemo(() => {
    const files = (activeGraph?.nodes ?? []).filter((file) => languageFilter.has(file.language));
    if (selectedFolder) {
      const prefix = `${selectedFolder}/`;
      return files.filter((file) => file.relativePath.startsWith(prefix));
    }
    if (!focusedPath || !focusedPaths) return files;
    const connected = files.filter((file) => focusedPaths.has(file.relativePath));
    if (!connected.some((file) => file.relativePath === focusedPath) && selected) {
      connected.unshift(selected);
    }
    return connected;
  }, [activeGraph, focusedPath, focusedPaths, languageFilter, selected, selectedFolder]);
  const focusedFolders = useMemo(() => {
    if (!focusedPaths) return null;
    const folders = new Set<string>();
    for (const path of focusedPaths) {
      const parts = path.split('/');
      for (let depth = 1; depth < parts.length; depth += 1) {
        folders.add(parts.slice(0, depth).join('/'));
      }
    }
    return folders;
  }, [focusedPaths]);
  const nodes = useMemo(() => {
    const focusedFolderPaths = focusedFolders ?? new Set<string>();
    return layoutNodes(filteredFiles, showFolders, focusedPath, selectedFolder).map((node) => {
      const displayNode =
        node.data.kind === 'folder' && node.data.path === selectedFolder && folderGraph
          ? {
              ...node,
              data: { ...node.data, fileCount: folderGraph.totalNodes },
            }
          : node;
      const isFocused =
        displayNode.data.kind === 'file'
          ? (focusedPaths?.has(displayNode.data.file.relativePath) ?? false)
          : focusedFolderPaths.has(displayNode.data.path);
      const isSelected = displayNode.data.kind === 'file'
        ? displayNode.data.file.relativePath === focusedPath
        : displayNode.data.path === selectedFolder;
      return {
        ...displayNode,
        selected: isSelected,
        zIndex: isSelected ? 100 : 10,
        className: (focusedPath || selectedFolder)
          ? isFocused
            ? 'is-focus-related'
            : 'is-focus-unrelated'
          : undefined,
        ...(isSelected
          ? {
              className: displayNode.data.kind === 'folder'
                ? 'is-focus-related is-folder-selected'
                : 'is-focus-related is-focus-selected',
            }
          : {}),
      };
    });
  }, [filteredFiles, focusedFolders, focusedPath, focusedPaths, folderGraph, selectedFolder, showFolders]);
  useEffect(() => {
    const flow = flowInstanceRef.current;
    if (!flow || loading || nodes.length === 0) return;
    const hasFocus = Boolean(focusedPath || selectedFolder);
    void flow.fitView({
      nodes: hasFocus ? nodes.map((node) => ({ id: node.id })) : undefined,
      padding: hasFocus ? 0.2 : 0.12,
      duration: 0,
    });
  }, [focusedPath, loading, nodes, selectedFolder]);
  const folderCount = useMemo(
    () => nodes.reduce((count, node) => count + Number(node.data.kind === 'folder'), 0),
    [nodes],
  );
  const visiblePaths = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  const filesByPath = useMemo(
    () => new Map((activeGraph?.nodes ?? []).map((node) => [node.relativePath, node])),
    [activeGraph],
  );
  const explorerGroups = useMemo(
    () => groupFiles(explorerFiles.filter((file) => languageFilter.has(file.language))),
    [explorerFiles, languageFilter],
  );
  const visibleExplorerFileCount = useMemo(
    () => explorerFiles.filter((file) => languageFilter.has(file.language)).length,
    [explorerFiles, languageFilter],
  );
  const selectedFolderFiles = useMemo(
    () =>
      selectedFolder
        ? (activeGraph?.nodes ?? []).filter((file) =>
            file.relativePath.startsWith(`${selectedFolder}/`),
          )
        : [],
    [activeGraph, selectedFolder],
  );
  const containmentEdges = useMemo(
    () => buildContainmentEdges(nodes, showContains, focusedFolders, focusedPaths),
    [nodes, showContains, focusedFolders, focusedPaths],
  );
  const edges = useMemo<Edge[]>(() => {
    if (!showImports) return containmentEdges;
    const relations = new Map<string, AnalysisGraph['edges'][number]>();
    for (const edge of activeGraph?.edges ?? []) {
      const isVisible =
        visiblePaths.has(fileNodeId(edge.fromPath)) &&
        visiblePaths.has(fileNodeId(edge.toPath)) &&
        (!focusedPath || edge.fromPath === focusedPath || edge.toPath === focusedPath);
      if (!isVisible) continue;
      const relationId = `${edge.fromPath}->${edge.toPath}`;
      if (!relations.has(relationId)) relations.set(relationId, edge);
    }
    const connectionCount = (path: string) => {
      const file = filesByPath.get(path);
      return file ? file.inDegree + file.outDegree : 0;
    };
    const rankedRelations = [...relations.values()].sort((left, right) => {
      const leftScore = Math.max(connectionCount(left.fromPath), connectionCount(left.toPath));
      const rightScore = Math.max(connectionCount(right.fromPath), connectionCount(right.toPath));
      return rightScore - leftScore;
    });
    const displayedRelations = rankedRelations.slice(
      0,
      focusedPath ? FOCUSED_EDGE_LIMIT : OVERVIEW_EDGE_LIMIT,
    );
    const importEdges: Edge[] = displayedRelations.map((edge) => {
      const sourceFile = filesByPath.get(edge.fromPath);
      const color =
        sourceFile?.language === 'typescript' ? mapPalette.typescript : mapPalette.javascript;
      const isFocused = Boolean(focusedPath || selectedFolder);
      return {
        id: `${edge.fromPath}->${edge.toPath}`,
        source: fileNodeId(edge.fromPath),
        target: fileNodeId(edge.toPath),
        type: 'default',
        zIndex: 0,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 9, height: 9 },
        style: {
          stroke: color,
          strokeWidth: isFocused ? 2.2 : 1,
          opacity: isFocused ? 0.96 : 0.1,
        },
        className: focusedPath ? 'is-focus-related' : undefined,
      };
    });
    const edgeLimit = focusedPath
      ? FOCUSED_EDGE_LIMIT
      : isSmallMap
        ? SMALL_OVERVIEW_EDGE_LIMIT
        : OVERVIEW_EDGE_LIMIT;
    return [...importEdges.slice(0, edgeLimit), ...containmentEdges];
  }, [
    activeGraph,
    containmentEdges,
    filesByPath,
    focusedPath,
    isSmallMap,
    selectedFolder,
    showImports,
    visiblePaths,
  ]);
  const graphEdgesByPath = useMemo(() => {
    const index = new Map<
      string,
      { incoming: AnalysisGraph['edges']; outgoing: AnalysisGraph['edges'] }
    >();
    for (const edge of activeGraph?.edges ?? []) {
      const outgoing = index.get(edge.fromPath) ?? { incoming: [], outgoing: [] };
      outgoing.outgoing.push(edge);
      index.set(edge.fromPath, outgoing);
      const incoming = index.get(edge.toPath) ?? { incoming: [], outgoing: [] };
      incoming.incoming.push(edge);
      index.set(edge.toPath, incoming);
    }
    return index;
  }, [activeGraph]);
  const incomingEdges = useMemo(
    () => graphEdgesByPath.get(selected?.relativePath ?? '')?.incoming ?? [],
    [graphEdgesByPath, selected],
  );
  const outgoingEdges = useMemo(
    () => graphEdgesByPath.get(selected?.relativePath ?? '')?.outgoing ?? [],
    [graphEdgesByPath, selected],
  );

  async function loadMoreExplorerFiles() {
    if (explorerLoadingMore || !explorerHasMore) return;
    const requestId = graphRequestId.current;
    const offset = explorerFiles.length;
    setExplorerLoadingMore(true);
    try {
      const nextPage = await listAnalysisFiles(projectId, analysisId, offset, EXPLORER_PAGE_SIZE);
      if (requestId !== graphRequestId.current) return;
      setExplorerFiles((current) =>
        current.length === offset ? [...current, ...nextPage] : current,
      );
      setExplorerHasMore(nextPage.length === EXPLORER_PAGE_SIZE);
    } catch {
      if (requestId === graphRequestId.current) {
        setError('More repository files could not be loaded.');
      }
    } finally {
      if (requestId === graphRequestId.current) setExplorerLoadingMore(false);
    }
  }

  async function runSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = query.trim();
    const requestId = ++searchRequestId.current;
    setError(null);
    setSearchPerformed(Boolean(normalized));
    setExplorerTab('explorer');
    setWorkspacePane('files');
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
    focusedGraphRequestId.current += 1;
    setFocusedGraph(null);
    setFolderGraph(null);
    setFolderLoading(false);
    setFolderGraph(null);
    setFolderLoading(false);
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
    const knownFile = filesByPath.get(path);
    setSelected(
      knownFile ?? {
        relativePath: path,
        language: language ?? 'typescript',
        sizeBytes: 0,
        inDegree: 0,
        outDegree: 0,
      },
    );

    // Request a compact neighborhood for the selected file. Keep the full overview
    // snapshot untouched so it can be restored without another database query.
    const requestId = focusedGraphRequestId.current;
    void getAnalysisGraph(projectId, analysisId, path, FOCUSED_NODE_LIMIT)
      .then((nextFocusedGraph) => {
        if (requestId !== focusedGraphRequestId.current) return;
        setFocusedGraph(nextFocusedGraph);
        const loadedFile = nextFocusedGraph.nodes.find((node) => node.relativePath === path);
        if (loadedFile) setSelected(loadedFile);
      })
      .catch(() => {
        // The overview still provides whatever saved links are already in memory.
      });
  };

  const showOverview = () => {
    focusedGraphRequestId.current += 1;
    setFocusedGraph(null);
    setFolderGraph(null);
    setFolderLoading(false);
    setFocusedPath(null);
    setSelected(null);
    setSelectedFolder(null);
  };

  const chooseFolder = (path: string) => {
    const requestId = ++focusedGraphRequestId.current;
    setError(null);
    setFocusedGraph(null);
    setFolderGraph(null);
    setFolderLoading(true);
    setFocusedPath(null);
    setSelected(null);
    setSelectedFolder(path);
    if (window.matchMedia('(max-width: 1279px)').matches) setWorkspacePane('details');

    const nodeLimit = window.matchMedia('(max-width: 1279px)').matches
      ? SMALL_OVERVIEW_NODE_LIMIT
      : OVERVIEW_NODE_LIMIT;
    void getAnalysisGraph(projectId, analysisId, null, nodeLimit, path)
      .then((nextFolderGraph) => {
        if (requestId === focusedGraphRequestId.current) setFolderGraph(nextFolderGraph);
      })
      .catch(() => {
        if (requestId === focusedGraphRequestId.current) {
          setError('Folder contents could not be loaded. Showing files from the current map.');
        }
      })
      .finally(() => {
        if (requestId === focusedGraphRequestId.current) setFolderLoading(false);
      });
  };

  return (
    <section
      className="flex h-full min-h-0 flex-col overflow-hidden"
      aria-label="Dependency map workspace"
    >
      {headerSearchTarget &&
        createPortal(
          <form
            className="mx-auto flex w-full max-w-2xl items-center"
            onSubmit={(event) => void runSearch(event)}
            role="search"
          >
            <label className="sr-only" htmlFor="map-file-search">
              Search files and map nodes
            </label>
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-card px-3 focus-within:border-muted-foreground">
              <SearchIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
              <input
                id="map-file-search"
                className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
                value={query}
                onChange={(event) => {
                  searchRequestId.current += 1;
                  setQuery(event.target.value);
                  setSearchPerformed(false);
                  setResults([]);
                  setSearching(false);
                }}
                placeholder="Search nodes by name or path…"
                autoComplete="off"
              />
              <button
                className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
                type="submit"
                aria-label={searching ? 'Searching nodes' : 'Search nodes'}
                title={searching ? 'Searching' : 'Search'}
                disabled={searching || !query.trim()}
              >
                <SearchIcon className="h-4 w-4" />
              </button>
            </div>
          </form>,
          headerSearchTarget,
        )}
      <nav
        className="grid shrink-0 grid-cols-3 border-b border-border xl:hidden"
        aria-label="Map workspace"
      >
        {(
          [
            ['files', 'Files'],
            ['map', 'Map'],
            ['details', 'Details'],
          ] as const
        ).map(([pane, label]) => (
          <button
            key={pane}
            type="button"
            aria-current={workspacePane === pane ? 'page' : undefined}
            onClick={() => setWorkspacePane(pane)}
            className={`min-h-11 border-b-2 px-3 text-sm font-medium ${workspacePane === pane ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground'}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {error && (
        <p className="mt-3 text-sm text-muted-foreground" role="alert">
          {error}
        </p>
      )}

      <div
        className="mt-2 grid min-h-0 flex-1 grid-cols-1 overflow-hidden xl:grid-cols-[var(--explorer-width)_var(--inspector-width)_minmax(360px,1fr)_var(--details-width)] 2xl:grid-cols-[var(--explorer-width)_var(--inspector-width)_minmax(400px,1fr)_var(--details-width)]"
        style={
          {
            '--explorer-width': explorerCollapsed ? '0px' : `${explorerWidth}px`,
            '--inspector-width': inspectorCollapsed ? '0px' : `${inspectorWidth}px`,
            '--details-width': detailsCollapsed ? '0px' : `${detailsWidth}px`,
          } as CSSProperties
        }
      >
        <aside
          className={`relative ${workspacePane === 'files' ? 'flex' : 'hidden xl:flex'} ${explorerCollapsed ? 'xl:invisible' : ''} h-full min-h-0 min-w-0 flex-col overflow-hidden border-r border-border bg-card`}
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
                onClick={() => {
                  setExplorerCollapsed(true);
                  setWorkspacePane('map');
                }}
              >
                <ChevronIcon direction="left" className="h-4 w-4" />
              </button>
            </div>
          </div>

          {explorerTab === 'filters' ? (
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Node types
              </h4>
              <button
                type="button"
                aria-pressed={languageFilter.size === 2}
                onClick={() => {
                  const next =
                    languageFilter.size === 2
                      ? new Set<LanguageFilter>()
                      : new Set<LanguageFilter>(['typescript', 'javascript']);
                  setLanguageFilter(next);
                  if (selected && !next.has(selected.language)) showOverview();
                }}
                className="mt-2 flex w-full items-center justify-between rounded px-2 py-2.5 text-sm text-muted-foreground hover:bg-background"
              >
                <span>All supported files</span>
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor:
                      languageFilter.size === 2 ? mapPalette.typescript : 'var(--border)',
                  }}
                />
              </button>
              {(['typescript', 'javascript'] as const).map((language) => (
                <label
                  key={language}
                  className="flex cursor-pointer items-center justify-between rounded px-2 py-2.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <span className="flex items-center gap-2">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor:
                          language === 'typescript' ? mapPalette.typescript : mapPalette.javascript,
                      }}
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
                      if (selected && !next.has(selected.language)) {
                        setSelected(null);
                        setFocusedPath(null);
                        setFocusedGraph(null);
                      }
                    }}
                  />
                </label>
              ))}
              <label className="mt-1 flex cursor-pointer items-center justify-between rounded px-2 py-2.5 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span
                    className="h-3 w-3 rounded-sm border"
                    style={{ borderColor: mapPalette.folder }}
                  />
                  Folders
                </span>
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showFolders}
                  onChange={(event) => setShowFolders(event.target.checked)}
                />
              </label>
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
                  onClick={showOverview}
                  className={`mt-2 rounded px-3 py-2 text-sm ${!focusedPath ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:bg-background'}`}
                >
                  Overview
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
                          onClick={() => {
                            chooseFile(file.relativePath, file.language);
                            setWorkspacePane('details');
                          }}
                          className="w-full rounded px-2 py-2 text-left hover:bg-background"
                        >
                          <span className="block truncate font-mono text-xs">
                            {file.relativePath}
                          </span>
                          <span className="mt-1 block text-[11px] text-muted-foreground">
                            {file.language} | {formatBytes(file.sizeBytes)}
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
                      Repository files
                    </p>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {visibleExplorerFileCount.toLocaleString()}
                      {graph && ` / ${graph.totalNodes.toLocaleString()}`}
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
                              onClick={() => {
                                chooseFile(file.relativePath, file.language);
                                setWorkspacePane('details');
                              }}
                              className={`flex w-full items-center gap-2 rounded px-2 py-2 text-left text-xs hover:bg-background ${focusedPath === file.relativePath ? 'bg-background text-foreground' : 'text-muted-foreground'}`}
                              title={file.relativePath}
                            >
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor:
                                    file.language === 'typescript'
                                      ? mapPalette.typescript
                                      : mapPalette.javascript,
                                }}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1 truncate font-mono">
                                {file.relativePath.split('/').at(-1)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                  {explorerHasMore && (
                    <button
                      className="m-2 w-[calc(100%-1rem)] rounded border border-border px-3 py-2 text-xs text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
                      type="button"
                      onClick={() => void loadMoreExplorerFiles()}
                      disabled={explorerLoadingMore}
                    >
                      {explorerLoadingMore ? 'Loading files…' : 'Load more repository files'}
                    </button>
                  )}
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
          className={`relative hidden h-full min-h-0 min-w-0 overflow-hidden border-r border-border bg-card xl:block ${inspectorCollapsed ? 'invisible' : ''}`}
        >
          {!inspectorCollapsed && (
            <CodeInspector
              selected={selected}
              source={source}
              sourceLines={sourceLines}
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

        <div
          className={`${workspacePane === 'map' ? 'flex' : 'hidden xl:flex'} h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5">
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                {filteredFiles.length.toLocaleString()}
                {selectedFolder && folderGraph
                  ? ` of ${folderGraph.totalNodes.toLocaleString()}`
                  : !focusedPath && !selectedFolder && graph && filteredFiles.length < graph.totalNodes
                    ? ` of ${graph.totalNodes.toLocaleString()}`
                    : ''}{' '}
                {selectedFolder ? 'files in folder' : 'files'} | {folderCount.toLocaleString()} folders
                {!focusedPath && !selectedFolder && graph && graph.totalNodes > filteredFiles.length && (
                  <span className="ml-2">Overview limited for performance</span>
                )}
              </span>
              <span className="text-border">/</span>
              <span>{edges.length.toLocaleString()} file links shown</span>
            </div>
            <div className="flex items-center gap-1">
              {(focusedPath || selectedFolder) && (
                <button
                  type="button"
                  onClick={showOverview}
                  className="rounded border border-border px-2 py-1 text-xs hover:bg-card"
                >
                  Overview
                </button>
              )}
              {explorerCollapsed && (
                <button
                  type="button"
                  onClick={() => setExplorerCollapsed(false)}
                  className="rounded border border-border px-2 py-1 text-xs hover:bg-card"
                >
                  Files
                </button>
              )}
              {inspectorCollapsed && (
                <button
                  type="button"
                  onClick={() => setInspectorCollapsed(false)}
                  className="hidden rounded border border-border px-2 py-1 text-xs hover:bg-card xl:block"
                >
                  Code
                </button>
              )}
              {detailsCollapsed && (
                <button
                  type="button"
                  onClick={() => setDetailsCollapsed(false)}
                  className="rounded border border-border px-2 py-1 text-xs hover:bg-card"
                >
                  Details
                </button>
              )}
            </div>
          </div>
          <div
            className={`code-graph-canvas relative min-h-0 flex-1 ${focusedPath || selectedFolder ? 'has-file-focus' : ''}`}
            ref={graphCanvasRef}
            aria-label="Interactive file dependency graph"
          >
            {(loading || folderLoading) && (
              <div
                className="absolute inset-0 z-10 grid place-items-center bg-background/80 text-sm text-muted-foreground"
                role="status"
              >
                Loading saved relationships…
              </div>
            )}
            {!loading && nodes.length === 0 ? (
              <div className="grid h-full place-items-center px-8 text-center text-sm text-muted-foreground">
                  {selectedFolder
                    ? 'This folder contains no supported files in the current scan.'
                    : focusedPath
                      ? 'No connected files were found for this selection.'
                  : 'This scan contains no supported source files to display.'}
              </div>
            ) : (
              <ReactFlow<MapNode, Edge>
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                minZoom={0.02}
                maxZoom={2.4}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable
                selectionOnDrag={false}
                selectNodesOnDrag={false}
                panOnDrag
                edgesFocusable={false}
                edgesReconnectable={false}
                onlyRenderVisibleElements
                onInit={(flow) => {
                  flowInstanceRef.current = flow;
                  setGraphZoomMode(flow.getViewport().zoom);
                }}
                onMove={(_, viewport) => {
                  setGraphZoomMode(viewport.zoom);
                }}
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
                {!focusedPath && !selectedFolder && !isSmallMap && nodes.length <= 600 && (
                  <MiniMap
                    pannable
                    zoomable
                    nodeColor={(node) => minimapNodeColor(node, focusedPath)}
                    maskColor="rgb(7 15 26 / 78%)"
                    className="!bg-card"
                  />
                )}
              </ReactFlow>
            )}
          </div>
        </div>

        <aside
          className={`relative ${workspacePane === 'details' ? 'flex' : 'hidden xl:flex'} ${detailsCollapsed ? 'xl:invisible' : ''} h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-card`}
        >
          <div className="flex min-h-11 items-center justify-between border-b border-border px-3">
            <h4 className="text-sm font-semibold">Details</h4>
            <button
              aria-label="Collapse details panel"
              className="rounded px-2 py-1 text-sm text-muted-foreground hover:bg-background hover:text-foreground"
              title="Collapse details"
              type="button"
              onClick={() => {
                setDetailsCollapsed(true);
                setWorkspacePane('map');
              }}
            >
              <ChevronIcon direction="right" className="h-4 w-4" />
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
                    {selectedFolderFiles.length.toLocaleString()}
                    {folderGraph && ` of ${folderGraph.totalNodes.toLocaleString()}`} files shown
                    in this folder.
                  </p>
                  <dl className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
                    <MapCount label="Files in folder" value={folderGraph?.totalNodes ?? selectedFolderFiles.length} />
                    <MapCount label="Internal links" value={folderGraph?.totalEdges ?? 0} />
                    <MapCount label="Visible folders" value={folderCount} />
                  </dl>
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
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor:
                          selected.language === 'typescript'
                            ? mapPalette.typescript
                            : mapPalette.javascript,
                      }}
                    />
                    {selected.language} | {formatBytes(selected.sizeBytes)}
                  </p>
                  <dl className="mt-4 space-y-2 border-t border-border pt-3 text-sm">
                    <MapCount label="Source lines" value={source?.lineCount ?? 0} />
                    <MapCount label="Imported by" value={selected.inDegree} />
                    <MapCount label="Imports" value={selected.outDegree} />
                  </dl>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    {focusedPath
                      ? 'This file and its direct neighbors are highlighted. Zoom in to isolate them; zoom out to restore the full map.'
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
                  <details className="mt-4 border-t border-border pt-3 xl:hidden" open>
                    <summary className="cursor-pointer text-sm font-semibold">
                      Open code inspector
                    </summary>
                    <div className="mt-3 flex h-[min(58dvh,620px)] min-h-[280px] overflow-hidden rounded border border-border bg-background">
                      <CodeInspector
                        selected={selected}
                        source={source}
                        sourceLines={sourceLines}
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
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: mapPalette.typescript }}
                  />{' '}
                  TypeScript file
                </li>
                <li className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: mapPalette.javascript }}
                  />{' '}
                  JavaScript file
                </li>
                <li className="flex items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 rounded-sm border"
                    style={{ borderColor: mapPalette.folder }}
                  />{' '}
                  Folder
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
                package imports and unresolved paths are not shown as file connections. The overview
                adjusts its visible graph size to keep the map responsive; search can find other
                repository files. Select one to see its direct connections and local source.
              </p>
            </details>
          </div>
          {!detailsCollapsed && <div {...resizeSeparator('details', -1)} />}
        </aside>
      </div>
    </section>
  );
}
