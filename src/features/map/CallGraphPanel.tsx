import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getFileCallGraph,
  searchAnalysisSymbols,
  traceExecutionPaths,
  type ExecutionTraceReport,
  type FileCallGraph,
  type SymbolSearchMatch,
} from '@/lib/analysis';

type CallGraphPanelProps = {
  projectId: string;
  analysisId: string;
  selectedPath: string;
  onSelectLocation: (path: string, line?: number) => void;
};

type CallPanelTab = 'symbols' | 'trace';

function shortFileName(path: string): string {
  return path.split('/').at(-1) ?? path;
}

export function CallGraphPanel({
  projectId,
  analysisId,
  selectedPath,
  onSelectLocation,
}: CallGraphPanelProps) {
  const [tab, setTab] = useState<CallPanelTab>('symbols');
  const [callGraph, setCallGraph] = useState<FileCallGraph | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [activeSymbol, setActiveSymbol] = useState<string | null>(null);

  const [targetQuery, setTargetQuery] = useState('');
  const [targetMatches, setTargetMatches] = useState<SymbolSearchMatch[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<SymbolSearchMatch | null>(null);
  const [traceReport, setTraceReport] = useState<ExecutionTraceReport | null>(null);
  const [tracing, setTracing] = useState(false);
  const searchReqId = useRef(0);

  useEffect(() => {
    let active = true;
    setLoadingGraph(true);
    setActiveSymbol(null);
    setSelectedTarget(null);
    setTargetQuery('');
    setTargetMatches([]);
    setTraceReport(null);

    void getFileCallGraph(projectId, analysisId, selectedPath)
      .then((data) => {
        if (!active) return;
        setCallGraph(data);
        const firstConnected = data.symbols.find((s) => s.callerCount > 0 || s.calleeCount > 0);
        setActiveSymbol(firstConnected?.name ?? data.symbols[0]?.name ?? null);
      })
      .catch(() => {
        if (active) setCallGraph(null);
      })
      .finally(() => {
        if (active) setLoadingGraph(false);
      });

    return () => {
      active = false;
    };
  }, [analysisId, projectId, selectedPath]);

  useEffect(() => {
    if (tab !== 'trace') return;
    let active = true;
    setTracing(true);
    void traceExecutionPaths({
      projectId,
      analysisId,
      fromPath: selectedPath,
      fromSymbol: activeSymbol,
      toPath: selectedTarget?.relativePath ?? null,
      toSymbol: selectedTarget?.name ?? null,
      maxDepth: 6,
    })
      .then((report) => {
        if (active) setTraceReport(report);
      })
      .catch(() => {
        if (active) setTraceReport(null);
      })
      .finally(() => {
        if (active) setTracing(false);
      });

    return () => {
      active = false;
    };
  }, [activeSymbol, analysisId, projectId, selectedPath, selectedTarget, tab]);

  useEffect(() => {
    const trimmed = targetQuery.trim();
    if (!trimmed) {
      setTargetMatches([]);
      return;
    }
    const reqId = ++searchReqId.current;
    const timer = window.setTimeout(() => {
      void searchAnalysisSymbols(projectId, analysisId, trimmed)
        .then((matches) => {
          if (reqId === searchReqId.current) {
            setTargetMatches(matches.slice(0, 8));
          }
        })
        .catch(() => {
          if (reqId === searchReqId.current) setTargetMatches([]);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [analysisId, projectId, targetQuery]);

  const activeCallers = useMemo(() => {
    if (!callGraph) return [];
    if (!activeSymbol) return callGraph.incoming;
    return callGraph.incoming.filter((edge) => edge.calleeSymbol === activeSymbol);
  }, [activeSymbol, callGraph]);

  const activeCallees = useMemo(() => {
    if (!callGraph) return [];
    if (!activeSymbol) return callGraph.outgoing;
    return callGraph.outgoing.filter((edge) => edge.callerSymbol === activeSymbol);
  }, [activeSymbol, callGraph]);

  const totalEdges = (callGraph?.incoming.length ?? 0) + (callGraph?.outgoing.length ?? 0);

  return (
    <section
      className="min-w-0 overflow-hidden rounded-md border border-border bg-card p-3"
      aria-labelledby="call-graph-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 id="call-graph-heading" className="text-xs font-semibold text-foreground">
            Function Calls
          </h4>
          {callGraph && (
            <span className="tabular-nums text-[11px] text-muted-foreground">
              {totalEdges} {totalEdges === 1 ? 'call' : 'calls'}
            </span>
          )}
        </div>
        <div
          className="inline-flex rounded border border-border bg-background p-0.5"
          role="tablist"
          aria-label="Call graph view"
        >
          {(
            [
              ['symbols', 'Functions'],
              ['trace', 'Trace path'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                tab === id
                  ? 'bg-card text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loadingGraph ? (
        <p className="mt-2.5 text-xs text-muted-foreground" role="status">
          Loading function calls…
        </p>
      ) : !callGraph || (callGraph.symbols.length === 0 && totalEdges === 0) ? (
        <p className="mt-2 text-xs text-muted-foreground">
          No function calls found yet. Click Rescan to index calls.
        </p>
      ) : tab === 'symbols' ? (
        <div className="mt-2.5 space-y-2.5">
          {callGraph.symbols.length > 0 && (
            <div className="max-h-36 divide-y divide-border overflow-auto rounded border border-border bg-background">
              {callGraph.symbols.map((sym) => {
                const selected = activeSymbol === sym.name;
                return (
                  <button
                    key={`${sym.name}:${sym.startLine}`}
                    type="button"
                    onClick={() => {
                      setActiveSymbol(sym.name);
                      onSelectLocation(selectedPath, sym.startLine);
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs transition-colors ${
                      selected
                        ? 'bg-accent/10 text-foreground'
                        : 'text-muted-foreground hover:bg-card-subtle hover:text-foreground'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-mono text-[11px] font-medium">{sym.name}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground/70">
                        {sym.kind}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground">
                      {sym.callerCount} callers, {sym.calleeCount} calls
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {activeSymbol && (
            <div className="space-y-2 border-t border-border pt-2">
              <div>
                <p className="text-[11px] font-medium text-muted-foreground">
                  Called by ({activeCallers.length})
                </p>
                {activeCallers.length === 0 ? (
                  <p className="mt-1 text-[11px] text-muted-foreground/75">
                    No resolved callers for {activeSymbol}.
                  </p>
                ) : (
                  <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto">
                    {activeCallers.slice(0, 30).map((edge, idx) => (
                      <li key={`${edge.callerPath}:${edge.callerSymbol}:${edge.line}:${idx}`}>
                        <button
                          type="button"
                          onClick={() => onSelectLocation(edge.callerPath, edge.line)}
                          className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left font-mono text-[11px] text-muted-foreground hover:bg-background hover:text-foreground"
                          title={`${edge.callerPath}:${edge.line}`}
                        >
                          <span className="truncate">
                            {shortFileName(edge.callerPath)}::{edge.callerSymbol}
                          </span>
                          <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground/70">
                            L{edge.line}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <p className="text-[11px] font-medium text-muted-foreground">
                  Calls ({activeCallees.length})
                </p>
                {activeCallees.length === 0 ? (
                  <p className="mt-1 text-[11px] text-muted-foreground/75">
                    No resolved outgoing calls from {activeSymbol}.
                  </p>
                ) : (
                  <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto">
                    {activeCallees.slice(0, 30).map((edge, idx) => (
                      <li key={`${edge.calleePath}:${edge.calleeSymbol}:${edge.line}:${idx}`}>
                        <button
                          type="button"
                          onClick={() => onSelectLocation(edge.calleePath)}
                          className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left font-mono text-[11px] text-muted-foreground hover:bg-background hover:text-foreground"
                          title={`${edge.calleePath}::${edge.calleeSymbol}`}
                        >
                          <span className="truncate">
                            {shortFileName(edge.calleePath)}::{edge.calleeSymbol}
                          </span>
                          <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground/70">
                            from L{edge.line}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="mt-2.5 space-y-2.5">
          <div className="space-y-1.5">
            <label htmlFor="trace-from-symbol" className="block text-[11px] text-muted-foreground">
              Start symbol
            </label>
            <select
              id="trace-from-symbol"
              value={activeSymbol ?? ''}
              onChange={(event) => setActiveSymbol(event.target.value || null)}
              className="input h-7 px-2 font-mono text-[11px]"
            >
              <option value="">Any symbol in {shortFileName(selectedPath)}</option>
              {callGraph.symbols.map((sym) => (
                <option key={`${sym.name}:${sym.startLine}`} value={sym.name}>
                  {sym.name} ({sym.kind})
                </option>
              ))}
            </select>
          </div>

          <div className="relative space-y-1">
            <div className="flex items-center justify-between">
              <label
                htmlFor="trace-target-search"
                className="block text-[11px] text-muted-foreground"
              >
                Trace to symbol (optional)
              </label>
              {selectedTarget && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTarget(null);
                    setTargetQuery('');
                  }}
                  className="text-[10px] text-muted-foreground hover:text-foreground"
                >
                  Clear
                </button>
              )}
            </div>
            {selectedTarget ? (
              <div className="flex items-center justify-between rounded border border-border-strong bg-background px-2 py-1 font-mono text-[11px] text-foreground">
                <span className="truncate">
                  {shortFileName(selectedTarget.relativePath)}::{selectedTarget.name}
                </span>
              </div>
            ) : (
              <>
                <input
                  id="trace-target-search"
                  type="search"
                  value={targetQuery}
                  onChange={(event) => setTargetQuery(event.target.value)}
                  placeholder="Search target function or file…"
                  className="input h-7 px-2 text-[11px]"
                  autoComplete="off"
                />
                {targetMatches.length > 0 && (
                  <ul className="max-h-32 divide-y divide-border overflow-auto rounded border border-border-strong bg-background">
                    {targetMatches.map((match) => (
                      <li key={`${match.relativePath}:${match.name}:${match.startLine}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTarget(match);
                            setTargetQuery('');
                            setTargetMatches([]);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left font-mono text-[11px] text-muted-foreground hover:bg-card hover:text-foreground"
                        >
                          <span className="truncate">{match.name}</span>
                          <span className="shrink-0 truncate text-[10px] text-muted-foreground/70">
                            {shortFileName(match.relativePath)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          <div className="border-t border-border pt-2">
            {tracing ? (
              <p className="text-xs text-muted-foreground" role="status">
                Tracing execution paths…
              </p>
            ) : !traceReport || traceReport.paths.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {selectedTarget
                  ? `No call path found within 6 hops to ${selectedTarget.name}.`
                  : 'No multi-hop call chains recorded for this symbol.'}
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-auto">
                {traceReport.paths.map((chain, chainIdx) => (
                  <div
                    key={`${chain.direction}:${chainIdx}`}
                    className="rounded border border-border bg-background p-2"
                  >
                    <p className="text-[10px] font-medium text-muted-foreground">
                      {chain.direction === 'trace'
                        ? `Path ${chainIdx + 1} (${chain.steps.length - 1} ${chain.steps.length - 1 === 1 ? 'step' : 'steps'})`
                        : chain.direction === 'downstream'
                          ? 'Calls from here'
                          : 'Called from'}
                    </p>
                    <ol className="mt-1.5 space-y-1">
                      {chain.steps.map((step, stepIdx) => (
                        <li
                          key={`${step.path}:${step.symbol}:${stepIdx}`}
                          className="flex items-center gap-1.5"
                        >
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground/60">
                            {stepIdx === 0 ? '●' : '↳'}
                          </span>
                          <button
                            type="button"
                            onClick={() => onSelectLocation(step.path, step.line ?? undefined)}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 py-0.5 text-left font-mono text-[11px] text-foreground/90 hover:bg-card hover:text-foreground"
                            title={`${step.path}${step.line ? `:${step.line}` : ''}`}
                          >
                            <span className="truncate">
                              {shortFileName(step.path)}::{step.symbol}
                            </span>
                            {step.line && (
                              <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground/70">
                                L{step.line}
                              </span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
