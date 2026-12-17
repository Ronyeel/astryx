import { lazy, Suspense, type HTMLAttributes } from 'react';
import { ChevronIcon, MaximizeIcon } from '@/components/ui/Icons';
import { LanguageIcon } from '@/components/ui/LanguageIcon';
import type {
  AnalysisGraph,
  AnalysisGraphEdge,
  AnalysisGraphNode,
  AnalysisSource,
  DeadCodeReport,
} from '@/lib/analysis';
import { formatBytes } from '@/lib/format';
import type { MapFocusContext } from '@/lib/gemini';
import { CallGraphPanel } from './CallGraphPanel';
import { CodeInspector, MapCount, RelationshipList } from './CodeInspector';
import { DeadCodePanel } from './DeadCodePanel';
import type { RefactorImpactReport } from './graph-model';
import { LANGUAGE_META } from './palette';
import { RefactorImpactPanel } from './RefactorImpactPanel';
import type { MapLens, WorkspacePane } from './types';

const AIWorkspace = lazy(() =>
  import('@/features/ai/AIWorkspace').then((module) => ({ default: module.AIWorkspace })),
);

interface DetailsSidePanelProps {
  projectId: string;
  analysisId: string;
  visible: boolean;
  collapsed: boolean;
  workspacePane: WorkspacePane;
  onSelectTab: (tab: 'details' | 'ai') => void;
  onCollapse: () => void;
  onExpandAI?: () => void;
  aiActivityActive: boolean;
  mapFocusContext: MapFocusContext;
  aiDraft: {
    id: number;
    text: string;
    mode: 'architecture' | 'file' | 'suggestions';
  } | null;
  selectedFolder: string | null;
  folderGraph: AnalysisGraph | null;
  selectedFolderFiles: AnalysisGraphNode[];
  selected: AnalysisGraphNode | null;
  openTabs: AnalysisGraphNode[];
  citationTarget: { path: string; line: number } | null;
  source: AnalysisSource | null;
  sourceLoading: boolean;
  sourceLoadingMore: boolean;
  sourceError: string | null;
  outgoingEdges: AnalysisGraphEdge[];
  incomingEdges: AnalysisGraphEdge[];
  highlightedRelation: string | null;
  aiTargetSet: Set<string> | null;
  aiActiveScanRange: { startLine: number; endLine: number } | null;
  refactorImpact: RefactorImpactReport | null;
  deadCodeReport: DeadCodeReport | null;
  deadCodeLoading: boolean;
  mapLens: MapLens;
  onToggleImpactLens: () => void;
  onToggleCleanupLens: () => void;
  onChooseFile: (relativePath: string, language?: AnalysisGraphNode['language']) => void;
  onHighlightRelationship: (edge: AnalysisGraphEdge) => void;
  onCloseInspectorTab: (relativePath: string) => void;
  onCloseAllInspectorTabs: () => void;
  onShowMoreSourceLines: () => void;
  onSelectCitation: (path: string, line: number) => void;
  onSelectImpactFile: (path: string) => void;
  onSelectDeadCodeLocation: (path: string, line?: number) => void;
  onAskAIWithPrompt: (prompt: string) => void;
  resizeHandleProps: HTMLAttributes<HTMLDivElement>;
}

export function DetailsSidePanel({
  projectId,
  analysisId,
  visible,
  collapsed,
  workspacePane,
  onSelectTab,
  onCollapse,
  onExpandAI,
  aiActivityActive,
  mapFocusContext,
  aiDraft,
  selectedFolder,
  folderGraph,
  selectedFolderFiles,
  selected,
  openTabs,
  citationTarget,
  source,
  sourceLoading,
  sourceLoadingMore,
  sourceError,
  outgoingEdges,
  incomingEdges,
  highlightedRelation,
  aiTargetSet,
  aiActiveScanRange,
  refactorImpact,
  deadCodeReport,
  deadCodeLoading,
  mapLens,
  onToggleImpactLens,
  onToggleCleanupLens,
  onChooseFile,
  onHighlightRelationship,
  onCloseInspectorTab,
  onCloseAllInspectorTabs,
  onShowMoreSourceLines,
  onSelectCitation,
  onSelectImpactFile,
  onSelectDeadCodeLocation,
  onAskAIWithPrompt,
  resizeHandleProps,
}: DetailsSidePanelProps) {
  return (
    <aside
      className={`relative ${visible ? 'flex' : 'hidden xl:flex'} ${collapsed ? 'xl:invisible' : ''} h-full min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-card`}
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border bg-card-subtle px-2.5">
        <div className="flex items-center gap-1" role="tablist" aria-label="Map side panel">
          <button
            className={`rounded px-2 py-1 text-xs font-medium transition-colors ${workspacePane !== 'ai' ? 'bg-card text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            type="button"
            role="tab"
            aria-selected={workspacePane !== 'ai'}
            onClick={() => onSelectTab('details')}
          >
            Details
          </button>
          <button
            className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition-colors ${workspacePane === 'ai' ? 'bg-card text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            type="button"
            role="tab"
            aria-selected={workspacePane === 'ai'}
            onClick={() => onSelectTab('ai')}
          >
            <span>AI</span>
            {aiActivityActive && (
              <span
                className="ai-pulse-dot h-1.5 w-1.5 rounded-full bg-foreground/70"
                aria-label="Reading codebase"
              />
            )}
          </button>
        </div>
        <div className="flex items-center gap-1">
          {workspacePane === 'ai' && onExpandAI && (
            <button
              type="button"
              onClick={onExpandAI}
              aria-label="Open AI in full view"
              title="Expand AI"
              className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
            >
              <MaximizeIcon className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            aria-label="Collapse details panel"
            className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
            title="Collapse details"
            type="button"
            onClick={onCollapse}
          >
            <ChevronIcon direction="right" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        className={`min-h-0 min-w-0 flex-1 ${workspacePane === 'ai' ? 'overflow-hidden' : 'overflow-auto'}`}
      >
        {workspacePane === 'ai' ? (
          <div role="tabpanel" aria-label="AI assistant" className="h-full min-w-0 overflow-hidden">
            <Suspense
              fallback={
                <p className="p-4 text-xs text-muted-foreground" role="status">
                  Loading Architecture AI…
                </p>
              }
            >
              <AIWorkspace
                projectId={projectId}
                analysisId={analysisId}
                mapSelectedPath={selected?.relativePath ?? null}
                mapFocus={mapFocusContext}
                layout="compact"
                externalDraft={aiDraft}
                onSelectCitation={onSelectCitation}
              />
            </Suspense>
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
                          onClick={() => onChooseFile(file.relativePath, file.language)}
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
                  <p className="mt-2 inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <LanguageIcon
                      language={selected.language}
                      fileName={selected.relativePath}
                      className="h-3.5 w-3.5 shrink-0"
                    />
                    <span>{LANGUAGE_META[selected.language]?.label ?? selected.language}</span>
                    <span className="tabular-nums">{formatBytes(selected.sizeBytes)}</span>
                  </p>
                  <dl className="mt-3 space-y-2 border-t border-border pt-3 text-xs">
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
                      onSelect={onHighlightRelationship}
                    />
                  )}
                  {incomingEdges.length > 0 && (
                    <RelationshipList
                      title="Imported by"
                      edges={incomingEdges}
                      pathKey="fromPath"
                      emptyText="No resolved local imports point to this file."
                      selectedRelation={highlightedRelation}
                      onSelect={onHighlightRelationship}
                    />
                  )}
                  <details className="mt-4 border-t border-border pt-3 xl:hidden" open>
                    <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                      Inspector
                    </summary>
                    <div className="mt-3 flex h-[min(58dvh,620px)] min-h-[280px] overflow-hidden rounded border border-border bg-background">
                      <CodeInspector
                        selected={selected}
                        openTabs={openTabs}
                        citationLine={
                          citationTarget?.path === selected.relativePath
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
                          onChooseFile(tab.relativePath, tab.language);
                        }}
                        onCloseTab={onCloseInspectorTab}
                        onCloseAllTabs={onCloseAllInspectorTabs}
                        onShowMore={onShowMoreSourceLines}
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
            {selected && (
              <CallGraphPanel
                projectId={projectId}
                analysisId={analysisId}
                selectedPath={selected.relativePath}
                onSelectLocation={onSelectDeadCodeLocation}
              />
            )}
            {refactorImpact && (
              <RefactorImpactPanel
                report={refactorImpact}
                impactLensActive={mapLens === 'impact'}
                onToggleImpactLens={onToggleImpactLens}
                onSelectFile={onSelectImpactFile}
                onPlanWithAI={onAskAIWithPrompt}
              />
            )}
            <DeadCodePanel
              report={deadCodeReport}
              loading={deadCodeLoading}
              selectedPath={selected?.relativePath ?? null}
              cleanupLensActive={mapLens === 'cleanup'}
              onToggleCleanupLens={onToggleCleanupLens}
              onSelectLocation={onSelectDeadCodeLocation}
              onReviewWithAI={onAskAIWithPrompt}
            />
          </div>
        )}
      </div>
      {!collapsed && <div {...resizeHandleProps} />}
    </aside>
  );
}
