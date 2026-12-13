import type { Edge, Node } from '@xyflow/react';
import type { AnalysisGraphNode } from '@/lib/analysis';
import type { ExplorerGroup, FolderNodeData, MapNode } from './types';

const FOLDER_TREE_EDGE_LIMIT = 1_500;
const FILE_CONTAINMENT_EDGE_LIMIT = 3_000;
const FOLDER_NODE_LIMIT = 1_000;

export function fileNodeId(path: string) {
  return `file:${path}`;
}

export function folderNodeId(path: string) {
  return `folder:${path}`;
}

export function layoutNodes(
  files: AnalysisGraphNode[],
  showFolders = true,
  focusPath: string | null = null,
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

  const folders: MapNode[] = showFolders
    ? [...folderPaths]
        .sort((left, right) => left.localeCompare(right))
        .slice(0, FOLDER_NODE_LIMIT)
        .map((path) => ({
          id: folderNodeId(path),
          type: 'folder',
          position: { x: 0, y: 0 },
          data: { kind: 'folder', path, fileCount: folderCounts.get(path) ?? 0 },
        }))
    : [];
  const fileNodes: MapNode[] = files.map((file) => ({
    id: fileNodeId(file.relativePath),
    type: 'file',
    position: { x: 0, y: 0 },
    data: { kind: 'file', file },
  }));

  if (focusPath && fileNodes.some((node) => node.data.kind === 'file' && node.data.file.relativePath === focusPath)) {
    const selected = fileNodes.find(
      (node) => node.data.kind === 'file' && node.data.file.relativePath === focusPath,
    );
    if (!selected || selected.data.kind !== 'file') return [...folders, ...fileNodes];

    const neighbors = fileNodes
      .filter((node) => node.id !== selected.id)
      .sort((left, right) => left.id.localeCompare(right.id));
    const nodesPerRing = 10;
    const positionedFiles: MapNode[] = [
      { ...selected, position: { x: 0, y: 0 }, zIndex: 100 },
    ];
    for (let index = 0; index < neighbors.length; index += 1) {
      const ring = Math.floor(index / nodesPerRing);
      const ringStart = ring * nodesPerRing;
      const ringSize = Math.min(nodesPerRing, neighbors.length - ringStart);
      const slot = index - ringStart;
      const angle = (slot / ringSize) * Math.PI * 2 - Math.PI / 2 + (ring % 2) * 0.12;
      const radius = 390 + ring * 240;
      positionedFiles.push({
        ...neighbors[index],
        position: { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius },
      });
    }

    const outerRadius = 390 + Math.max(0, Math.ceil(neighbors.length / nodesPerRing) - 1) * 240;
    const folderColumns = Math.max(1, Math.ceil(Math.sqrt(folders.length)));
    const positionedFolders = folders.map((folder, index) => {
      const column = index % folderColumns;
      const row = Math.floor(index / folderColumns);
      return {
        ...folder,
        position: {
          x: (column - (folderColumns - 1) / 2) * 200,
          y: outerRadius + 150 + row * 72,
        },
      };
    });

    return [...positionedFiles, ...positionedFolders];
  }

  // Phyllotaxis gives every file and folder a stable, inexpensive position.
  const allNodes = [...folders, ...fileNodes];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  return allNodes.map((node, index) => ({
    ...node,
    position: {
      x: Math.cos(index * goldenAngle) * 78 * Math.sqrt(index),
      y: Math.sin(index * goldenAngle) * 78 * Math.sqrt(index),
    },
  }));
}

export function buildContainmentEdges(
  nodes: MapNode[],
  showContains: boolean,
  focusedFolders: Set<string> | null,
  focusedPaths: Set<string> | null,
): Edge[] {
  if (!showContains) return [];
  const folders = new Map(
    nodes
      .filter((node): node is Node<FolderNodeData, 'folder'> => node.data.kind === 'folder')
      .map((node) => [node.data.path, node]),
  );
  const folderEdges: Edge[] = [];
  const fileEdges: Edge[] = [];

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
          type: 'default',
          className: focusedFolders
            ? isFocused
              ? 'is-focus-related'
              : 'is-focus-unrelated'
            : undefined,
          style: {
            stroke: '#e2b665',
            strokeWidth: focusedFolders ? 0.7 : 1.3,
            opacity: focusedFolders ? 0.12 : 0.32,
          },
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
        type: 'default',
        className: focusedFolders
          ? isFocused
            ? 'is-focus-related'
            : 'is-focus-unrelated'
          : undefined,
        style: {
          stroke: '#e2b665',
          strokeWidth: focusedFolders ? 0.65 : 1,
          opacity: focusedFolders ? 0.12 : 0.22,
        },
      });
    }
  }

  folderEdges.sort((left, right) => left.target.split('/').length - right.target.split('/').length);
  return [
    ...folderEdges.slice(0, FOLDER_TREE_EDGE_LIMIT),
    ...fileEdges.slice(0, FILE_CONTAINMENT_EDGE_LIMIT),
  ];
}

export function groupFiles(files: AnalysisGraphNode[]): ExplorerGroup[] {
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
