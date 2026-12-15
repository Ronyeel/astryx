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
import { LanguageIcon } from './LanguageIcon';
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
      className={`grid grid-cols-[3rem_minmax(0,1fr)] border-l-2 pr-4 transition-colors ${
        isCitation
          ? 'border-amber-400 bg-amber-950/45'
          : isImport
            ? 'border-accent/80 bg-accent/[0.06] hover:bg-accent/[0.1]'
            : 'border-transparent hover:bg-white/[0.025]'
      }`}
    >
      <span className="select-none border-r border-border/50 pr-2.5 text-right text-[11px] tabular-nums text-muted-foreground/65">
        {line.lineNumber}
      </span>
      <code className="whitespace-pre pl-3 text-[#d4d4d4]">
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
  aiReading = false,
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
  aiReading?: boolean;
  onShowMore: () => void;
  onCollapse?: () => void;
}) {
  const citationRef = useRef<HTMLLIElement | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const importLines = useMemo(
    () => new Set(outgoingEdges.map((edge) => edge.line)),
    [outgoingEdges],
  );
  const renderedLineCount = source?.lines.length ?? 0;

  useEffect(() => {
    setCopiedPath(false);
  }, [selected?.relativePath]);

  useEffect(() => {
    if (citationLine) citationRef.current?.scrollIntoView({ block: 'center' });
  }, [citationLine, selected, source, renderedLineCount]);

  const fileName = selected?.relativePath.split('/').at(-1) ?? null;
  const pathParts = selected ? selected.relativePath.split('/') : [];

  return (
    <section
      className={`flex h-full min-h-0 flex-col bg-background ${aiReading ? 'ai-takeover-glow' : ''}`}
      aria-label="Inspector"
    >
      {/* VS Code-style editor tab strip */}
      <header className="flex h-9 shrink-0 items-stretch justify-between border-b border-border bg-card-subtle">
        {selected && fileName ? (
          <div className="relative flex min-w-0 max-w-[82%] items-center gap-2 border-r border-border bg-background px-3 text-xs text-foreground">
            <span
              className={`pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-accent ${aiReading ? 'ai-scan-track' : ''}`}
              aria-hidden="true"
            />
            <LanguageIcon
              language={selected.language}
              fileName={fileName}
              className="h-3.5 w-3.5 shrink-0"
            />
            <span className="truncate font-medium" title={selected.relativePath}>
              {fileName}
            </span>
            <span className="shrink-0 rounded bg-card px-1 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
              {LANGUAGE_META[selected.language]?.short ?? selected.language}
            </span>
          </div>
        ) : (
          <div className="flex items-center px-3">
            <h4 className="text-xs font-medium text-muted-foreground">Inspector</h4>
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1.5 px-1.5">
          {aiReading && (
            <span className="inline-flex items-center gap-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
              <span
                className="ai-sonar-dot h-1.5 w-1.5 rounded-full bg-accent"
                aria-hidden="true"
              />
              <span className="hidden sm:inline">AI reading</span>
            </span>
          )}
          {onCollapse && (
            <button
              className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
              type="button"
              aria-label="Collapse inspector"
              title="Collapse inspector"
              onClick={onCollapse}
            >
              <ChevronIcon direction="left" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>
      {selected ? (
        <>
          {/* VS Code-style breadcrumb bar */}
          <div className="flex min-h-7 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background px-3 py-1 text-[11px] text-muted-foreground">
            <nav
              className="flex min-w-0 items-center gap-1 overflow-hidden font-mono"
              aria-label="File path breadcrumb"
              title={selected.relativePath}
            >
              {pathParts.map((part, idx) => (
                <span key={`${part}:${idx}`} className="flex min-w-0 items-center gap-1">
                  {idx > 0 && (
                    <span className="shrink-0 text-muted-foreground/50" aria-hidden="true">
                      ›
                    </span>
                  )}
                  <span
                    className={
                      idx === pathParts.length - 1
                        ? 'truncate text-foreground'
                        : 'truncate text-muted-foreground'
                    }
                  >
                    {part}
                  </span>
                </span>
              ))}
            </nav>
            <div className="flex shrink-0 items-center gap-2">
              <span className="tabular-nums text-[10px] text-muted-foreground">
                {source
                  ? `${source.lineCount.toLocaleString()} lines`
                  : formatBytes(selected.sizeBytes)}
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(selected.relativePath);
                  setCopiedPath(true);
                  window.setTimeout(() => setCopiedPath(false), 1400);
                }}
                className="rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
              >
                {copiedPath ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
          {sourceLoading ? (
            <p className="p-4 text-xs text-muted-foreground" role="status">
              Loading source…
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
              <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background">
                <ol className="min-w-max py-2 font-mono text-[12.5px] leading-[1.55]">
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
                  className="border-t border-border bg-card-subtle px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-50"
                  type="button"
                  disabled={sourceLoadingMore}
                  onClick={onShowMore}
                >
                  {sourceLoadingMore
                    ? 'Loading next lines…'
                    : `Load more (${source.lines.length.toLocaleString()} of ${source.lineCount.toLocaleString()} lines)`}
                </button>
              )}
            </>
          ) : (
            <p className="p-4 text-xs text-muted-foreground">No source text is available.</p>
          )}
        </>
      ) : (
        <div className="grid flex-1 place-items-center px-5 text-center text-xs leading-5 text-muted-foreground">
          Select a file in the explorer or constellation to inspect its source.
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
