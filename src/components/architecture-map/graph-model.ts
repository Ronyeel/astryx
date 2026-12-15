/**
 * Deterministic graph layout and containment edge builders for the architecture map.
 *
 * Groups source files into non-overlapping module clusters sized by connectivity
 * in overview mode, and switches to radial focus orbits for single-file or
 * single-folder inspection.
 */
import type {
  AnalysisGraphEdge,
  AnalysisGraphNode,
  ScannedFile,
  SourceLanguage,
} from '@/lib/analysis';
import type { ClusterHalo, ExplorerGroup, MapEdge, MapNode } from './types';
import { languageColor, mapPalette } from './palette';

const FOLDER_TREE_EDGE_LIMIT = 450;
const FILE_CONTAINMENT_EDGE_LIMIT = 900;
const FOLDER_NODE_LIMIT = 300;

// Muted, distinct cluster halo hues inspired by GitNexus module communities.
const CLUSTER_HUES = [
  '#38bdf8',
  '#818cf8',
  '#34d399',
  '#f59e0b',
  '#f472b6',
  '#2dd4bf',
  '#a78bfa',
  '#fb923c',
] as const;

export function fileNodeId(path: string) {
  return `file:${path}`;
}

export function folderNodeId(path: string) {
  return `folder:${path}`;
}

export function dependencyRelationId(edge: AnalysisGraphEdge): string {
  return `${edge.fromPath}\0${edge.toPath}\0${edge.reExport ? 1 : 0}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function pathDepth(path: string): number {
  let depth = 1;
  for (let i = 0; i < path.length; i += 1) {
    if (path.charCodeAt(i) === 47) depth += 1;
  }
  return depth;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededUnit(value: string, salt = 0): number {
  return (hashString(`${value}:${salt}`) % 10000) / 10000;
}

function clusterColorFor(clusterId: string): string {
  return CLUSTER_HUES[hashString(clusterId) % CLUSTER_HUES.length];
}

function fileColor(file: AnalysisGraphNode): string {
  return languageColor(file.language);
}

function fileRadius(file: AnalysisGraphNode): number {
  const degree = file.inDegree + file.outDegree;
  return 3.2 + Math.min(7.8, Math.sqrt(degree) * 1.65);
}

function folderRadius(fileCount: number): number {
  return 5.5 + Math.min(6.5, Math.sqrt(Math.max(1, fileCount)) * 1.15);
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function parentFolder(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash) : '(root)';
}

function clusterKey(path: string): string {
  const parts = path.split('/');
  if (parts.length <= 1) return '(root)';
  return parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0];
}

export function layoutNodes(
  files: AnalysisGraphNode[],
  showFolders = true,
  focusPath: string | null = null,
  focusFolderPath: string | null = null,
): { nodes: MapNode[]; halos: ClusterHalo[] } {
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

  const sortedFolderPaths = showFolders
    ? [...folderPaths].sort(compareStrings).slice(0, FOLDER_NODE_LIMIT)
    : [];

  // 1. Focused file radial layout: selected node at origin, neighbors orbiting smoothly.
  if (focusPath && files.some((file) => file.relativePath === focusPath)) {
    const selectedFile = files.find((file) => file.relativePath === focusPath)!;
    const neighbors = files
      .filter((file) => file.relativePath !== focusPath)
      .sort(
        (a, b) =>
          b.inDegree + b.outDegree - (a.inDegree + a.outDegree) ||
          compareStrings(a.relativePath, b.relativePath),
      );

    const nodes: MapNode[] = [
      {
        id: fileNodeId(selectedFile.relativePath),
        x: 0,
        y: 0,
        radius: Math.max(11, fileRadius(selectedFile) + 2),
        label: baseName(selectedFile.relativePath),
        sublabel: parentFolder(selectedFile.relativePath),
        color: fileColor(selectedFile),
        clusterId: clusterKey(selectedFile.relativePath),
        data: { kind: 'file', file: selectedFile },
        priority: 1000,
      },
    ];

    const perRing = 14;
    neighbors.forEach((file, index) => {
      const ring = Math.floor(index / perRing);
      const ringStart = ring * perRing;
      const ringCount = Math.min(perRing, neighbors.length - ringStart);
      const angle = ((index - ringStart) / ringCount) * Math.PI * 2 - Math.PI / 2 + ring * 0.22;
      const dist = 190 + ring * 135;
      nodes.push({
        id: fileNodeId(file.relativePath),
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        radius: fileRadius(file),
        label: baseName(file.relativePath),
        sublabel: parentFolder(file.relativePath),
        color: fileColor(file),
        clusterId: clusterKey(file.relativePath),
        data: { kind: 'file', file },
        priority: 100 + file.inDegree + file.outDegree,
      });
    });

    const outerRing = Math.max(0, Math.ceil(neighbors.length / perRing) - 1);
    const folderRadiusDist = 190 + (outerRing + 1) * 135;
    sortedFolderPaths.forEach((path, index) => {
      const angle = (index / Math.max(1, sortedFolderPaths.length)) * Math.PI * 2 - Math.PI / 2;
      const count = folderCounts.get(path) ?? 0;
      nodes.push({
        id: folderNodeId(path),
        x: Math.cos(angle) * folderRadiusDist,
        y: Math.sin(angle) * folderRadiusDist,
        radius: folderRadius(count),
        label: `${baseName(path)}/`,
        sublabel: path,
        color: mapPalette.folder,
        clusterId: clusterKey(path),
        data: { kind: 'folder', path, fileCount: count },
        priority: 50 + count,
      });
    });

    return { nodes, halos: [] };
  }

  // 2. Focused folder radial layout.
  if (focusFolderPath) {
    const nodes: MapNode[] = [];
    const selectedCount = folderCounts.get(focusFolderPath) ?? files.length;
    if (showFolders) {
      nodes.push({
        id: folderNodeId(focusFolderPath),
        x: 0,
        y: 0,
        radius: Math.max(12, folderRadius(selectedCount)),
        label: `${baseName(focusFolderPath)}/`,
        sublabel: focusFolderPath,
        color: mapPalette.folder,
        clusterId: focusFolderPath,
        data: { kind: 'folder', path: focusFolderPath, fileCount: selectedCount },
        priority: 1000,
      });
    }

    const sortedFiles = [...files].sort(
      (a, b) =>
        b.inDegree + b.outDegree - (a.inDegree + a.outDegree) ||
        compareStrings(a.relativePath, b.relativePath),
    );
    const perRing = 16;
    sortedFiles.forEach((file, index) => {
      const ring = Math.floor(index / perRing);
      const ringStart = ring * perRing;
      const ringCount = Math.min(perRing, sortedFiles.length - ringStart);
      const angle = ((index - ringStart) / ringCount) * Math.PI * 2 - Math.PI / 2 + ring * 0.2;
      const dist = 160 + ring * 115;
      nodes.push({
        id: fileNodeId(file.relativePath),
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        radius: fileRadius(file),
        label: baseName(file.relativePath),
        sublabel: parentFolder(file.relativePath),
        color: fileColor(file),
        clusterId: clusterKey(file.relativePath),
        data: { kind: 'file', file },
        priority: 100 + file.inDegree + file.outDegree,
      });
    });

    const childFolders = sortedFolderPaths.filter((p) => p.startsWith(`${focusFolderPath}/`));
    const outerRing = Math.max(0, Math.ceil(sortedFiles.length / perRing) - 1);
    const childDist = 160 + (outerRing + 1) * 115;
    childFolders.forEach((path, index) => {
      const angle = (index / Math.max(1, childFolders.length)) * Math.PI * 2 - Math.PI / 2;
      const count = folderCounts.get(path) ?? 0;
      nodes.push({
        id: folderNodeId(path),
        x: Math.cos(angle) * childDist,
        y: Math.sin(angle) * childDist,
        radius: folderRadius(count),
        label: `${baseName(path)}/`,
        sublabel: path,
        color: mapPalette.folder,
        clusterId: clusterKey(path),
        data: { kind: 'folder', path, fileCount: count },
        priority: 60 + count,
      });
    });

    return { nodes, halos: [] };
  }

  // 3. GitNexus-style clustered community constellation:
  // Group files by module/directory cluster, pack clusters cleanly in a spiral
  // weighted by cluster radius so clusters never overlap, and orbit files around their hub.
  const clusters = new Map<string, AnalysisGraphNode[]>();
  for (const file of files) {
    const key = clusterKey(file.relativePath);
    const list = clusters.get(key) ?? [];
    list.push(file);
    clusters.set(key, list);
  }

  const sortedClusters = [...clusters.entries()].sort(
    (a, b) => b[1].length - a[1].length || compareStrings(a[0], b[0]),
  );

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const placedClusters: Array<{
    key: string;
    x: number;
    y: number;
    radius: number;
    files: AnalysisGraphNode[];
    color: string;
  }> = [];

  for (let i = 0; i < sortedClusters.length; i += 1) {
    const [key, clusterFiles] = sortedClusters[i];
    const clusterRad = Math.max(64, 34 + Math.sqrt(clusterFiles.length) * 30);
    const color = clusterColorFor(key);

    if (i === 0) {
      placedClusters.push({ key, x: 0, y: 0, radius: clusterRad, files: clusterFiles, color });
      continue;
    }

    // Deterministic spiral search for first non-overlapping position (fast: O(clusters^2), usually < 60 clusters).
    let cx = 0;
    let cy = 0;
    let step = 1;
    const padding = 52;
    while (step < 800) {
      const dist = 55 * Math.sqrt(step);
      const angle = step * goldenAngle;
      cx = Math.cos(angle) * dist;
      cy = Math.sin(angle) * dist;
      let overlaps = false;
      for (let j = 0; j < placedClusters.length; j += 1) {
        const other = placedClusters[j];
        const minDist = clusterRad + other.radius + padding;
        const dx = cx - other.x;
        const dy = cy - other.y;
        if (dx * dx + dy * dy < minDist * minDist) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) break;
      step += 1;
    }

    placedClusters.push({ key, x: cx, y: cy, radius: clusterRad, files: clusterFiles, color });
  }

  const nodes: MapNode[] = [];
  const halos: ClusterHalo[] = [];
  const clusterCentroids = new Map<string, { x: number; y: number; radius: number }>();

  for (const cluster of placedClusters) {
    clusterCentroids.set(cluster.key, { x: cluster.x, y: cluster.y, radius: cluster.radius });

    if (cluster.files.length >= 2) {
      halos.push({
        id: cluster.key,
        label: cluster.key === '(root)' ? 'root' : `${cluster.key}/`,
        x: cluster.x,
        y: cluster.y,
        radius: cluster.radius,
        color: cluster.color,
        fileCount: cluster.files.length,
      });
    }

    // Sort files by degree descending so the brightest hub stars anchor each constellation,
    // with subtle deterministic jitter so stars form organic constellations instead of stiff rings.
    const rankedFiles = [...cluster.files].sort(
      (a, b) =>
        b.inDegree + b.outDegree - (a.inDegree + a.outDegree) ||
        compareStrings(a.relativePath, b.relativePath),
    );

    rankedFiles.forEach((file, index) => {
      const jitterAngle = (seededUnit(file.relativePath, 1) - 0.5) * 0.55;
      const jitterRadial = 0.84 + seededUnit(file.relativePath, 2) * 0.34;
      const baseDist = index === 0 && rankedFiles.length === 1 ? 0 : 18 + Math.sqrt(index + 1) * 24;
      const dist = baseDist * jitterRadial;
      const angle = index * goldenAngle + jitterAngle;
      nodes.push({
        id: fileNodeId(file.relativePath),
        x: cluster.x + Math.cos(angle) * dist,
        y: cluster.y + Math.sin(angle) * dist,
        radius: fileRadius(file),
        label: baseName(file.relativePath),
        sublabel: parentFolder(file.relativePath),
        color: fileColor(file),
        clusterId: cluster.key,
        data: { kind: 'file', file },
        priority: 20 + file.inDegree + file.outDegree,
      });
    });
  }

  // Place folder nodes neatly at the top-edge or center of their owning cluster.
  const folderOffsetByCluster = new Map<string, number>();
  for (const path of sortedFolderPaths) {
    const key = clusterKey(path);
    const centroid = clusterCentroids.get(key) ?? { x: 0, y: 0, radius: 60 };
    const localIndex = folderOffsetByCluster.get(key) ?? 0;
    folderOffsetByCluster.set(key, localIndex + 1);
    const count = folderCounts.get(path) ?? 0;
    const angle = localIndex * goldenAngle - Math.PI / 2;
    const dist = localIndex === 0 ? 0 : Math.min(centroid.radius * 0.65, 22 + localIndex * 14);
    nodes.push({
      id: folderNodeId(path),
      x: centroid.x + Math.cos(angle) * dist,
      y: centroid.y + Math.sin(angle) * dist,
      radius: folderRadius(count),
      label: `${baseName(path)}/`,
      sublabel: path,
      color: mapPalette.folder,
      clusterId: key,
      data: { kind: 'folder', path, fileCount: count },
      priority: 40 + count,
    });
  }

  return { nodes, halos };
}

export function buildContainmentEdges(
  nodes: MapNode[],
  showContains: boolean,
  focusedFolders: Set<string> | null,
  focusedPaths: Set<string> | null,
): MapEdge[] {
  if (!showContains) return [];
  const folders = new Set<string>();
  for (const node of nodes) {
    if (node.data.kind === 'folder') folders.add(node.data.path);
  }

  const folderEdges: MapEdge[] = [];
  const fileEdges: MapEdge[] = [];

  for (const node of nodes) {
    if (node.data.kind === 'folder') {
      const parentPath = node.data.path.includes('/')
        ? node.data.path.slice(0, node.data.path.lastIndexOf('/'))
        : null;
      if (parentPath && folders.has(parentPath)) {
        const isFocused = Boolean(
          focusedFolders?.has(parentPath) && focusedFolders.has(node.data.path),
        );
        folderEdges.push({
          id: `contains:${parentPath}->${node.data.path}`,
          source: folderNodeId(parentPath),
          target: node.id,
          kind: 'contains',
          color: mapPalette.folderEdge,
          width: focusedFolders ? (isFocused ? 1.1 : 0.6) : 0.9,
          opacity: focusedFolders ? (isFocused ? 0.35 : 0.06) : 0.16,
          directed: false,
        });
      }
      continue;
    }

    const slashIndex = node.data.file.relativePath.lastIndexOf('/');
    if (slashIndex < 0) continue;
    const parentPath = node.data.file.relativePath.slice(0, slashIndex);
    if (folders.has(parentPath)) {
      const isFocused = focusedPaths?.has(node.data.file.relativePath) ?? false;
      fileEdges.push({
        id: `contains:${parentPath}->${node.data.file.relativePath}`,
        source: folderNodeId(parentPath),
        target: node.id,
        kind: 'contains',
        color: mapPalette.folderEdge,
        width: focusedFolders ? (isFocused ? 0.9 : 0.5) : 0.75,
        opacity: focusedFolders ? (isFocused ? 0.25 : 0.05) : 0.12,
        directed: false,
      });
    }
  }

  folderEdges.sort((left, right) => pathDepth(left.target) - pathDepth(right.target));
  return [
    ...folderEdges.slice(0, FOLDER_TREE_EDGE_LIMIT),
    ...fileEdges.slice(0, FILE_CONTAINMENT_EDGE_LIMIT),
  ];
}

export type BlastRadius = {
  upstream: Map<string, number>;
  downstream: Map<string, number>;
  directUpstreamCount: number;
  transitiveUpstreamCount: number;
  directDownstreamCount: number;
  transitiveDownstreamCount: number;
};

/**
 * Computes multi-hop upstream (callers/importers) and downstream (dependencies)
 * impact sets for a target file using bounded BFS.
 */
export function computeBlastRadius(
  targetPath: string,
  edges: AnalysisGraphEdge[],
  maxDepth = 4,
): BlastRadius {
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();

  for (const edge of edges) {
    let inc = incoming.get(edge.toPath);
    if (!inc) {
      inc = [];
      incoming.set(edge.toPath, inc);
    }
    inc.push(edge.fromPath);

    let out = outgoing.get(edge.fromPath);
    if (!out) {
      out = [];
      outgoing.set(edge.fromPath, out);
    }
    out.push(edge.toPath);
  }

  const bfs = (adj: Map<string, string[]>) => {
    const visited = new Map<string, number>();
    const queue: Array<[string, number]> = [[targetPath, 0]];
    let head = 0;
    while (head < queue.length) {
      const [current, depth] = queue[head++];
      if (depth >= maxDepth) continue;
      const neighbors = adj.get(current);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetPath || visited.has(next)) continue;
        visited.set(next, depth + 1);
        queue.push([next, depth + 1]);
      }
    }
    return visited;
  };

  const upstream = bfs(incoming);
  const downstream = bfs(outgoing);
  let directUpstreamCount = 0;
  for (const depth of upstream.values()) {
    if (depth === 1) directUpstreamCount += 1;
  }
  let directDownstreamCount = 0;
  for (const depth of downstream.values()) {
    if (depth === 1) directDownstreamCount += 1;
  }

  return {
    upstream,
    downstream,
    directUpstreamCount,
    transitiveUpstreamCount: upstream.size - directUpstreamCount,
    directDownstreamCount,
    transitiveDownstreamCount: downstream.size - directDownstreamCount,
  };
}

/**
 * Maps a file's total coupling degree into a restrained architectural heat color.
 */
export function hotspotColor(degree: number, maxDegree: number): string {
  if (degree <= 0 || maxDegree <= 0) return '#475569';
  const ratio = Math.min(1, degree / Math.max(maxDegree, 4));
  if (ratio >= 0.72) return '#f87171';
  if (ratio >= 0.42) return '#f59e0b';
  if (ratio >= 0.18) return '#60a5fa';
  return '#64748b';
}

export type ImpactRiskLevel = 'low' | 'moderate' | 'high' | 'critical';

export type AffectedFileImpact = {
  relativePath: string;
  language: SourceLanguage;
  depth: number;
  viaPath: string | null;
  reExport: boolean;
  inCycle: boolean;
  isEntryPoint: boolean;
  inDegree: number;
};

export type AffectedModuleImpact = {
  folder: string;
  directCount: number;
  transitiveCount: number;
  totalCount: number;
};

export type RefactorImpactReport = {
  targetPath: string;
  riskLevel: ImpactRiskLevel;
  riskScore: number;
  totalAffected: number;
  directCount: number;
  transitiveCount: number;
  blastPercentage: number;
  affectedFiles: AffectedFileImpact[];
  affectedModules: AffectedModuleImpact[];
  cyclePeers: string[];
  entryPoints: string[];
  reExportCount: number;
  checklist: string[];
};

function moduleFolderOf(path: string): string {
  const parts = path.split('/');
  if (parts.length <= 1) return '(root)';
  return parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Computes a complete refactor impact report for a target file:
 * - Multi-hop upstream blast radius with shortest propagation parent (`viaPath`)
 * - Cycle entanglement (files mutually reachable with the target)
 * - Affected module/folder spread and impacted top-level entry points
 * - Deterministic risk score (0-100), risk tier, and actionable safety checklist
 */
export function computeRefactorImpact(
  targetPath: string,
  nodes: AnalysisGraphNode[],
  edges: AnalysisGraphEdge[],
  totalGraphNodes: number,
  maxDepth = 4,
): RefactorImpactReport {
  const nodeByPath = new Map<string, AnalysisGraphNode>();
  for (const node of nodes) {
    nodeByPath.set(node.relativePath, node);
  }

  const incoming = new Map<string, Array<{ from: string; reExport: boolean }>>();
  const outgoing = new Map<string, string[]>();

  for (const edge of edges) {
    let inc = incoming.get(edge.toPath);
    if (!inc) {
      inc = [];
      incoming.set(edge.toPath, inc);
    }
    inc.push({ from: edge.fromPath, reExport: edge.reExport });

    let out = outgoing.get(edge.fromPath);
    if (!out) {
      out = [];
      outgoing.set(edge.fromPath, out);
    }
    out.push(edge.toPath);
  }

  // BFS downstream to identify files reachable FROM targetPath (for cycle detection).
  const downstreamReachable = new Set<string>();
  {
    const queue: Array<[string, number]> = [[targetPath, 0]];
    let head = 0;
    while (head < queue.length) {
      const [current, depth] = queue[head++];
      if (depth >= maxDepth) continue;
      const neighbors = outgoing.get(current);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetPath || downstreamReachable.has(next)) continue;
        downstreamReachable.add(next);
        queue.push([next, depth + 1]);
      }
    }
  }

  // BFS upstream (dependents that break if targetPath's contract changes),
  // recording shortest depth, propagation parent, and whether via a re-export.
  const visited = new Map<string, { depth: number; viaPath: string | null; reExport: boolean }>();
  {
    const queue: Array<[string, number]> = [[targetPath, 0]];
    let head = 0;
    while (head < queue.length) {
      const [current, depth] = queue[head++];
      if (depth >= maxDepth) continue;
      const importers = incoming.get(current);
      if (!importers) continue;
      for (const { from, reExport } of importers) {
        if (from === targetPath) continue;
        const existing = visited.get(from);
        if (existing) {
          if (reExport && existing.depth === depth + 1) {
            existing.reExport = true;
          }
          continue;
        }
        visited.set(from, {
          depth: depth + 1,
          viaPath: depth === 0 ? null : current,
          reExport,
        });
        queue.push([from, depth + 1]);
      }
    }
  }

  const affectedFiles: AffectedFileImpact[] = [];
  const moduleMap = new Map<string, { direct: number; transitive: number }>();
  const cyclePeers: string[] = [];
  const entryPoints: string[] = [];
  let directCount = 0;
  let reExportCount = 0;

  for (const [relativePath, info] of visited.entries()) {
    const node = nodeByPath.get(relativePath);
    const inDegree = node?.inDegree ?? 0;
    const inCycle = downstreamReachable.has(relativePath);
    const isEntryPoint = inDegree === 0;

    if (info.depth === 1) directCount += 1;
    if (info.reExport) reExportCount += 1;
    if (inCycle) cyclePeers.push(relativePath);
    if (isEntryPoint) entryPoints.push(relativePath);

    const folder = moduleFolderOf(relativePath);
    const mod = moduleMap.get(folder) ?? { direct: 0, transitive: 0 };
    if (info.depth === 1) mod.direct += 1;
    else mod.transitive += 1;
    moduleMap.set(folder, mod);

    affectedFiles.push({
      relativePath,
      language: node?.language ?? 'typescript',
      depth: info.depth,
      viaPath: info.viaPath,
      reExport: info.reExport,
      inCycle,
      isEntryPoint,
      inDegree,
    });
  }

  affectedFiles.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.inCycle !== b.inCycle) return a.inCycle ? -1 : 1;
    if (a.inDegree !== b.inDegree) return b.inDegree - a.inDegree;
    return compareStrings(a.relativePath, b.relativePath);
  });

  cyclePeers.sort(compareStrings);
  entryPoints.sort(compareStrings);

  const affectedModules: AffectedModuleImpact[] = [...moduleMap.entries()]
    .map(([folder, counts]) => ({
      folder,
      directCount: counts.direct,
      transitiveCount: counts.transitive,
      totalCount: counts.direct + counts.transitive,
    }))
    .sort((a, b) => b.totalCount - a.totalCount || compareStrings(a.folder, b.folder));

  const totalAffected = affectedFiles.length;
  const transitiveCount = totalAffected - directCount;
  const denominator = Math.max(totalGraphNodes - 1, 1);
  const blastPercentage = Math.min(100, Math.round((totalAffected / denominator) * 100));

  // Weighted risk score (0-100) combining direct coupling, ripple spread,
  // cross-module footprint, cycle entanglement, and entry-point reach.
  const rawScore =
    Math.min(35, directCount * 5) +
    Math.min(25, transitiveCount * 2) +
    Math.min(15, affectedModules.length * 4) +
    (cyclePeers.length > 0 ? 15 : 0) +
    Math.min(10, entryPoints.length * 3);
  const riskScore = totalAffected === 0 ? 0 : Math.min(100, Math.max(8, rawScore));

  const riskLevel: ImpactRiskLevel =
    riskScore >= 72 ? 'critical' : riskScore >= 46 ? 'high' : riskScore >= 20 ? 'moderate' : 'low';

  const checklist: string[] = [];
  if (totalAffected === 0) {
    checklist.push('Isolated leaf file: safe to refactor or rename with no local dependents.');
  } else {
    if (cyclePeers.length > 0) {
      const sample = cyclePeers
        .slice(0, 2)
        .map((p) => p.split('/').at(-1))
        .join(', ');
      checklist.push(
        `Untangle circular dependency with ${sample}${cyclePeers.length > 2 ? ` (+${cyclePeers.length - 2} more)` : ''} before changing exports.`,
      );
    }
    checklist.push(
      `Update ${directCount} direct importer${directCount === 1 ? '' : 's'} (d=1) if exported signatures change.`,
    );
    if (reExportCount > 0) {
      checklist.push(
        `Verify ${reExportCount} barrel re-export${reExportCount === 1 ? '' : 's'} so downstream consumers keep resolving cleanly.`,
      );
    }
    if (affectedModules.length > 1) {
      checklist.push(
        `Changes cross ${affectedModules.length} modules (${affectedModules
          .slice(0, 3)
          .map((m) => m.folder)
          .join(', ')}); keep backwards-compatible types during migration.`,
      );
    }
    if (entryPoints.length > 0) {
      const sampleEntries = entryPoints
        .slice(0, 2)
        .map((p) => p.split('/').at(-1))
        .join(', ');
      checklist.push(
        `Smoke-test ${entryPoints.length} entry point${entryPoints.length === 1 ? '' : 's'} (${sampleEntries}${entryPoints.length > 2 ? ', ...' : ''}).`,
      );
    }
  }

  return {
    targetPath,
    riskLevel,
    riskScore,
    totalAffected,
    directCount,
    transitiveCount,
    blastPercentage,
    affectedFiles,
    affectedModules,
    cyclePeers,
    entryPoints,
    reExportCount,
    checklist,
  };
}

export function formatRefactorImpactMarkdown(report: RefactorImpactReport): string {
  const lines: string[] = [
    `## Refactor Impact: \`${report.targetPath}\``,
    '',
    `- **Risk:** ${report.riskLevel.toUpperCase()} (${report.riskScore}/100)`,
    `- **Blast radius:** ${report.totalAffected} affected file${report.totalAffected === 1 ? '' : 's'} (${report.blastPercentage}% of indexed files)`,
    `- **Direct callers (d=1):** ${report.directCount}`,
    `- **Transitive ripple (d=2+):** ${report.transitiveCount}`,
    `- **Modules touched:** ${report.affectedModules.length}`,
  ];

  if (report.cyclePeers.length > 0) {
    lines.push(
      `- **Circular dependency peers:** ${report.cyclePeers.map((p) => `\`${p}\``).join(', ')}`,
    );
  }

  if (report.checklist.length > 0) {
    lines.push('', '### Safety Checklist');
    for (const item of report.checklist) {
      lines.push(`- [ ] ${item}`);
    }
  }

  if (report.affectedFiles.length > 0) {
    lines.push('', '### Affected Files');
    for (const file of report.affectedFiles.slice(0, 40)) {
      const via = file.viaPath ? ` (via \`${file.viaPath}\`)` : '';
      const flags = [
        file.inCycle ? 'cycle' : '',
        file.reExport ? 're-export' : '',
        file.isEntryPoint ? 'entry' : '',
      ]
        .filter(Boolean)
        .join(', ');
      lines.push(
        `- \`d=${file.depth}\` \`${file.relativePath}\`${via}${flags ? ` [${flags}]` : ''}`,
      );
    }
    if (report.affectedFiles.length > 40) {
      lines.push(`- _...and ${report.affectedFiles.length - 40} more files_`);
    }
  }

  return lines.join('\n');
}

export function groupFiles(files: ScannedFile[]): ExplorerGroup[] {
  const groups = new Map<string, ScannedFile[]>();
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
        compareStrings(left.relativePath, right.relativePath),
      ),
    }))
    .sort((left, right) => compareStrings(left.name, right.name));
}
