import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisGraph, AnalysisGraphNode, AnalysisSource } from '@/lib/analysis';
import { dependencyRelationId } from './graph-model';
import { ChevronIcon } from './Icons';
import { highlightCodeLines } from './syntax-highlight';

export function CodeInspector({
  selected,
  citationLine,
  source,
  sourceLines,
  sourceLoading,
  sourceError,
  outgoingEdges,
  visibleLineCount,
  onShowMore,
  onCollapse,
}: {
  selected: AnalysisGraphNode | null;
  citationLine?: number | null;
  source: AnalysisSource | null;
  sourceLines: string[];
  sourceLoading: boolean;
  sourceError: string | null;
  outgoingEdges: AnalysisGraph['edges'];
  visibleLineCount: number;
  onShowMore: () => void;
  onCollapse?: () => void;
}) {
  const citationRef = useRef<HTMLLIElement | null>(null);
  const visibleLines = useMemo(
    () => sourceLines.slice(0, visibleLineCount),
    [sourceLines, visibleLineCount],
  );
  const highlightedLines = useMemo(() => highlightCodeLines(visibleLines), [visibleLines]);
  const importLines = new Set(outgoingEdges.map((edge) => edge.line));

  useEffect(() => {
    if (citationLine) citationRef.current?.scrollIntoView({ block: 'center' });
  }, [citationLine, selected, source, visibleLines.length]);

  return (
    <section className="flex h-full min-h-0 flex-col bg-black" aria-label="Code inspector">
      <header className="flex min-h-11 items-center justify-between gap-2 border-b border-[#222] bg-black px-3 pr-4">
        <h4 className="text-sm font-semibold">Code inspector</h4>
        <div className="flex items-center gap-2">
          {selected && (
            <span className="rounded bg-[#111] px-2 py-1 text-[11px] uppercase tracking-wide text-muted-foreground">
              {selected.language === 'typescript' ? 'TS' : 'JS'}
            </span>
          )}
          {onCollapse && (
            <button
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
              type="button"
              aria-label="Collapse code inspector"
              title="Collapse code inspector"
              onClick={onCollapse}
            >
              <ChevronIcon direction="left" className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>
      {selected ? (
        <>
          <div className="border-b border-[#222] bg-black px-3 py-2">
            <p className="truncate font-mono text-sm font-medium" title={selected.relativePath}>
              {selected.relativePath}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {source
                ? `${source.lineCount.toLocaleString()} lines`
                : formatBytes(selected.sizeBytes)}
              {' | '}Current file; it may differ from the saved scan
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
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-black">
                <ol className="min-w-max py-2 font-mono text-[13px] leading-6">
                  {visibleLines.map((line, index) => {
                    const lineNumber = index + 1;
                    const isImport =
                      importLines.has(lineNumber) && /^(import|export)\b/.test(line.trim());
                    const isCitation = citationLine === lineNumber;
                    return (
                      <li
                        ref={isCitation ? citationRef : undefined}
                        className={`grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 border-l-2 pr-4 ${isCitation ? 'border-amber-300 bg-amber-950/50' : isImport ? 'border-sky-500 bg-[#0d1a27]' : 'border-transparent'}`}
                        key={lineNumber}
                      >
                        <span className="select-none text-right text-[#737373]">{lineNumber}</span>
                        <code className="whitespace-pre text-[#d4d4d4]">
                          {highlightedLines[index]?.map((token, tokenIndex) => (
                            <span
                              className={`code-token-${token.kind}`}
                              key={`${lineNumber}:${tokenIndex}`}
                            >
                              {token.text}
                            </span>
                          ))}
                          {line.length === 0 ? ' ' : null}
                        </code>
                      </li>
                    );
                  })}
                </ol>
              </div>
              {sourceLines.length > visibleLines.length && (
                <button
                  className="border-t border-border px-3 py-2 text-left text-sm text-muted-foreground hover:bg-background hover:text-foreground"
                  type="button"
                  onClick={onShowMore}
                >
                  Show next lines ({visibleLines.length.toLocaleString()} of{' '}
                  {source.lineCount.toLocaleString()})
                </button>
              )}
              <p className="border-t border-[#222] bg-black px-3 py-2 text-xs text-muted-foreground">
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
          {visibleEdges.map((edge) => {
            const path = edge[pathKey];
            const relationId = dependencyRelationId(edge);
            const isSelected = relationId === selectedRelation;
            return (
              <li key={`${path}:${edge.line}`}>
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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
