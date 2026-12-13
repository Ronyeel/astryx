import type { CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { FileNodeData, FolderNodeData, MapNodeData } from './types';
import { FolderIcon } from './Icons';
import { mapPalette } from './palette';

export function FileCard({ data, selected }: NodeProps<Node<FileNodeData, 'file'>>) {
  const degree = data.file.inDegree + data.file.outDegree;
  const dotSize = Math.min(16, 8 + Math.log2(degree + 1));
  const languageClass =
    data.file.language === 'typescript'
      ? 'code-node__dot--typescript'
      : 'code-node__dot--javascript';

  return (
    <div
      className={`code-node ${selected ? 'code-node--selected' : ''}`}
      aria-label={`${data.file.relativePath}, ${data.file.language} file, ${degree} resolved imports`}
    >
      <Handle type="target" position={Position.Left} className="code-node__handle" />
      <span
        className={`code-node__dot ${languageClass}`}
        style={{ '--dot-size': `${dotSize}px` } as CSSProperties}
        aria-hidden="true"
      />
      <span className="code-node__label">
        <strong>{data.file.relativePath.split('/').at(-1)}</strong>
        <small>{data.file.relativePath}</small>
      </span>
      <Handle type="source" position={Position.Right} className="code-node__handle" />
    </div>
  );
}

export function FolderCard({ data, selected }: NodeProps<Node<FolderNodeData, 'folder'>>) {
  return (
    <div
      className={`code-folder-node ${selected ? 'code-folder-node--selected' : ''}`}
      aria-label={`${data.path}/ folder, ${data.fileCount.toLocaleString()} files`}
    >
      <Handle type="target" position={Position.Left} className="code-node__handle" />
      <span className="code-folder-node__label">
        <FolderIcon className="h-3.5 w-3.5" />
        <strong>{data.path.split('/').at(-1)}/</strong>
        <small>{data.fileCount.toLocaleString()} files</small>
      </span>
      <Handle type="source" position={Position.Right} className="code-node__handle" />
    </div>
  );
}

export const nodeTypes = { file: FileCard, folder: FolderCard };

export function minimapNodeColor(node: { id: string; data: unknown }, focusedPath: string | null) {
  const data = node.data as MapNodeData;
  if (data.kind === 'folder') return mapPalette.folder;
  if (focusedPath && node.id === `file:${focusedPath}`) return mapPalette.selected;
  return data.file.language === 'typescript' ? mapPalette.typescript : mapPalette.javascript;
}
