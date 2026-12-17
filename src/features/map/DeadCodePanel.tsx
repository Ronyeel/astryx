import { useEffect, useMemo, useState } from 'react';
import type { DeadCodeReport } from '@/lib/analysis';
import { formatBytes } from '@/lib/format';
import { LanguageIcon } from '@/components/ui/LanguageIcon';

type CleanupTab = 'orphans' | 'exports';

type DeadCodePanelProps = {
  report: DeadCodeReport | null;
  loading: boolean;
  selectedPath: string | null;
  cleanupLensActive: boolean;
  onToggleCleanupLens: () => void;
  onSelectLocation: (path: string, line?: number) => void;
  onReviewWithAI: (prompt: string) => void;
};

function formatCleanupMarkdown(report: DeadCodeReport): string {
  const lines: string[] = [
    '## Dead Code & Unused Exports Report',
    '',
    `- **Unreachable files:** ${report.totalOrphanCount} (${formatBytes(report.totalOrphanBytes)})`,
    `- **Unused exports:** ${report.totalUnusedExportCount} (checked ${report.totalExportsChecked} exported symbols)`,
  ];

  if (report.orphanFiles.length > 0) {
    lines.push('', '### Unreachable Files');
    for (const file of report.orphanFiles.slice(0, 40)) {
      lines.push(
        `- \`${file.relativePath}\` (${formatBytes(file.sizeBytes)}${file.outDegree === 0 ? ', isolated' : ', unlinked'})`,
      );
    }
  }

  if (report.unusedExports.length > 0) {
    lines.push('', '### Unused Exports');
    for (const sym of report.unusedExports.slice(0, 60)) {
      lines.push(
        `- \`${sym.relativePath}:${sym.line}\` — \`${sym.name}\` (${sym.kind}${sym.internalOnly ? ', internal only' : ''})`,
      );
    }
  }

  return lines.join('\n');
}

export function DeadCodePanel({
  report,
  loading,
  selectedPath,
  cleanupLensActive,
  onToggleCleanupLens,
  onSelectLocation,
  onReviewWithAI,
}: DeadCodePanelProps) {
  const [tab, setTab] = useState<CleanupTab>('orphans');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [report]);

  // If there are no orphan files but there are unused exports, switch straight to Exports.
  useEffect(() => {
    if (!report) return;
    if (report.totalOrphanCount === 0 && report.totalUnusedExportCount > 0) {
      setTab('exports');
    }
  }, [report]);

  const selectedFileStats = useMemo(() => {
    if (!report || !selectedPath) return null;
    const isOrphan = report.orphanFiles.some((f) => f.relativePath === selectedPath);
    const exportsInFile = report.unusedExports.filter((e) => e.relativePath === selectedPath);
    if (!isOrphan && exportsInFile.length === 0) return null;
    return { isOrphan, exportsCount: exportsInFile.length };
  }, [report, selectedPath]);

  const totalFindings = report ? report.totalOrphanCount + report.totalUnusedExportCount : 0;

  function copyReport() {
    if (!report) return;
    void navigator.clipboard?.writeText(formatCleanupMarkdown(report)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  function requestCleanupReview() {
    if (!report) return;
    const orphanList = report.orphanFiles
      .slice(0, 6)
      .map((f) => f.relativePath)
      .join(', ');
    const exportList = report.unusedExports
      .slice(0, 6)
      .map((e) => `${e.name} (${e.relativePath}:${e.line})`)
      .join(', ');
    const focus = selectedPath
      ? `Focus first on ${selectedPath}, then cover the rest of the prune list.`
      : '';
    const prompt = `Verify which of these detected candidates are genuinely safe to delete or un-export (checking for dynamic imports, framework reflection, or config registration): Unreachable files (${report.totalOrphanCount}): ${orphanList || 'none'}. Unused exports (${report.totalUnusedExportCount}): ${exportList || 'none'}. ${focus}`;
    onReviewWithAI(prompt);
  }

  return (
    <section
      className="rounded-md border border-border bg-card p-3"
      aria-labelledby="cleanup-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h4 id="cleanup-heading" className="text-xs font-semibold text-foreground">
            Cleanup
          </h4>
          {report && (
            <span className="shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
              {totalFindings === 0 ? 'Clean' : `${totalFindings} found`}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggleCleanupLens}
          disabled={!report || totalFindings === 0}
          className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-35 ${
            cleanupLensActive
              ? 'border-accent/60 bg-accent/15 text-accent'
              : 'border-border bg-background text-muted-foreground hover:border-border-strong hover:text-foreground'
          }`}
        >
          {cleanupLensActive ? 'Showing map' : 'Show on map'}
        </button>
      </div>

      {loading && !report ? (
        <p className="mt-2.5 text-xs text-muted-foreground" role="status">
          Scanning for unreachable files and unused exports…
        </p>
      ) : !report ? (
        <p className="mt-2.5 text-xs text-muted-foreground">
          Cleanup scan is unavailable for this snapshot.
        </p>
      ) : (
        <>
          <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-md border border-border bg-background p-1.5 text-center">
            <SummaryCell
              label="Orphan files"
              value={report.totalOrphanCount.toLocaleString()}
              highlight={report.totalOrphanCount > 0}
            />
            <SummaryCell
              label="Unused exports"
              value={report.totalUnusedExportCount.toLocaleString()}
              highlight={report.totalUnusedExportCount > 0}
            />
            <SummaryCell label="Reclaimable" value={formatBytes(report.totalOrphanBytes)} />
          </div>

          {selectedFileStats && (
            <p className="mt-2 rounded border border-border bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
              {selectedFileStats.isOrphan
                ? 'Selected file has no local callers outside entry/test paths.'
                : `${selectedFileStats.exportsCount} unused export${selectedFileStats.exportsCount === 1 ? '' : 's'} in selected file.`}
            </p>
          )}

          {totalFindings === 0 ? (
            <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
              No unreachable files or unused exports detected across{' '}
              {report.totalExportsChecked.toLocaleString()} checked exports.
            </p>
          ) : (
            <>
              <div
                className="mt-2.5 grid grid-cols-2 gap-0.5 rounded-md border border-border bg-background p-0.5 text-[11px]"
                role="tablist"
                aria-label="Cleanup findings"
              >
                {(
                  [
                    ['orphans', `Orphans (${report.totalOrphanCount})`],
                    ['exports', `Exports (${report.totalUnusedExportCount})`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={`truncate rounded px-1.5 py-1 font-medium transition-colors ${
                      tab === id
                        ? 'bg-card text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="mt-2 max-h-60 overflow-y-auto pr-0.5">
                {tab === 'orphans' ? (
                  report.orphanFiles.length === 0 ? (
                    <p className="py-2 text-xs text-muted-foreground">
                      No unreachable orphan files found.
                    </p>
                  ) : (
                    <ul className="space-y-0.5">
                      {report.orphanFiles.map((file) => {
                        const fileName = file.relativePath.split('/').at(-1) ?? file.relativePath;
                        const isSelected = selectedPath === file.relativePath;
                        return (
                          <li key={file.relativePath}>
                            <button
                              type="button"
                              onClick={() => onSelectLocation(file.relativePath)}
                              title={file.relativePath}
                              className={`group flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs transition-colors ${
                                isSelected ? 'bg-accent/15' : 'hover:bg-background'
                              }`}
                            >
                              <LanguageIcon
                                language={file.language}
                                fileName={fileName}
                                className="h-3.5 w-3.5 shrink-0"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono text-[11px] text-foreground group-hover:text-accent">
                                  {fileName}
                                </span>
                                <span className="block truncate font-mono text-[10px] text-muted-foreground/75">
                                  {file.relativePath}
                                </span>
                              </span>
                              <span className="shrink-0 text-right">
                                <span className="block font-mono text-[10px] tabular-nums text-muted-foreground">
                                  {formatBytes(file.sizeBytes)}
                                </span>
                                <span className="block text-[9px] text-muted-foreground/75">
                                  {file.outDegree === 0 ? 'Isolated' : 'Unlinked'}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )
                ) : report.unusedExports.length === 0 ? (
                  <p className="py-2 text-xs text-muted-foreground">
                    All checked exports in active files are referenced.
                  </p>
                ) : (
                  <ul className="space-y-0.5">
                    {report.unusedExports.map((sym, index) => {
                      const fileName = sym.relativePath.split('/').at(-1) ?? sym.relativePath;
                      const isSelected = selectedPath === sym.relativePath;
                      return (
                        <li key={`${sym.relativePath}:${sym.line}:${sym.name}:${index}`}>
                          <button
                            type="button"
                            onClick={() => onSelectLocation(sym.relativePath, sym.line)}
                            title={`${sym.relativePath}:${sym.line}`}
                            className={`group flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs transition-colors ${
                              isSelected ? 'bg-accent/15' : 'hover:bg-background'
                            }`}
                          >
                            <LanguageIcon
                              language={sym.language}
                              fileName={fileName}
                              className="h-3.5 w-3.5 shrink-0"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-mono text-[11px] text-foreground group-hover:text-accent">
                                {sym.name}
                              </span>
                              <span className="block truncate font-mono text-[10px] text-muted-foreground/75">
                                {sym.relativePath}:{sym.line}
                              </span>
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                                sym.internalOnly
                                  ? 'bg-background text-muted-foreground'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                              title={
                                sym.internalOnly
                                  ? 'Used inside this file only; export can be removed'
                                  : 'No references found across importers or inside this file'
                              }
                            >
                              {sym.internalOnly ? 'Internal' : 'Unused'}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="mt-3 flex items-center gap-1.5 border-t border-border pt-2.5">
                <button
                  type="button"
                  onClick={copyReport}
                  className="btn btn-sm btn-secondary flex-1"
                >
                  {copied ? 'Copied report' : 'Copy Markdown'}
                </button>
                <button
                  type="button"
                  onClick={requestCleanupReview}
                  className="btn btn-sm btn-primary flex-1"
                >
                  Review with AI
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function SummaryCell({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div
        className={`font-mono text-xs font-semibold tabular-nums ${
          highlight ? 'text-amber-300' : 'text-foreground'
        }`}
      >
        {value}
      </div>
      <div className="truncate text-[10px] text-muted-foreground">{label}</div>
    </div>
  );
}
