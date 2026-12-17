import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { useAiActivity } from '@/lib/ai-activity';
import {
  getAnalysisGraph,
  getDeadCodeReport,
  listAnalysisFiles,
  searchAnalysisFiles,
  type AnalysisGraph,
  type AnalysisGraphNode,
  type DeadCodeReport,
  type ScannedFile,
} from '@/lib/analysis';
import type { MapFocusContext } from '@/lib/gemini';
import { CodeInspector } from './CodeInspector';
import { DetailsSidePanel } from './DetailsSidePanel';
import { ExplorerSidebar } from './ExplorerSidebar';
import {
  buildContainmentEdges,
  computeBlastRadius,
  computeRefactorImpact,
  dependencyRelationId,
  fileNodeId,
  folderNodeId,
  groupFiles,
  hotspotColor,
  layoutNodes,
} from './graph-model';
import { GraphCanvas, type GraphCanvasHandle, type GraphViewport } from './GraphCanvas';
import { useInspectorSource } from './hooks/useInspectorSource';
import { usePaneResize } from './hooks/usePaneResize';
import { MapSearchSlot } from './MapSearchSlot';
import { ALL_LANGUAGES, mapPalette } from './palette';
import type {
  ExplorerTab,
  LanguageFilter,
  MapEdge,
  MapLens,
  MapNode,
  WorkspacePane,
} from './types';

const OVERVIEW_NODE_LIMIT = 10_000;
const SMALL_OVERVIEW_NODE_LIMIT = 4_000;
const OVERVIEW_EDGE_LIMIT = 4_000;
const SMALL_OVERVIEW_EDGE_LIMIT = 2_000;
const FOCUSED_NODE_LIMIT = 2_000;
const FOCUSED_EDGE_LIMIT = 2_000;
const EXPLORER_PAGE_SIZE = 10_000;
const MAX_OPEN_TABS = 24;

export default function ArchitectureMap({
  projectId,
  analysisId,
  initialCitation,
  onExpandAI,
  onFocusChange,
}: {
  projectId: string;
  analysisId: string;
  initialCitation?: { analysisId: string; path: string; line: number; id: number } | null;
  onExpandAI?: () => void;
  onFocusChange?: (focus: MapFocusContext) => void;
}) {
  const [graph, setGraph] = useState<AnalysisGraph | null>(null);
  const [explorerFiles, setExplorerFiles] = useState<ScannedFile[]>([]);
  const [focusedGraph, setFocusedGraph] = useState<AnalysisGraph | null>(null);
  const [folderGraph, setFolderGraph] = useState<AnalysisGraph | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [overviewHighlightPath, setOverviewHighlightPath] = useState<string | null>(null);
  const [highlightedRelation, setHighlightedRelation] = useState<string | null>(null);
  const [selected, setSelected] = useState<AnalysisGraphNode | null>(null);
  const [openTabs, setOpenTabs] = useState<AnalysisGraphNode[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ScannedFile[]>([]);
  const [searchPerformed, setSearchPerformed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>('explorer');
  const [workspacePane, setWorkspacePane] = useState<WorkspacePane>('map');
  const [mapLens, setMapLens] = useState<MapLens>('default');
  const [minDegreeFilter, setMinDegreeFilter] = useState<0 | 1 | 3>(0);
  const [explorerFilter, setExplorerFilter] = useState('');
  const [explorerAllOpen, setExplorerAllOpen] = useState(true);
  const [explorerTreeVersion, setExplorerTreeVersion] = useState(0);
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [languageFilter, setLanguageFilter] = useState<Set<LanguageFilter>>(
    () => new Set(ALL_LANGUAGES),
  );
  const [showImports, setShowImports] = useState(true);
  const [showReExports, setShowReExports] = useState(true);
  const [showContains, setShowContains] = useState(true);
  const [showFiles, setShowFiles] = useState(true);
  const [showFolders, setShowFolders] = useState(true);
  const [focusDepth, setFocusDepth] = useState(1);
  const [citationTarget, setCitationTarget] = useState<{ path: string; line: number } | null>(null);
  const [explorerCollapsed, setExplorerCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [aiDraft, setAiDraft] = useState<{
    id: number;
    text: string;
    mode: 'architecture' | 'file' | 'suggestions';
  } | null>(null);
  const aiActivity = useAiActivity(projectId);
  const [deadCodeReport, setDeadCodeReport] = useState<DeadCodeReport | null>(null);
  const [deadCodeLoading, setDeadCodeLoading] = useState(false);
  const { explorerWidth, inspectorWidth, detailsWidth, resizeSeparator } = usePaneResize();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [headerSearchTarget, setHeaderSearchTarget] = useState<HTMLElement | null>(null);
  const [isSmallMap, setIsSmallMap] = useState(false);
  const graphRequestId = useRef(0);
  const focusedGraphRequestId = useRef(0);
  const searchRequestId = useRef(0);
  const graphCanvasRef = useRef<HTMLDivElement | null>(null);
  const canvasHandleRef = useRef<GraphCanvasHandle | null>(null);
  const relationStartViewport = useRef<GraphViewport | null>(null);

  const loadGraph = useCallback(async () => {
    const requestId = ++graphRequestId.current;
    focusedGraphRequestId.current += 1;
    setLoading(true);
    setFolderLoading(false);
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
      }
    } finally {
      if (requestId === graphRequestId.current) setLoading(false);
    }
  }, [analysisId, projectId]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    setHeaderSearchTarget(document.getElementById('map-node-search-slot'));
    const media = window.matchMedia('(max-width: 1279px)');
    const update = () => setIsSmallMap(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const selectedRelativePath = selected?.relativePath ?? null;
  const { source, sourceLoading, sourceLoadingMore, sourceError, loadMoreSourceLines } =
    useInspectorSource({
      projectId,
      analysisId,
      selectedRelativePath,
      citationTarget,
    });

  useEffect(() => {
    setOpenTabs([]);
    setDeadCodeReport(null);
    let active = true;
    setDeadCodeLoading(true);
    void getDeadCodeReport(projectId, analysisId)
      .then((report) => {
        if (active) setDeadCodeReport(report);
      })
      .catch(() => {
        if (active) setDeadCodeReport(null);
      })
      .finally(() => {
        if (active) setDeadCodeLoading(false);
      });
    return () => {
      active = false;
    };
  }, [analysisId, projectId]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        setQuickJumpOpen(true);
      } else if (!isTyping && event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
        setQuickJumpOpen(true);
      } else if (event.key === 'Escape' && quickJumpOpen) {
        setQuickJumpOpen(false);
        searchInputRef.current?.blur();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [quickJumpOpen]);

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
    const files = (activeGraph?.nodes ?? []).filter(
      (file) =>
        languageFilter.has(file.language) &&
        (minDegreeFilter === 0 ||
          file.inDegree + file.outDegree >= minDegreeFilter ||
          file.relativePath === focusedPath ||
          file.relativePath === selected?.relativePath),
    );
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
  }, [
    activeGraph,
    focusedPath,
    focusedPaths,
    languageFilter,
    minDegreeFilter,
    selected,
    selectedFolder,
  ]);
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
  const layoutResult = useMemo(
    () =>
      layoutNodes(
        filteredFiles,
        showFolders && !overviewHighlightPath,
        focusedPath,
        selectedFolder,
      ),
    [filteredFiles, focusedPath, overviewHighlightPath, selectedFolder, showFolders],
  );
  const halos = layoutResult.halos;
  const highlightedEdgeEndpoints = useMemo(() => {
    if (!highlightedRelation) return null;
    for (const edge of activeGraph?.edges ?? []) {
      if (dependencyRelationId(edge) === highlightedRelation) {
        return { fromPath: edge.fromPath, toPath: edge.toPath, reExport: edge.reExport };
      }
    }
    return null;
  }, [activeGraph, highlightedRelation]);
  const mapFocusContext = useMemo<MapFocusContext>(
    () => ({
      selectedPath: selected?.relativePath ?? focusedPath ?? overviewHighlightPath ?? null,
      selectedFolder,
      highlightedEdge: highlightedEdgeEndpoints,
      viewMode: selectedFolder ? 'folder' : focusedPath ? 'file' : 'overview',
    }),
    [focusedPath, highlightedEdgeEndpoints, overviewHighlightPath, selected, selectedFolder],
  );
  useEffect(() => {
    onFocusChange?.(mapFocusContext);
  }, [mapFocusContext, onFocusChange]);
  const blastTargetPath = selected?.relativePath ?? focusedPath ?? overviewHighlightPath ?? null;
  const blastRadius = useMemo(
    () =>
      blastTargetPath && activeGraph?.edges
        ? computeBlastRadius(blastTargetPath, activeGraph.edges, 4)
        : null,
    [activeGraph, blastTargetPath],
  );
  const refactorImpact = useMemo(
    () =>
      selected && activeGraph
        ? computeRefactorImpact(
            selected.relativePath,
            activeGraph.nodes,
            activeGraph.edges,
            activeGraph.totalNodes,
            4,
          )
        : null,
    [activeGraph, selected],
  );
  const aiTargetSet = useMemo(() => {
    if (!aiActivity.active) return null;
    const targets = new Set<string>(aiActivity.visitedTargets);
    if (aiActivity.current?.target) {
      targets.add(aiActivity.current.target);
    }
    return targets.size > 0 ? targets : null;
  }, [aiActivity]);
  const aiFocusNodeIds = useMemo(() => {
    if (!aiTargetSet) return undefined;
    const ids = new Set<string>();
    for (const target of aiTargetSet) {
      ids.add(fileNodeId(target));
      ids.add(folderNodeId(target));
      const parts = target.split('/');
      if (parts.length > 1) {
        const folder = parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
        if (folder) ids.add(folderNodeId(folder));
      }
    }
    return ids;
  }, [aiTargetSet]);
  const aiActiveScanRange =
    aiActivity.active && selected && aiActivity.readingFile === selected.relativePath
      ? aiActivity.readingRange
      : null;
  const maxFileDegree = useMemo(() => {
    let max = 0;
    for (const file of filteredFiles) {
      const d = file.inDegree + file.outDegree;
      if (d > max) max = d;
    }
    return max;
  }, [filteredFiles]);
  const quickJumpMatches = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    const pool = activeGraph?.nodes ?? [];
    const scored: Array<{ file: AnalysisGraphNode; score: number }> = [];
    for (const file of pool) {
      const lower = file.relativePath.toLowerCase();
      const base = lower.slice(lower.lastIndexOf('/') + 1);
      if (base === term) scored.push({ file, score: 100 });
      else if (base.startsWith(term)) scored.push({ file, score: 80 });
      else if (base.includes(term)) scored.push({ file, score: 60 });
      else if (lower.includes(term)) scored.push({ file, score: 40 });
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        b.file.inDegree + b.file.outDegree - (a.file.inDegree + a.file.outDegree),
    );
    return scored.slice(0, 8).map((item) => item.file);
  }, [activeGraph, query]);
  const cleanupLookup = useMemo(() => {
    const orphans = new Set<string>();
    const unusedExportFiles = new Set<string>();
    if (deadCodeReport) {
      for (const file of deadCodeReport.orphanFiles) {
        orphans.add(file.relativePath);
      }
      for (const sym of deadCodeReport.unusedExports) {
        unusedExportFiles.add(sym.relativePath);
      }
    }
    return { orphans, unusedExportFiles };
  }, [deadCodeReport]);
  const nodes = useMemo<MapNode[]>(() => {
    const focusedFolderPaths = focusedFolders ?? new Set<string>();
    const impactActive = mapLens === 'impact' && blastRadius !== null && blastTargetPath !== null;
    const cleanupActive = mapLens === 'cleanup' && deadCodeReport !== null;
    return layoutResult.nodes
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
        const isHighlightedEndpoint =
          filePath !== null &&
          highlightedEdgeEndpoints !== null &&
          (filePath === highlightedEdgeEndpoints.fromPath ||
            filePath === highlightedEdgeEndpoints.toPath);
        const isOverviewRelated = highlightedRelation ? isHighlightedEndpoint : isFocused;

        const upstreamHop =
          filePath && impactActive ? blastRadius.upstream.get(filePath) : undefined;
        const downstreamHop =
          filePath && impactActive ? blastRadius.downstream.get(filePath) : undefined;
        const inImpactSet =
          impactActive &&
          (filePath === blastTargetPath ||
            upstreamHop !== undefined ||
            downstreamHop !== undefined);

        const isOrphanFile = Boolean(filePath && cleanupLookup.orphans.has(filePath));
        const hasUnusedExports = Boolean(filePath && cleanupLookup.unusedExportFiles.has(filePath));
        const inCleanupSet = cleanupActive && (isOrphanFile || hasUnusedExports);

        const dimmed = highlightedRelation
          ? !isHighlightedEndpoint
          : impactActive
            ? !inImpactSet
            : cleanupActive
              ? !inCleanupSet && !isSelected
              : overviewHighlightPath
                ? !isOverviewRelated
                : focusedPath || selectedFolder
                  ? !isFocused
                  : false;
        const highlighted = Boolean(
          isSelected ||
          isHighlightedEndpoint ||
          (impactActive && inImpactSet) ||
          (cleanupActive && inCleanupSet) ||
          (overviewHighlightPath && isOverviewRelated),
        );

        let color = node.color;
        if (node.data.kind === 'file') {
          if (impactActive) {
            if (filePath === blastTargetPath) {
              color = mapPalette.selected;
            } else if (upstreamHop !== undefined) {
              color = upstreamHop === 1 ? '#f87171' : upstreamHop === 2 ? '#fb923c' : '#f59e0b';
            } else if (downstreamHop !== undefined) {
              color = downstreamHop === 1 ? '#38bdf8' : '#60a5fa';
            }
          } else if (cleanupActive) {
            if (isOrphanFile) {
              color = node.data.file.outDegree === 0 ? '#f87171' : '#f59e0b';
            } else if (hasUnusedExports) {
              color = '#fbbf24';
            }
          } else if (mapLens === 'hotspots') {
            color = hotspotColor(node.data.file.inDegree + node.data.file.outDegree, maxFileDegree);
          }
        }

        const nextData =
          node.data.kind === 'folder' && node.data.path === selectedFolder && folderGraph
            ? { ...node.data, fileCount: folderGraph.totalNodes }
            : node.data;
        return {
          ...node,
          color,
          data: nextData,
          selected: isSelected,
          dimmed,
          highlighted,
        };
      });
  }, [
    blastRadius,
    blastTargetPath,
    cleanupLookup,
    deadCodeReport,
    focusedFolders,
    focusedPath,
    focusedPaths,
    folderGraph,
    highlightedEdgeEndpoints,
    highlightedRelation,
    layoutResult,
    mapLens,
    maxFileDegree,
    overviewHighlightPath,
    selectedFolder,
    showFiles,
  ]);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const nodeLayoutKey = useMemo(() => nodes.map((node) => node.id).join('\0'), [nodes]);
  useEffect(() => {
    const canvas = canvasHandleRef.current;
    const currentNodes = nodesRef.current;
    if (!canvas || loading || currentNodes.length === 0) return;
    if (overviewHighlightPath && !focusedPath && !selectedFolder) return;
    const hasFocus = Boolean(focusedPath || selectedFolder);
    canvas.fitView({
      nodeIds: hasFocus ? currentNodes.map((node) => node.id) : undefined,
      padding: hasFocus ? 0.18 : 0.1,
      duration: 240,
      maxZoom: hasFocus ? 1.5 : 1.25,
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

  // When AI reads a file, open it as a tab in Code Inspector and highlight the scanned block
  // without altering the user's current constellation camera/focus.
  useEffect(() => {
    const readingPath = aiActivity.active ? aiActivity.readingFile : null;
    if (!readingPath) return;

    const knownFile = filesByPath.get(readingPath);
    const nextFile: AnalysisGraphNode = knownFile ?? {
      relativePath: readingPath,
      language: 'typescript',
      sizeBytes: 0,
      inDegree: 0,
      outDegree: 0,
    };
    setInspectorCollapsed(false);
    setSelected((current) => (current?.relativePath === readingPath ? current : nextFile));
    setOpenTabs((current) => {
      if (current.some((tab) => tab.relativePath === readingPath)) {
        return current;
      }
      const next = [...current, nextFile];
      return next.length > MAX_OPEN_TABS ? next.slice(next.length - MAX_OPEN_TABS) : next;
    });
  }, [aiActivity.active, aiActivity.readingFile, filesByPath]);
  const explorerGroups = useMemo(() => {
    const term = explorerFilter.trim().toLowerCase();
    return groupFiles(
      explorerFiles.filter(
        (file) =>
          languageFilter.has(file.language) &&
          (!term || file.relativePath.toLowerCase().includes(term)),
      ),
    );
  }, [explorerFiles, explorerFilter, languageFilter]);
  const languageCounts = useMemo(() => {
    const counts = new Map<LanguageFilter, number>();
    for (const node of graph?.nodes ?? []) {
      counts.set(node.language, (counts.get(node.language) ?? 0) + 1);
    }
    return counts;
  }, [graph]);
  const edgeCounts = useMemo(() => {
    let imports = 0;
    let reExports = 0;
    for (const edge of activeGraph?.edges ?? []) {
      if (edge.reExport) reExports += 1;
      else imports += 1;
    }
    return { imports, reExports };
  }, [activeGraph]);
  const hasCustomFilters =
    !showFiles ||
    !showFolders ||
    !showImports ||
    !showReExports ||
    !showContains ||
    minDegreeFilter !== 0 ||
    languageFilter.size !== ALL_LANGUAGES.length;
  const resetFilters = () => {
    setShowFiles(true);
    setShowFolders(true);
    setShowImports(true);
    setShowReExports(true);
    setShowContains(true);
    setMinDegreeFilter(0);
    setLanguageFilter(new Set(ALL_LANGUAGES));
    setMapLens('default');
  };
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
  const rankedImportEdges = useMemo(() => {
    if (!showImports && !showReExports) return [];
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
    const edgeLimit = focusedPath
      ? FOCUSED_EDGE_LIMIT
      : isSmallMap
        ? SMALL_OVERVIEW_EDGE_LIMIT
        : OVERVIEW_EDGE_LIMIT;
    return rankedRelations.slice(0, edgeLimit);
  }, [
    activeGraph,
    filesByPath,
    focusedPath,
    isSmallMap,
    overviewHighlightPath,
    showImports,
    showReExports,
    visiblePaths,
  ]);
  const edges = useMemo<MapEdge[]>(() => {
    const visibleContainmentEdges = highlightedRelation
      ? containmentEdges.map((edge) => ({
          ...edge,
          opacity: 0.04,
        }))
      : containmentEdges;
    if (rankedImportEdges.length === 0) return visibleContainmentEdges;
    const importEdges: MapEdge[] = rankedImportEdges.map((edge) => {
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
        kind: edge.reExport ? 'reexport' : 'import',
        color,
        width: isSelectedRelation ? 2.6 : isFocused ? 1.8 : 0.95,
        opacity: isSelectedRelation
          ? 0.98
          : isDimmed
            ? 0.04
            : overviewHighlightPath
              ? isConnectedToOverviewFocus
                ? 0.92
                : 0.045
              : isFocused
                ? 0.68
                : 0.22,
        directed: true,
        highlighted: isSelectedRelation || isConnectedToOverviewFocus,
      };
    });
    return [...visibleContainmentEdges, ...importEdges];
  }, [
    containmentEdges,
    focusedPath,
    highlightedRelation,
    overviewHighlightPath,
    rankedImportEdges,
    selectedFolder,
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

  const addOpenTab = (fileNode: AnalysisGraphNode) => {
    setOpenTabs((current) => {
      if (current.some((tab) => tab.relativePath === fileNode.relativePath)) {
        return current.map((tab) => (tab.relativePath === fileNode.relativePath ? fileNode : tab));
      }
      const next = [...current, fileNode];
      if (next.length > MAX_OPEN_TABS) {
        return next.slice(next.length - MAX_OPEN_TABS);
      }
      return next;
    });
  };

  const closeInspectorTab = (relativePath: string) => {
    const closingIndex = openTabs.findIndex((tab) => tab.relativePath === relativePath);
    if (closingIndex === -1) return;
    const remaining = openTabs.filter((tab) => tab.relativePath !== relativePath);
    setOpenTabs(remaining);
    if (selected?.relativePath === relativePath) {
      const replacement = remaining[closingIndex] ?? remaining[closingIndex - 1] ?? null;
      if (replacement) {
        chooseFile(replacement.relativePath, replacement.language);
      } else {
        showOverview();
      }
    }
  };

  const closeAllInspectorTabs = () => {
    setOpenTabs([]);
    if (selected) showOverview();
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
    const nextFile = knownFile ?? {
      relativePath: path,
      language: language ?? 'typescript',
      sizeBytes: 0,
      inDegree: 0,
      outDegree: 0,
    };
    setSelected(nextFile);
    addOpenTab(nextFile);

    // Keep the overview snapshot cached; focused depth only reloads a bounded neighborhood.
    loadFocusedGraph(path);
  };

  const appliedCitationIdRef = useRef<number | null>(null);
  const chooseFileRef = useRef(chooseFile);
  chooseFileRef.current = chooseFile;
  useEffect(() => {
    if (!initialCitation || loading || initialCitation.analysisId !== analysisId) return;
    if (appliedCitationIdRef.current === initialCitation.id) return;
    appliedCitationIdRef.current = initialCitation.id;
    chooseFileRef.current(initialCitation.path);
    setInspectorCollapsed(false);
    setCitationTarget({ path: initialCitation.path, line: initialCitation.line });
  }, [analysisId, initialCitation, loading]);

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
    addOpenTab(file);
    setOverviewHighlightPath(file.relativePath);
  };

  const highlightRelationship = (edge: AnalysisGraph['edges'][number]) => {
    const relationId = dependencyRelationId(edge);
    if (highlightedRelation === relationId) {
      clearHighlightedRelation();
      return;
    }
    const canvas = canvasHandleRef.current;
    if (!highlightedRelation) relationStartViewport.current = canvas?.getViewport() ?? null;
    setHighlightedRelation(relationId);
    if (edge.reExport) setShowReExports(true);
    else setShowImports(true);
    setWorkspacePane('map');
    canvas?.fitView({
      nodeIds: [fileNodeId(edge.fromPath), fileNodeId(edge.toPath)],
      padding: 0.32,
      duration: 240,
      maxZoom: 1.5,
    });
  };

  const clearHighlightedRelation = () => {
    setHighlightedRelation(null);
    const previousViewport = relationStartViewport.current;
    relationStartViewport.current = null;
    if (previousViewport) {
      canvasHandleRef.current?.setViewport(previousViewport, 220);
    }
  };

  const flyToFile = (file: AnalysisGraphNode) => {
    setQuickJumpOpen(false);
    setQuery('');
    setResults([]);
    setSearchPerformed(false);
    highlightOverviewFile(file);
    setWorkspacePane('map');
    window.requestAnimationFrame(() => {
      canvasHandleRef.current?.fitView({
        nodeIds: [fileNodeId(file.relativePath)],
        padding: 0.35,
        duration: 280,
        maxZoom: 1.5,
      });
    });
  };

  return (
    <section
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      aria-label="Dependency map workspace"
    >
      <MapSearchSlot
        target={headerSearchTarget}
        inputRef={searchInputRef}
        query={query}
        searching={searching}
        quickJumpOpen={quickJumpOpen}
        quickJumpMatches={quickJumpMatches}
        onQueryChange={(value) => {
          searchRequestId.current += 1;
          setQuery(value);
          setSearchPerformed(false);
          setResults([]);
          setSearching(false);
          setQuickJumpOpen(true);
        }}
        onQuickJumpOpenChange={setQuickJumpOpen}
        onSubmitSearch={(event) => {
          void runSearch(event);
        }}
        onSelectQuickJump={flyToFile}
      />
      <nav
        className="grid shrink-0 grid-cols-4 border-b border-border bg-card-subtle xl:hidden"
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
            className={`min-h-10 border-b-2 px-2 text-xs font-medium transition-colors ${workspacePane === pane ? 'border-accent text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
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
        <ExplorerSidebar
          visible={workspacePane === 'files'}
          collapsed={explorerCollapsed}
          explorerTab={explorerTab}
          onExplorerTabChange={setExplorerTab}
          onCollapse={() => {
            setExplorerCollapsed(true);
            setWorkspacePane('map');
          }}
          hasCustomFilters={hasCustomFilters}
          onResetFilters={resetFilters}
          minDegreeFilter={minDegreeFilter}
          onMinDegreeFilterChange={setMinDegreeFilter}
          showFiles={showFiles}
          onShowFilesChange={setShowFiles}
          filteredFilesCount={filteredFiles.length}
          showFolders={showFolders}
          onShowFoldersChange={setShowFolders}
          folderCount={folderCount}
          languageFilter={languageFilter}
          languageCounts={languageCounts}
          onToggleAllLanguages={() => {
            const next =
              languageFilter.size === ALL_LANGUAGES.length
                ? new Set<LanguageFilter>()
                : new Set<LanguageFilter>(ALL_LANGUAGES);
            setLanguageFilter(next);
            if (selected && !next.has(selected.language)) showOverview();
          }}
          onToggleLanguage={(language) => {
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
          showImports={showImports}
          onShowImportsChange={setShowImports}
          showReExports={showReExports}
          onShowReExportsChange={setShowReExports}
          showContains={showContains}
          onShowContainsChange={setShowContains}
          edgeCounts={edgeCounts}
          focusedPath={focusedPath}
          focusDepth={focusDepth}
          onFocusDepthChange={(depth) => {
            setFocusDepth(depth);
            if (focusedPath) loadFocusedGraph(focusedPath, depth);
          }}
          onShowOverview={showOverview}
          canFocusDirectLinks={Boolean(selected)}
          onFocusDirectLinks={() => {
            if (selected) chooseFile(selected.relativePath, selected.language);
          }}
          explorerFilter={explorerFilter}
          onExplorerFilterChange={setExplorerFilter}
          results={results}
          searching={searching}
          searchPerformed={searchPerformed}
          query={query}
          explorerGroups={explorerGroups}
          visibleExplorerFileCount={visibleExplorerFileCount}
          explorerAllOpen={explorerAllOpen}
          explorerTreeVersion={explorerTreeVersion}
          onToggleExpandAll={() => {
            setExplorerAllOpen((prev) => !prev);
            setExplorerTreeVersion((v) => v + 1);
          }}
          activeFilePath={selected?.relativePath ?? focusedPath}
          aiTargetSet={aiTargetSet}
          onSelectFile={(relativePath, language) => {
            chooseFile(relativePath, language);
            setWorkspacePane('details');
          }}
          resizeHandleProps={resizeSeparator('explorer', 1)}
        />

        <div
          className={`relative hidden h-full min-h-0 min-w-0 overflow-hidden border-r border-border bg-card xl:block ${inspectorCollapsed ? 'invisible' : ''}`}
        >
          {!inspectorCollapsed && (
            <CodeInspector
              selected={selected}
              openTabs={openTabs}
              citationLine={
                citationTarget && citationTarget.path === selected?.relativePath
                  ? citationTarget.line
                  : null
              }
              source={source}
              sourceLoading={sourceLoading}
              sourceLoadingMore={sourceLoadingMore}
              sourceError={sourceError}
              outgoingEdges={outgoingEdges}
              aiReadingPaths={aiTargetSet}
              aiScanRange={aiActiveScanRange}
              onSelectTab={(tab) => {
                chooseFile(tab.relativePath, tab.language);
              }}
              onCloseTab={closeInspectorTab}
              onCloseAllTabs={closeAllInspectorTabs}
              onShowMore={loadMoreSourceLines}
              onCollapse={() => setInspectorCollapsed(true)}
            />
          )}
          {!inspectorCollapsed && <div {...resizeSeparator('inspector', 1)} />}
        </div>

        <div
          className={`${workspacePane === 'map' ? 'flex' : 'hidden xl:flex'} h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background`}
        >
          <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card-subtle px-3 py-1.5 sm:h-9 sm:flex-nowrap sm:py-0">
            <div className="flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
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
                files
              </span>
              {!overviewHighlightPath && <span>{folderCount.toLocaleString()} folders</span>}
              <span>{edges.length.toLocaleString()} links</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div
                className="inline-flex items-center rounded border border-border bg-background p-0.5"
                role="group"
                aria-label="Map lens"
              >
                {(
                  [
                    ['default', 'Default'],
                    ['hotspots', 'Hotspots'],
                    ['impact', 'Impact'],
                    ['cleanup', 'Cleanup'],
                  ] as const
                ).map(([lensId, lensLabel]) => {
                  const disabled = lensId === 'impact' && !blastTargetPath;
                  const active = mapLens === lensId;
                  return (
                    <button
                      key={lensId}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => setMapLens(lensId)}
                      title={
                        lensId === 'impact' && !blastTargetPath
                          ? 'Select a file to inspect its blast radius'
                          : lensLabel
                      }
                      className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-card text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      } disabled:opacity-35`}
                    >
                      {lensLabel}
                    </button>
                  );
                })}
              </div>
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
                  Inspector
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
            className={`code-graph-canvas relative min-h-0 flex-1 ${focusedPath || selectedFolder ? 'has-file-focus' : ''} ${!focusedPath && !selectedFolder ? 'is-overview-map' : ''}`}
            ref={graphCanvasRef}
            aria-label="Interactive file dependency graph"
          >
            {(focusedPath || selectedFolder || overviewHighlightPath) && (
              <div
                className="absolute left-3 top-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-md border border-border-strong bg-card/95 px-2.5 py-1.5 text-xs shadow-md"
                role="status"
                aria-live="polite"
              >
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span className="min-w-0 truncate font-medium text-foreground">
                  {selectedFolder
                    ? `${selectedFolder.split('/').at(-1)}/`
                    : (focusedPath ?? overviewHighlightPath)?.split('/').at(-1)}
                </span>
                <button
                  className="ml-1 shrink-0 border-l border-border pl-2 text-[11px] text-muted-foreground hover:text-foreground"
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
              <GraphCanvas
                ref={canvasHandleRef}
                nodes={nodes}
                edges={edges}
                halos={halos}
                aiFocusNodeIds={aiFocusNodeIds}
                onNodeClick={(node) => {
                  if (node.data.kind === 'file') {
                    const clickedPath = node.data.file.relativePath;
                    if (focusedPath) {
                      if (clickedPath === focusedPath) {
                        clearHighlightedRelation();
                        return;
                      }
                      const focusedEdges = graphEdgesByPath.get(focusedPath);
                      const connectingEdge =
                        focusedEdges?.outgoing.find((edge) => edge.toPath === clickedPath) ??
                        focusedEdges?.incoming.find((edge) => edge.fromPath === clickedPath);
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
                onNodeDoubleClick={(node) => {
                  if (focusedPath) return;
                  if (node.data.kind === 'file') {
                    chooseFile(node.data.file.relativePath, node.data.file.language);
                  } else {
                    chooseFolder(node.data.path);
                  }
                }}
                onPaneClick={clearHighlightedRelation}
              />
            )}
          </div>
        </div>

        <DetailsSidePanel
          projectId={projectId}
          analysisId={analysisId}
          visible={workspacePane === 'details' || workspacePane === 'ai'}
          collapsed={detailsCollapsed}
          workspacePane={workspacePane}
          onSelectTab={setWorkspacePane}
          onCollapse={() => {
            setDetailsCollapsed(true);
            setWorkspacePane('map');
          }}
          onExpandAI={onExpandAI}
          aiActivityActive={aiActivity.active}
          mapFocusContext={mapFocusContext}
          aiDraft={aiDraft}
          selectedFolder={selectedFolder}
          folderGraph={folderGraph}
          selectedFolderFiles={selectedFolderFiles}
          selected={selected}
          openTabs={openTabs}
          citationTarget={citationTarget}
          source={source}
          sourceLoading={sourceLoading}
          sourceLoadingMore={sourceLoadingMore}
          sourceError={sourceError}
          outgoingEdges={outgoingEdges}
          incomingEdges={incomingEdges}
          highlightedRelation={highlightedRelation}
          aiTargetSet={aiTargetSet}
          aiActiveScanRange={aiActiveScanRange}
          refactorImpact={refactorImpact}
          deadCodeReport={deadCodeReport}
          deadCodeLoading={deadCodeLoading}
          mapLens={mapLens}
          onToggleImpactLens={() =>
            setMapLens((current) => (current === 'impact' ? 'default' : 'impact'))
          }
          onToggleCleanupLens={() =>
            setMapLens((current) => (current === 'cleanup' ? 'default' : 'cleanup'))
          }
          onChooseFile={chooseFile}
          onHighlightRelationship={highlightRelationship}
          onCloseInspectorTab={closeInspectorTab}
          onCloseAllInspectorTabs={closeAllInspectorTabs}
          onShowMoreSourceLines={loadMoreSourceLines}
          onSelectCitation={(path, line) => {
            setInspectorCollapsed(false);
            if (selected?.relativePath !== path) {
              chooseFile(path);
            }
            setCitationTarget({ path, line });
          }}
          onSelectImpactFile={(path) => {
            chooseFile(path);
            setInspectorCollapsed(false);
          }}
          onSelectDeadCodeLocation={(path, line) => {
            if (selected?.relativePath !== path) {
              chooseFile(path);
            }
            setInspectorCollapsed(false);
            if (line) {
              setCitationTarget({ path, line });
            }
          }}
          onAskAIWithPrompt={(prompt) => {
            setAiDraft({ id: Date.now(), text: prompt, mode: 'suggestions' });
            setWorkspacePane('ai');
          }}
          resizeHandleProps={resizeSeparator('details', -1)}
        />
      </div>
    </section>
  );
}
