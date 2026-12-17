import type { AnalysisGraphNode, ScannedFile, SourceLanguage } from '@/lib/analysis';

export type FileNodeData = {
  kind: 'file';
  file: AnalysisGraphNode;
};

export type FolderNodeData = {
  kind: 'folder';
  path: string;
  fileCount: number;
};

export type MapNodeData = FileNodeData | FolderNodeData;

export type MapNode = {
  id: string;
  x: number;
  y: number;
  radius: number;
  label: string;
  sublabel?: string;
  color: string;
  clusterId: string;
  data: MapNodeData;
  selected?: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
  priority: number;
};

export type MapEdgeKind = 'import' | 'reexport' | 'contains';

export type MapEdge = {
  id: string;
  source: string;
  target: string;
  kind: MapEdgeKind;
  color: string;
  width: number;
  opacity: number;
  directed: boolean;
  highlighted?: boolean;
};

export type ClusterHalo = {
  id: string;
  label: string;
  x: number;
  y: number;
  radius: number;
  color: string;
  fileCount: number;
};

export type ExplorerGroup = {
  name: string;
  files: ScannedFile[];
};

export type LanguageFilter = SourceLanguage;
export type ExplorerTab = 'explorer' | 'filters';
export type WorkspacePane = 'files' | 'map' | 'details' | 'ai';
export type MapLens = 'default' | 'hotspots' | 'impact' | 'cleanup';
