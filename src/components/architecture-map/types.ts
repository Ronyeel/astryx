import type { Node } from '@xyflow/react';
import type { AnalysisGraphNode, ScannedFile } from '@/lib/analysis';

export type FileNodeData = {
  kind: 'file';
  file: AnalysisGraphNode;
  compact?: boolean;
};

export type FolderNodeData = {
  kind: 'folder';
  path: string;
  fileCount: number;
};

export type MapNodeData = FileNodeData | FolderNodeData;
export type MapNode = Node<MapNodeData, 'file' | 'folder'>;

export type ExplorerGroup = {
  name: string;
  files: ScannedFile[];
};

export type LanguageFilter = 'typescript' | 'javascript';
export type ExplorerTab = 'explorer' | 'filters';
export type WorkspacePane = 'files' | 'map' | 'details' | 'ai';
