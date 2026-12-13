import type { Edge, Node } from '@xyflow/react';
import type { AnalysisGraphEdge, AnalysisGraphNode, ScannedFile } from '@/lib/analysis';
import type { ExplorerGroup, FolderNodeData, MapNode } from './types';
import { mapPalette } from './palette';

const FOLDER_TREE_EDGE_LIMIT = 300;
const FILE_CONTAINMENT_EDGE_LIMIT = 400;
const FOLDER_NODE_LIMIT = 250;

export function fileNodeId(path: string) {
  return `file:${path}`;
}

export function folderNodeId(path: string) {
  return `folder:${path}`;
}

export function dependencyRelationId(edge: AnalysisGraphEdge): string {
  return JSON.stringify([edge.fromPath, edge.toPath, edge.reExport]);
}

export function layoutNodes(
  files: AnalysisGraphNode[],
  showFolders = true,
  focusPath: string | null = null,
  focusFolderPath: string | null = null,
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

  if (
    focusPath &&
    fileNodes.some((node) => node.data.kind === 'file' && node.data.file.relativePath === focusPath)
  ) {
    const selected = fileNodes.find(
      (node) => node.data.kind === 'file' && node.data.file.relativePath === focusPath,
    );
    if (!selected || selected.data.kind !== 'file') return [...folders, ...fileNodes];

    const neighbors = fileNodes
      .filter((node) => node.id !== selected.id)
      .sort((left, right) => left.id.localeCompare(right.id));
    const filesPerOrbit = 10;

    const positionedFiles: MapNode[] = [
      { ...selected, position: { x: 0, y: 0 }, zIndex: 100 },
      ...neighbors.map((node, index) => {
        const orbit = Math.floor(index / filesPerOrbit);
        const orbitStart = orbit * filesPerOrbit;
        const orbitSize = Math.min(filesPerOrbit, neighbors.length - orbitStart);
        const angle = ((index - orbitStart) / orbitSize) * Math.PI * 2 - Math.PI / 2;
        return {
          ...node,
          position: {
            x: Math.cos(angle) * (390 + orbit * 260),
            y: Math.sin(angle) * (120 + orbit * 80),
          },
        };
      }),
    ];
    const outerOrbit = Math.max(0, Math.ceil(neighbors.length / filesPerOrbit) - 1);
    const outerY = 120 + outerOrbit * 80;
    const folderColumns = Math.max(1, Math.ceil(Math.sqrt(folders.length)));
    const positionedFolders = folders.map((folder, index) => {
      const column = index % folderColumns;
      const row = Math.floor(index / folderColumns);
      return {
        ...folder,
        position: {
          x: (column - (folderColumns - 1) / 2) * 200,
          y: outerY + 110 + row * 72,
        },
      };
    });

    return [...positionedFiles, ...positionedFolders];
  }

  if (focusFolderPath) {
    const selectedFolder = folders.find(
      (node) => node.data.kind === 'folder' && node.data.path === focusFolderPath,
    );
    const children = folders.filter(
      (node) => node.data.kind === 'folder' && node.data.path.startsWith(`${focusFolderPath}/`),
    );
    const neighbors = fileNodes.sort((left, right) => left.id.localeCompare(right.id));
    const filesPerOrbit = 10;
    const positionedFiles: MapNode[] = neighbors.map((node, index) => {
      const orbit = Math.floor(index / filesPerOrbit);
      const orbitStart = orbit * filesPerOrbit;
      const orbitSize = Math.min(filesPerOrbit, neighbors.length - orbitStart);
      const angle = ((index - orbitStart) / orbitSize) * Math.PI * 2 - Math.PI / 2;
      return {
        ...node,
        position: {
          x: Math.cos(angle) * (390 + orbit * 260),
          y: Math.sin(angle) * (120 + orbit * 80),
        },
      };
    });
    const outerOrbit = Math.max(0, Math.ceil(neighbors.length / filesPerOrbit) - 1);
    const outerY = 120 + outerOrbit * 80;
    const columns = Math.max(1, Math.ceil(Math.sqrt(children.length)));
    const positionedChildren = children.map((node, index) => ({
      ...node,
      position: {
        x: ((index % columns) - (columns - 1) / 2) * 200,
        y: outerY + 110 + Math.floor(index / columns) * 72,
      },
    }));

    return [
      ...positionedFiles,
      ...(selectedFolder ? [{ ...selectedFolder, position: { x: 0, y: 0 }, zIndex: 100 }] : []),
      ...positionedChildren,
    ];
  }

  // A wider phyllotaxis spiral spaces overview cards into a readable constellation.
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const folderOffset = Math.min(folderPaths.size, FOLDER_NODE_LIMIT);
  const positionOnSpiral = (node: MapNode, index: number): MapNode => ({
    ...node,
    position: {
      x: Math.cos(index * goldenAngle) * 160 * Math.sqrt(index + 1),
      y: Math.sin(index * goldenAngle) * 160 * Math.sqrt(index + 1),
    },
  });
  return [
    ...folders.map((node, index) => positionOnSpiral(node, index)),
    ...fileNodes.map((node, index) => positionOnSpiral(node, folderOffset + index)),
  ];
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
          zIndex: 0,
          className: focusedFolders
            ? isFocused
              ? 'is-focus-related'
              : 'is-focus-unrelated'
            : undefined,
          style: {
            stroke: mapPalette.folderEdge,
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
        zIndex: 0,
        className: focusedFolders
          ? isFocused
            ? 'is-focus-related'
            : 'is-focus-unrelated'
          : undefined,
        style: {
          stroke: mapPalette.folderEdge,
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
        left.relativePath.localeCompare(right.relativePath),
      ),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}
