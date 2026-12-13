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
  ReactFlow,
  type Edge,
  type ReactFlowInstance,
  type Viewport,
} from '@xyflow/react';
import type { CSSProperties } from 'react';
// @ts-ignore - CSS is imported at runtime, while some TS setups do not expose its declarations.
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
import {
  buildContainmentEdges,
  dependencyRelationId,
  fileNodeId,
  groupFiles,
  layoutNodes,
} from './graph-model';
import { nodeTypes } from './GraphNodes';
import { ChevronIcon, SearchIcon } from './Icons';
import { mapPalette } from './palette';
import type { ExplorerTab, LanguageFilter, MapNode, WorkspacePane } from './types';
import { AIWorkspace } from '@/components/AIWorkspace';

type ResizablePane = 'explorer' | 'inspector' | 'details';
const OVERVIEW_NODE_LIMIT = 600;
const SMALL_OVERVIEW_NODE_LIMIT = 250;
const OVERVIEW_EDGE_LIMIT = 420;
const SMALL_OVERVIEW_EDGE_LIMIT = 140;
const FOCUSED_NODE_LIMIT = 500;
const FOCUSED_EDGE_LIMIT = 400;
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
  const [overviewHighlightPath, setOverviewHighlightPath] = useState<string | null>(null);
  const [highlightedRelation, setHighlightedRelation] = useState<string | null>(null);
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
  const [showReExports, setShowReExports] = useState(true);
  const [showContains, setShowContains] = useState(true);
  const [showFiles, setShowFiles] = useState(true);
  const [showFolders, setShowFolders] = useState(true);
  const [focusDepth, setFocusDepth] = useState(1);
  const [source, setSource] = useState<AnalysisSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [citationTarget, setCitationTarget] = useState<{ path: string; line: number } | null>(null);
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
  const relationStartViewport = useRef<Viewport | null>(null);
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
    relationStartViewport.current = null;
    setHighlightedRelation(null);
    setOverviewHighlightPath(null);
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

  const activeGraph =
    selectedFolder && folderGraph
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
    if (focusedPath) {
      return new Set((activeGraph?.nodes ?? []).map((file) => file.relativePath));
    }
    const focusPath = focusedPath ?? overviewHighlightPath;
    if (!focusPath) return null;
    const paths = new Set([focusPath]);
    for (const edge of activeGraph?.edges ?? []) {
      if (edge.fromPath === focusPath) paths.add(edge.toPath);
      else if (edge.toPath === focusPath) paths.add(edge.fromPath);
    }
    return paths;
  }, [activeGraph, focusedPath, overviewHighlightPath, selectedFolder]);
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
  // Node positions are stable while selection and relation highlighting change.
  // Keep layout out of those frequent updates so React Flow only receives new
  // visual state instead of recalculating the constellation on every click.
  const layout = useMemo(
    () =>
      layoutNodes(
        filteredFiles,
        showFolders && !overviewHighlightPath,
        focusedPath,
        selectedFolder,
      ),
    [filteredFiles, focusedPath, overviewHighlightPath, selectedFolder, showFolders],
  );
  const nodes = useMemo(() => {
    const focusedFolderPaths = focusedFolders ?? new Set<string>();
    const highlightedEdge = activeGraph?.edges.find(
      (edge) => dependencyRelationId(edge) === highlightedRelation,
    );
    const highlightedPaths = highlightedEdge
      ? [highlightedEdge.fromPath, highlightedEdge.toPath]
      : [];
    return layout
      .filter((node) => (node.data.kind === 'file' ? showFiles : true))
      .map((node) => {
        const filePath = node.data.kind === 'file' ? node.data.file.relativePath : null;
        const isFocused =
          node.data.kind === 'file'
            ? (focusedPaths?.has(node.data.file.relativePath) ?? false)
            : focusedFolderPaths.has(node.data.path);
        const isSelected =
          node.data.kind === 'file'
            ? node.data.file.relativePath === (focusedPath ?? overviewHighlightPath)
            : node.data.path === selectedFolder;
        const isHighlightedEndpoint = filePath !== null && highlightedPaths.includes(filePath);
        const showOverviewLabel = Boolean(
          overviewHighlightPath &&
          filePath &&
          (highlightedRelation ? isHighlightedEndpoint : isFocused),
        );
        const displayNode =
          node.data.kind === 'folder'
            ? node.data.path === selectedFolder && folderGraph
              ? { ...node, data: { ...node.data, fileCount: folderGraph.totalNodes } }
              : node
            : {
                ...node,
                data: {
                  ...node.data,
                  compact: !focusedPath && !selectedFolder && !showOverviewLabel,
                },
              };
        const isOverviewRelated = highlightedRelation ? isHighlightedEndpoint : isFocused;
        return {
          ...displayNode,
          selected: isSelected,
          zIndex: isSelected ? 100 : 10,
          style: highlightedRelation
            ? {
                opacity: isHighlightedEndpoint ? 1 : 0.16,
                transition: 'opacity 160ms ease',
              }
            : overviewHighlightPath
              ? {
                  opacity: isFocused ? 1 : 0.12,
                  transition: 'opacity 160ms ease',
                }
              : undefined,
          className: overviewHighlightPath
            ? isOverviewRelated
              ? 'is-focus-related'
              : 'is-focus-unrelated'
            : focusedPath || selectedFolder
              ? isFocused
                ? 'is-focus-related'
                : 'is-focus-unrelated'
              : undefined,
          ...(isSelected
            ? {
                className:
                  displayNode.data.kind === 'folder'
                    ? 'is-focus-related is-folder-selected'
                    : 'is-focus-related is-focus-selected',
              }
            : {}),
        };
      });
  }, [
    focusedFolders,
    focusedPath,
    focusedPaths,
    activeGraph,
    folderGraph,
    highlightedRelation,
    overviewHighlightPath,
    layout,
    selectedFolder,
    showFiles,
  ]);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const nodeLayoutKey = nodes.map((node) => node.id).join('\0');
  useEffect(() => {
    const flow = flowInstanceRef.current;
    const currentNodes = nodesRef.current;
    if (!flow || loading || currentNodes.length === 0) return;
    if (overviewHighlightPath && !focusedPath && !selectedFolder) return;
    const hasFocus = Boolean(focusedPath || selectedFolder);
    void flow.fitView({
      nodes: hasFocus ? currentNodes.map((node) => ({ id: node.id })) : undefined,
      padding: hasFocus ? 0.2 : 0.12,
      duration: 0,
    });
  }, [focusedPath, loading, nodeLayoutKey, overviewHighlightPath, selectedFolder]);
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
    const visibleContainmentEdges = highlightedRelation
      ? containmentEdges.map((edge) => ({
          ...edge,
          style: { ...edge.style, opacity: 0.06 },
        }))
      : containmentEdges;
    if (!showImports && !showReExports) return visibleContainmentEdges;
    const relations = new Map<string, AnalysisGraph['edges'][number]>();
    for (const edge of activeGraph?.edges ?? []) {
      if (edge.reExport ? !showReExports : !showImports) continue;
      const isVisible =
        visiblePaths.has(fileNodeId(edge.fromPath)) &&
        visiblePaths.has(fileNodeId(edge.toPath)) &&
        (!focusedPath || edge.fromPath === focusedPath || edge.toPath === focusedPath);
      if (!isVisible) continue;
      const relationId = dependencyRelationId(edge);
      if (!relations.has(relationId)) relations.set(relationId, edge);
    }
    const connectionCount = (path: string) => {
      const file = filesByPath.get(path);
      return file ? file.inDegree + file.outDegree : 0;
    };
    const rankedRelations = [...relations.values()].sort((left, right) => {
      const selectedPriority = (edge: AnalysisGraph['edges'][number]) => {
        if (dependencyRelationId(edge) === highlightedRelation) return 2;
        if (focusedPath && (edge.fromPath === focusedPath || edge.toPath === focusedPath)) {
          return 1;
        }
        if (
          overviewHighlightPath &&
          (edge.fromPath === overviewHighlightPath || edge.toPath === overviewHighlightPath)
        ) {
          return 1;
        }
        return 0;
      };
      const priorityDifference = selectedPriority(right) - selectedPriority(left);
      if (priorityDifference !== 0) return priorityDifference;
      const leftScore = Math.max(connectionCount(left.fromPath), connectionCount(left.toPath));
      const rightScore = Math.max(connectionCount(right.fromPath), connectionCount(right.toPath));
      return rightScore - leftScore;
    });
    const displayedRelations = rankedRelations.slice(
      0,
      focusedPath ? FOCUSED_EDGE_LIMIT : OVERVIEW_EDGE_LIMIT,
    );
    const importEdges: Edge[] = displayedRelations.map((edge) => {
      const isConnectedToOverviewFocus =
        Boolean(overviewHighlightPath) &&
        (edge.fromPath === overviewHighlightPath || edge.toPath === overviewHighlightPath);
      const isFocused = Boolean(focusedPath || selectedFolder || isConnectedToOverviewFocus);
      const relationId = dependencyRelationId(edge);
      const isSelectedRelation = highlightedRelation === relationId;
      const isDimmed = highlightedRelation !== null && !isSelectedRelation;
      const relationColor = edge.reExport ? mapPalette.reExportEdge : mapPalette.importEdge;
      const color = isSelectedRelation ? mapPalette.selected : relationColor;
      return {
        id: relationId,
        source: fileNodeId(edge.fromPath),
        target: fileNodeId(edge.toPath),
        type: 'default',
        zIndex: 0,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color,
          width: isSelectedRelation ? 18 : isFocused ? 16 : 13,
          height: isSelectedRelation ? 18 : isFocused ? 16 : 13,
          strokeWidth: isSelectedRelation ? 2 : 1.6,
        },
        style: {
          stroke: color,
          strokeWidth: isSelectedRelation ? 3.2 : isFocused ? 2.4 : 1.1,
          opacity: isSelectedRelation
            ? 1
            : isDimmed
              ? 0.045
              : overviewHighlightPath
                ? isConnectedToOverviewFocus
                  ? 0.98
                  : 0.055
                : isFocused
                  ? 0.65
                  : 0.32,
        },
        className: isSelectedRelation ? 'is-selected-relation' : undefined,
      };
    });
    const edgeLimit = focusedPath
      ? FOCUSED_EDGE_LIMIT
      : isSmallMap
        ? SMALL_OVERVIEW_EDGE_LIMIT
        : OVERVIEW_EDGE_LIMIT;
    return [...importEdges.slice(0, edgeLimit), ...visibleContainmentEdges];
  }, [
    activeGraph,
    containmentEdges,
    filesByPath,
    focusedPath,
    highlightedRelation,
    isSmallMap,
    overviewHighlightPath,
    selectedFolder,
    showImports,
    showReExports,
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

  const loadFocusedGraph = (path: string, depth = focusDepth) => {
    const requestId = ++focusedGraphRequestId.current;
    void getAnalysisGraph(projectId, analysisId, path, FOCUSED_NODE_LIMIT, null, depth)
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

  const chooseFile = (path: string, language?: LanguageFilter) => {
    setCitationTarget(null);
    relationStartViewport.current = null;
    setHighlightedRelation(null);
    setOverviewHighlightPath(null);
    focusedGraphRequestId.current += 1;
    setFocusedGraph(null);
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

    // Keep the overview snapshot cached; focused depth only reloads a bounded neighborhood.
    loadFocusedGraph(path);
  };

  const showOverview = () => {
    relationStartViewport.current = null;
    setHighlightedRelation(null);
    setOverviewHighlightPath(null);
    focusedGraphRequestId.current += 1;
    setFocusedGraph(null);
    setFolderGraph(null);
    setFolderLoading(false);
    setFocusedPath(null);
    setSelected(null);
    setSelectedFolder(null);
  };

  const chooseFolder = (path: string) => {
    relationStartViewport.current = null;
    setHighlightedRelation(null);
    setOverviewHighlightPath(null);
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

  const highlightOverviewFile = (file: AnalysisGraphNode) => {
    relationStartViewport.current = null;
    focusedGraphRequestId.current += 1;
    setFocusedGraph(null);
    setFolderGraph(null);
    setFolderLoading(false);
    setFocusedPath(null);
    setSelectedFolder(null);
    setHighlightedRelation(null);
    setSelected(file);
    setOverviewHighlightPath(file.relativePath);
  };

  const highlightRelationship = (edge: AnalysisGraph['edges'][number]) => {
    const relationId = dependencyRelationId(edge);
    if (highlightedRelation === relationId) {
      clearHighlightedRelation();
      return;
    }
    const flow = flowInstanceRef.current;
    if (!highlightedRelation) relationStartViewport.current = flow?.getViewport() ?? null;
    setHighlightedRelation(relationId);
    if (edge.reExport) setShowReExports(true);
    else setShowImports(true);
    setWorkspacePane('map');
    void flow?.fitView({
      nodes: [{ id: fileNodeId(edge.fromPath) }, { id: fileNodeId(edge.toPath) }],
      padding: 0.45,
      duration: 280,
      maxZoom: 1.35,
    });
  };

  const clearHighlightedRelation = () => {
    setHighlightedRelation(null);
    const previousViewport = relationStartViewport.current;
    relationStartViewport.current = null;
    if (previousViewport) {
      void flowInstanceRef.current?.setViewport(previousViewport, { duration: 240 });
    }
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
        className="grid shrink-0 grid-cols-4 border-b border-border xl:hidden"
        aria-label="Map workspace"
      >
        {(
          [
            ['files', 'Files'],
            ['map', 'Map'],
            ['details', 'Details'],
            ['ai', 'AI'],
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
              <label className="mt-2 flex cursor-pointer items-center justify-between rounded px-2 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-sky-400" />
                  Files
                </span>
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showFiles}
                  onChange={(event) => setShowFiles(event.target.checked)}
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded px-2 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span
                    className="h-2 w-2 rounded-sm border"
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
              <h4 className="mt-4 border-t border-border pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Languages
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
              <h4 className="mt-5 border-t border-border pt-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                Edge types
              </h4>
              <label className="mt-2 flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span
                    className="h-0.5 w-4 rounded-full"
                    style={{ backgroundColor: mapPalette.importEdge }}
                    aria-hidden="true"
                  />
                  Imports
                </span>
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showImports}
                  onChange={(event) => setShowImports(event.target.checked)}
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span
                    className="h-0.5 w-4 rounded-full"
                    style={{ backgroundColor: mapPalette.reExportEdge }}
                    aria-hidden="true"
                  />
                  Re-exports
                </span>
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showReExports}
                  onChange={(event) => setShowReExports(event.target.checked)}
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-2 text-sm text-muted-foreground hover:bg-background hover:text-foreground">
                <span className="flex items-center gap-2">
                  <span
                    className="h-0.5 w-4 rounded-full"
                    style={{ backgroundColor: mapPalette.folderEdge }}
                    aria-hidden="true"
                  />
                  Folder contents
                </span>
                <input
                  className="h-4 w-4 accent-foreground"
                  type="checkbox"
                  checked={showContains}
                  onChange={(event) => setShowContains(event.target.checked)}
                />
              </label>
              <div className="mt-4 border-t border-border pt-4">
                <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  Focus depth
                </h4>
                <p className="mt-1 text-xs text-muted-foreground">
                  All shows up to 500 reachable files. Hop limits keep the view focused.
                </p>
                <div className="mt-2 grid grid-cols-3 gap-1">
                  {([0, 1, 2, 3, 5] as const).map((depth) => (
                    <button
                      key={depth}
                      type="button"
                      disabled={!focusedPath}
                      aria-pressed={focusDepth === depth}
                      onClick={() => {
                        setFocusDepth(depth);
                        if (focusedPath) loadFocusedGraph(focusedPath, depth);
                      }}
                      className={`rounded px-1.5 py-2 text-xs ${focusDepth === depth ? 'bg-sky-950 text-sky-100 ring-1 ring-sky-400/60' : 'text-muted-foreground hover:bg-background'} disabled:cursor-not-allowed disabled:opacity-40`}
                    >
                      {depth === 0 ? 'All' : `${depth} ${depth === 1 ? 'hop' : 'hops'}`}
                    </button>
                  ))}
                </div>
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
              <div className="mt-4 border-t border-border pt-4">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Color legend
                </h4>
                <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-2">
                    <i
                      className="h-0.5 w-4 rounded-full"
                      style={{ backgroundColor: mapPalette.importEdge }}
                    />
                    Imports
                  </span>
                  <span className="flex items-center gap-2">
                    <i
                      className="h-0.5 w-4 rounded-full"
                      style={{ backgroundColor: mapPalette.reExportEdge }}
                    />
                    Re-exports
                  </span>
                  <span className="flex items-center gap-2">
                    <i
                      className="h-0.5 w-4 rounded-full"
                      style={{ backgroundColor: mapPalette.folderEdge }}
                    />
                    Contains
                  </span>
                  <span className="flex items-center gap-2">
                    <i className="h-2 w-2 rounded-full bg-sky-400" />
                    Files
                  </span>
                  <span className="flex items-center gap-2">
                    <i
                      className="h-2 w-2 rounded-sm border"
                      style={{ borderColor: mapPalette.folder }}
                    />
                    Folders
                  </span>
                </div>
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
              citationLine={
                citationTarget && citationTarget.path === selected?.relativePath
                  ? citationTarget.line
                  : null
              }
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
                  : !focusedPath &&
                      !selectedFolder &&
                      graph &&
                      filteredFiles.length < graph.totalNodes
                    ? ` of ${graph.totalNodes.toLocaleString()}`
                    : ''}{' '}
                {selectedFolder ? 'files in folder' : 'files'}
                {!overviewHighlightPath && ` | ${folderCount.toLocaleString()} folders`}
                {!focusedPath &&
                  !selectedFolder &&
                  graph &&
                  graph.totalNodes > filteredFiles.length && (
                    <span className="ml-2">Overview limited for performance</span>
                  )}
              </span>
              <span className="text-border">/</span>
              <span>{edges.length.toLocaleString()} file links shown</span>
            </div>
            <div className="flex items-center gap-1">
              {(focusedPath || selectedFolder || overviewHighlightPath) && (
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
              <button
                type="button"
                onClick={() => {
                  setWorkspacePane('ai');
                  setDetailsCollapsed(false);
                }}
                className="rounded border border-border px-2 py-1 text-xs hover:bg-card"
                aria-label="Open AI panel"
                title="Open AI panel"
              >
                AI
              </button>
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
            className={`code-graph-canvas relative min-h-0 flex-1 ${focusedPath || selectedFolder ? 'has-file-focus' : ''} ${!focusedPath && !selectedFolder ? 'is-overview-map' : ''}`}
            ref={graphCanvasRef}
            aria-label="Interactive file dependency graph"
          >
            {(focusedPath || selectedFolder || overviewHighlightPath) && (
              <div
                className="absolute left-3 top-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-md border border-sky-800/70 bg-[#101c2b]/95 px-3 py-2 text-sm shadow-lg backdrop-blur-sm"
                role="status"
                aria-live="polite"
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-sky-300" />
                <span className="min-w-0 truncate font-medium">
                  {selectedFolder
                    ? `${selectedFolder.split('/').at(-1)}/`
                    : (focusedPath ?? overviewHighlightPath)?.split('/').at(-1)}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {selectedFolder ? 'Folder' : 'File'}
                </span>
                <button
                  className="ml-1 shrink-0 border-l border-border/70 pl-2 text-xs text-sky-200 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300"
                  type="button"
                  onClick={showOverview}
                  aria-label="Clear selected node"
                >
                  Clear
                </button>
              </div>
            )}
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
                panOnDrag={[0]}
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
                    const clickedPath = node.data.file.relativePath;
                    if (focusedPath) {
                      if (clickedPath === focusedPath) {
                        clearHighlightedRelation();
                        return;
                      }
                      const connectingEdge = activeGraph?.edges.find(
                        (edge) =>
                          (edge.fromPath === focusedPath && edge.toPath === clickedPath) ||
                          (edge.fromPath === clickedPath && edge.toPath === focusedPath),
                      );
                      if (connectingEdge) {
                        const relationId = dependencyRelationId(connectingEdge);
                        if (highlightedRelation === relationId) {
                          chooseFile(clickedPath, node.data.file.language);
                        } else {
                          highlightRelationship(connectingEdge);
                        }
                      }
                    } else if (overviewHighlightPath !== clickedPath) {
                      highlightOverviewFile(node.data.file);
                    }
                  } else {
                    if (selectedFolder === node.data.path) {
                      showOverview();
                    } else {
                      chooseFolder(node.data.path);
                    }
                  }
                }}
                onNodeDoubleClick={(_, node) => {
                  if (focusedPath) return;
                  if (node.data.kind === 'file') {
                    chooseFile(node.data.file.relativePath, node.data.file.language);
                  } else {
                    chooseFolder(node.data.path);
                  }
                }}
                onPaneClick={clearHighlightedRelation}
                proOptions={{ hideAttribution: true }}
              >
                <Controls showInteractive={false} />
              </ReactFlow>
            )}
          </div>
        </div>

        <aside
          className={`relative ${workspacePane === 'details' || workspacePane === 'ai' ? 'flex' : 'hidden xl:flex'} ${detailsCollapsed ? 'xl:invisible' : ''} h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-card`}
        >
          <div className="flex min-h-11 items-center justify-between border-b border-border px-3">
            <div className="flex items-center gap-1" role="tablist" aria-label="Map side panel">
              <button
                className={`rounded px-2 py-1 text-sm ${workspacePane !== 'ai' ? 'bg-background font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                type="button"
                role="tab"
                aria-selected={workspacePane !== 'ai'}
                onClick={() => setWorkspacePane('details')}
              >
                Details
              </button>
              <button
                className={`rounded px-2 py-1 text-sm ${workspacePane === 'ai' ? 'bg-background font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                type="button"
                role="tab"
                aria-selected={workspacePane === 'ai'}
                onClick={() => setWorkspacePane('ai')}
              >
                AI
              </button>
            </div>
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
          <div className="min-h-0 flex-1 overflow-auto">
            {workspacePane === 'ai' ? (
              <div role="tabpanel" aria-label="AI assistant" className="h-full">
                <AIWorkspace
                  projectId={projectId}
                  analysisId={analysisId}
                  mapSelectedPath={selected?.relativePath ?? null}
                />
              </div>
            ) : (
              <div role="tabpanel" aria-label="Details" className="space-y-2 overflow-auto p-2">
                <section
                  className="rounded-md border border-border bg-card p-3"
                  aria-labelledby="selected-file-heading"
                >
                  <h4
                    id="selected-file-heading"
                    className="text-xs font-semibold text-muted-foreground"
                  >
                    {selectedFolder ? 'Folder' : selected ? 'File' : 'Selection'}
                  </h4>
                  {selectedFolder ? (
                    <>
                      <p className="mt-2 break-words font-mono text-sm font-medium leading-5">
                        {selectedFolder.split('/').at(-1)}/
                      </p>
                      <p className="mt-1 break-words font-mono text-xs text-muted-foreground">
                        {selectedFolder}
                      </p>
                      <dl className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
                        <MapCount
                          label="Files"
                          value={folderGraph?.totalNodes ?? selectedFolderFiles.length}
                        />
                        <MapCount label="Connections" value={folderGraph?.totalEdges ?? 0} />
                      </dl>
                      <p className="mt-3 border-t border-border pt-3 text-xs font-medium text-muted-foreground">
                        Files in this folder
                      </p>
                      <ul className="mt-1 max-h-72 space-y-1 overflow-auto">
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
                      <p className="mt-2 break-words font-mono text-sm font-medium leading-5">
                        {selected.relativePath.split('/').at(-1)}
                      </p>
                      <p className="mt-1 break-words font-mono text-xs leading-5 text-muted-foreground">
                        {selected.relativePath.includes('/')
                          ? selected.relativePath.slice(0, selected.relativePath.lastIndexOf('/'))
                          : 'Project root'}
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
                        <span className="capitalize">{selected.language}</span>
                        <span aria-hidden="true">|</span>
                        {formatBytes(selected.sizeBytes)}
                      </p>
                      <dl className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
                        <MapCount label="Source lines" value={source?.lineCount ?? 0} />
                        <MapCount label="Imported by" value={selected.inDegree} />
                        <MapCount label="Imports" value={selected.outDegree} />
                      </dl>
                      {outgoingEdges.length > 0 && (
                        <RelationshipList
                          title="Imports"
                          edges={outgoingEdges}
                          pathKey="toPath"
                          emptyText="No resolved local imports from this file."
                          selectedRelation={highlightedRelation}
                          onSelect={highlightRelationship}
                        />
                      )}
                      {incomingEdges.length > 0 && (
                        <RelationshipList
                          title="Imported by"
                          edges={incomingEdges}
                          pathKey="fromPath"
                          emptyText="No resolved local imports point to this file."
                          selectedRelation={highlightedRelation}
                          onSelect={highlightRelationship}
                        />
                      )}
                      <details className="mt-4 border-t border-border pt-3 xl:hidden" open>
                        <summary className="cursor-pointer text-sm font-semibold">
                          Open code inspector
                        </summary>
                        <div className="mt-3 flex h-[min(58dvh,620px)] min-h-[280px] overflow-hidden rounded border border-border bg-background">
                          <CodeInspector
                            selected={selected}
                            citationLine={
                              citationTarget?.path === selected.relativePath
                                ? citationTarget.line
                                : null
                            }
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
                    <p className="mt-2 text-sm leading-5 text-muted-foreground">
                      Choose a file or folder to see its details.
                    </p>
                  )}
                </section>

                <details className="rounded-md border border-border bg-card p-3">
                  <summary className="cursor-pointer text-sm font-medium">Legend</summary>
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
                  </ul>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    Arrows point from an importing file to the file it uses.
                  </p>
                </details>

                <details className="rounded-md border border-border bg-card p-3">
                  <summary className="cursor-pointer text-sm font-medium">About the map</summary>
                  <p className="mt-3 text-sm leading-5 text-muted-foreground">
                    Lines show local imports resolved during the scan. External packages and
                    unresolved paths are not shown. Click a file to highlight its connections;
                    double-click it to open its focused view.
                  </p>
                </details>
              </div>
            )}
          </div>
          {!detailsCollapsed && <div {...resizeSeparator('details', -1)} />}
        </aside>
      </div>
    </section>
  );
}
