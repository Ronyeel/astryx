import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnalysisGraph,
  AnalysisGraphNode,
  AnalysisSource,
  HighlightedSourceLine,
} from '@/lib/analysis';
import { formatBytes } from '@/lib/format';
import { dependencyRelationId } from './graph-model';
import { ChevronIcon } from './Icons';
import { LANGUAGE_META } from './palette';
import { tokenClassName } from './syntax-highlight';

const CodeLineRow = memo(function CodeLineRow({
  line,
  isImport,
  isCitation,
  citationRef,
}: {
  line: HighlightedSourceLine;
  isImport: boolean;
  isCitation: boolean;
  citationRef?: React.RefObject<HTMLLIElement | null>;
}) {
  return (
    <li
      ref={citationRef}
      className={`grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 border-l-2 pr-4 ${isCitation ? 'border-amber-300 bg-amber-950/50' : isImport ? 'border-sky-500 bg-[#0d1a27]' : 'border-transparent'}`}
    >
      <span className="select-none text-right text-[#737373]">{line.lineNumber}</span>
      <code className="whitespace-pre text-[#d4d4d4]">
        {line.tokens.map(([kindCode, text], tokenIndex) => (
          <span className={tokenClassName(kindCode)} key={tokenIndex}>
            {text}
          </span>
        ))}
        {line.tokens.length === 0 ? ' ' : null}
      </code>
    </li>
  );
});

export function CodeInspector({
  selected,
  citationLine,
  source,
  sourceLoading,
  sourceLoadingMore,
  sourceError,
  outgoingEdges,
  onShowMore,
  onCollapse,
}: {
  selected: AnalysisGraphNode | null;
  citationLine?: number | null;
  source: AnalysisSource | null;
  sourceLoading: boolean;
  sourceLoadingMore: boolean;
  sourceError: string | null;
  outgoingEdges: AnalysisGraph['edges'];
  onShowMore: () => void;
  onCollapse?: () => void;
}) {
  const citationRef = useRef<HTMLLIElement | null>(null);
  const importLines = useMemo(
    () => new Set(outgoingEdges.map((edge) => edge.line)),
    [outgoingEdges],
  );
  const renderedLineCount = source?.lines.length ?? 0;

  useEffect(() => {
    if (citationLine) citationRef.current?.scrollIntoView({ block: 'center' });
  }, [citationLine, selected, source, renderedLineCount]);

  return (
    <section className="flex h-full min-h-0 flex-col bg-card-subtle" aria-label="Code inspector">
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-card-subtle px-3">
        <h4 className="text-xs font-medium text-muted-foreground">Code</h4>
        <div className="flex items-center gap-1.5">
          {selected && (
            <span className="rounded bg-card px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              {LANGUAGE_META[selected.language]?.short ?? selected.language}
            </span>
          )}
          {onCollapse && (
            <button
              className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
              type="button"
              aria-label="Collapse code inspector"
              title="Collapse code inspector"
              onClick={onCollapse}
            >
              <ChevronIcon direction="left" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>
      {selected ? (
        <>
          <div className="border-b border-border bg-card-subtle px-3 py-2">
            <p className="truncate font-mono text-sm font-medium" title={selected.relativePath}>
              {selected.relativePath}
            </p>
            <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
              {source
                ? `${source.lineCount.toLocaleString()} lines`
                : formatBytes(selected.sizeBytes)}
            </p>
          </div>
          {sourceLoading ? (
            <p className="p-4 text-xs text-muted-foreground" role="status">
              Loading local source…
            </p>
          ) : sourceError ? (
            <p
              className="m-3 rounded border border-border p-3 text-xs leading-5 text-muted-foreground"
              role="status"
            >
              {sourceError}
            </p>
          ) : source ? (
            <>
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-card-subtle">
                <ol className="min-w-max py-2 font-mono text-[13px] leading-6">
                  {source.lines.map((line) => {
                    const isImport = line.isImportOrExport && importLines.has(line.lineNumber);
                    const isCitation = citationLine === line.lineNumber;
                    return (
                      <CodeLineRow
                        key={line.lineNumber}
                        line={line}
                        isImport={isImport}
                        isCitation={isCitation}
                        citationRef={isCitation ? citationRef : undefined}
                      />
                    );
                  })}
                </ol>
              </div>
              {source.hasMore && (
                <button
                  className="border-t border-border px-3 py-2 text-left text-sm text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
                  type="button"
                  disabled={sourceLoadingMore}
                  onClick={onShowMore}
                >
                  {sourceLoadingMore
                    ? 'Loading next lines…'
                    : `Show next lines (${source.lines.length.toLocaleString()} of ${source.lineCount.toLocaleString()})`}
                </button>
              )}
              <p className="border-t border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                Highlighted lines match resolved imports from the saved scan.
              </p>
            </>
          ) : (
            <p className="p-4 text-xs text-muted-foreground">No source text is available.</p>
          )}
        </>
      ) : (
        <div className="grid flex-1 place-items-center px-5 text-center text-xs leading-5 text-muted-foreground">
          Select a file in the explorer or graph to inspect its source.
        </div>
      )}
    </section>
  );
}

export function RelationshipList({
  title,
  edges,
  pathKey,
  emptyText,
  selectedRelation,
  onSelect,
}: {
  title: string;
  edges: AnalysisGraph['edges'];
  pathKey: 'fromPath' | 'toPath';
  emptyText: string;
  selectedRelation: string | null;
  onSelect: (edge: AnalysisGraph['edges'][number]) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(40);
  useEffect(() => setVisibleCount(40), [edges]);
  const visibleEdges = useMemo(() => edges.slice(0, visibleCount), [edges, visibleCount]);

  return (
    <div className="mt-4 border-t border-border pt-3">
      <h5 className="text-xs font-medium text-muted-foreground">
        {title} ({edges.length})
      </h5>
      {edges.length > 0 ? (
        <ul className="mt-2 max-h-32 space-y-1 overflow-auto">
          {visibleEdges.map((edge, index) => {
            const path = edge[pathKey];
            const relationId = dependencyRelationId(edge);
            const isSelected = relationId === selectedRelation;
            return (
              <li key={`${path}:${edge.line}:${edge.reExport ? 1 : 0}:${index}`}>
                <button
                  className={`flex w-full items-start justify-between gap-2 rounded px-1.5 py-1.5 text-left text-xs ${isSelected ? 'bg-sky-950/60 text-sky-100' : 'hover:bg-background'}`}
                  type="button"
                  onClick={() => onSelect(edge)}
                  aria-pressed={isSelected}
                  title={path}
                >
                  <span className="min-w-0 truncate font-mono">{path}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">:{edge.line}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{emptyText}</p>
      )}
      {edges.length > visibleEdges.length && (
        <button
          className="mt-2 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
          type="button"
          onClick={() => setVisibleCount((count) => Math.min(count + 40, edges.length))}
        >
          Show more ({visibleEdges.length} of {edges.length})
        </button>
      )}
    </div>
  );
}

export function MapCount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value.toLocaleString()}</dd>
    </div>
  );
}
