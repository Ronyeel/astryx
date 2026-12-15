import { useEffect, useMemo, useState } from 'react';
import {
  formatRefactorImpactMarkdown,
  type AffectedFileImpact,
  type ImpactRiskLevel,
  type RefactorImpactReport,
} from './graph-model';
import { LanguageIcon } from './LanguageIcon';

type ImpactTab = 'files' | 'modules' | 'checklist';

const RISK_STYLES: Record<ImpactRiskLevel, { label: string; badge: string; bar: string }> = {
  low: {
    label: 'Low risk',
    badge: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    bar: 'bg-emerald-400',
  },
  moderate: {
    label: 'Moderate',
    badge: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    bar: 'bg-sky-400',
  },
  high: {
    label: 'High risk',
    badge: 'border-amber-500/35 bg-amber-500/10 text-amber-300',
    bar: 'bg-amber-400',
  },
  critical: {
    label: 'Critical',
    badge: 'border-rose-500/35 bg-rose-500/10 text-rose-300',
    bar: 'bg-rose-400',
  },
};

type RefactorImpactPanelProps = {
  report: RefactorImpactReport;
  impactLensActive: boolean;
  onToggleImpactLens: () => void;
  onSelectFile: (path: string) => void;
  onPlanWithAI: (prompt: string) => void;
};

export function RefactorImpactPanel({
  report,
  impactLensActive,
  onToggleImpactLens,
  onSelectFile,
  onPlanWithAI,
}: RefactorImpactPanelProps) {
  const [tab, setTab] = useState<ImpactTab>('files');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [report.targetPath]);

  const depthGroups = useMemo(() => {
    const direct: AffectedFileImpact[] = [];
    const indirect: AffectedFileImpact[] = [];
    const deep: AffectedFileImpact[] = [];
    for (const item of report.affectedFiles) {
      if (item.depth === 1) direct.push(item);
      else if (item.depth === 2) indirect.push(item);
      else deep.push(item);
    }
    return [
      { id: 'd1', label: 'Direct callers (d=1)', items: direct },
      { id: 'd2', label: 'Indirect ripple (d=2)', items: indirect },
      { id: 'd3', label: 'Deep ripple (d=3+)', items: deep },
    ].filter((group) => group.items.length > 0);
  }, [report.affectedFiles]);

  const riskStyle = RISK_STYLES[report.riskLevel];
  const maxModuleCount = report.affectedModules[0]?.totalCount ?? 1;

  function copyChecklist() {
    const markdown = formatRefactorImpactMarkdown(report);
    void navigator.clipboard?.writeText(markdown).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  }

  function requestRefactorPlan() {
    const directList = report.affectedFiles
      .filter((f) => f.depth === 1)
      .slice(0, 8)
      .map((f) => f.relativePath)
      .join(', ');
    const cycleNote =
      report.cyclePeers.length > 0
        ? ` It is in a circular dependency with ${report.cyclePeers.slice(0, 4).join(', ')}.`
        : '';
    const prompt =
      report.totalAffected === 0
        ? `Give me a concise refactor review for ${report.targetPath} (currently an isolated leaf file with no local dependents).`
        : `Create a safe step-by-step refactor plan for ${report.targetPath}. Blast radius is ${report.riskLevel.toUpperCase()} (${report.totalAffected} affected files across ${report.affectedModules.length} modules; direct callers: ${directList}).${cycleNote} Explain what order to update callers and how to keep changes backwards-compatible.`;
    onPlanWithAI(prompt);
  }

  return (
    <section
      className="rounded-md border border-border bg-card p-3"
      aria-labelledby="refactor-impact-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h4 id="refactor-impact-heading" className="text-xs font-semibold text-foreground">
            Refactor Impact
          </h4>
          <span
            className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${riskStyle.badge}`}
            title={`Risk score ${report.riskScore}/100 (${report.blastPercentage}% of indexed files)`}
          >
            {riskStyle.label}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleImpactLens}
          className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
            impactLensActive
              ? 'border-accent/60 bg-accent/15 text-accent'
              : 'border-border bg-background text-muted-foreground hover:border-border-strong hover:text-foreground'
          }`}
        >
          {impactLensActive ? 'Showing map' : 'Show on map'}
        </button>
      </div>

      {/* Risk score bar */}
      <div className="mt-2 flex items-center gap-2">
        <div className="h-1 flex-1 overflow-hidden rounded-full bg-background">
          <div
            className={`h-full rounded-full transition-all ${riskStyle.bar}`}
            style={{ width: `${Math.max(report.riskScore, report.totalAffected > 0 ? 6 : 0)}%` }}
          />
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {report.blastPercentage}% of repo
        </span>
      </div>

      {/* 4 compact metrics */}
      <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-md border border-border bg-background p-1.5 text-center">
        <MetricCell label="Direct" value={report.directCount} accent={report.directCount > 0} />
        <MetricCell label="Ripple" value={report.transitiveCount} />
        <MetricCell label="Modules" value={report.affectedModules.length} />
        <MetricCell label="Entries" value={report.entryPoints.length} />
      </div>

      {/* Circular dependency alert */}
      {report.cyclePeers.length > 0 && (
        <div className="mt-2 rounded border border-amber-500/30 bg-amber-950/20 px-2.5 py-1.5 text-[11px] leading-4 text-amber-200">
          In a dependency cycle with{' '}
          <span className="font-mono">
            {report.cyclePeers
              .slice(0, 2)
              .map((p) => p.split('/').at(-1))
              .join(', ')}
            {report.cyclePeers.length > 2 ? ` +${report.cyclePeers.length - 2}` : ''}
          </span>
        </div>
      )}

      {/* Sub-tabs */}
      <div
        className="mt-2.5 grid grid-cols-3 gap-0.5 rounded-md border border-border bg-background p-0.5 text-[11px]"
        role="tablist"
        aria-label="Refactor impact views"
      >
        {(
          [
            ['files', `Affected (${report.totalAffected})`],
            ['modules', `Modules (${report.affectedModules.length})`],
            ['checklist', 'Checklist'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`truncate rounded px-1.5 py-1 font-medium transition-colors ${
              tab === id ? 'bg-card text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab body */}
      <div className="mt-2 max-h-60 overflow-y-auto pr-0.5">
        {tab === 'files' && (
          <>
            {depthGroups.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                No local files import this file. Safe to refactor or rename directly.
              </p>
            ) : (
              <div className="space-y-2.5">
                {depthGroups.map((group) => (
                  <div key={group.id}>
                    <p className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      <span>{group.label}</span>
                      <span className="tabular-nums">{group.items.length}</span>
                    </p>
                    <ul className="space-y-0.5">
                      {group.items.slice(0, 25).map((item) => {
                        const fileName = item.relativePath.split('/').at(-1) ?? item.relativePath;
                        const viaName = item.viaPath?.split('/').at(-1) ?? null;
                        return (
                          <li key={item.relativePath}>
                            <button
                              type="button"
                              onClick={() => onSelectFile(item.relativePath)}
                              title={
                                item.viaPath
                                  ? `${item.relativePath} (reached via ${item.viaPath})`
                                  : item.relativePath
                              }
                              className="group flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs transition-colors hover:bg-background"
                            >
                              <LanguageIcon
                                language={item.language}
                                fileName={fileName}
                                className="h-3.5 w-3.5 shrink-0"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono text-[11px] text-foreground group-hover:text-accent">
                                  {fileName}
                                </span>
                                {viaName && (
                                  <span className="block truncate font-mono text-[10px] text-muted-foreground/80">
                                    via {viaName}
                                  </span>
                                )}
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                {item.inCycle && (
                                  <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium text-amber-300">
                                    Cycle
                                  </span>
                                )}
                                {item.reExport && (
                                  <span className="rounded bg-violet-500/15 px-1 py-0.5 text-[9px] font-medium text-violet-300">
                                    Barrel
                                  </span>
                                )}
                                {item.isEntryPoint && (
                                  <span className="rounded bg-sky-500/15 px-1 py-0.5 text-[9px] font-medium text-sky-300">
                                    Entry
                                  </span>
                                )}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                      {group.items.length > 25 && (
                        <li className="px-1.5 py-1 text-[11px] text-muted-foreground">
                          +{group.items.length - 25} more files
                        </li>
                      )}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'modules' && (
          <>
            {report.affectedModules.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                No external modules depend on this file.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {report.affectedModules.map((mod) => (
                  <li key={mod.folder} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-mono text-foreground">{mod.folder}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {mod.directCount > 0 ? `${mod.directCount} direct` : ''}
                        {mod.directCount > 0 && mod.transitiveCount > 0 ? ', ' : ''}
                        {mod.transitiveCount > 0 ? `${mod.transitiveCount} ripple` : ''}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-background">
                      <div
                        className="h-full rounded-full bg-accent/70"
                        style={{
                          width: `${Math.max(10, Math.round((mod.totalCount / maxModuleCount) * 100))}%`,
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {tab === 'checklist' && (
          <ul className="space-y-1.5 text-xs leading-5 text-muted-foreground">
            {report.checklist.map((step, index) => (
              <li key={index} className="flex items-start gap-2">
                <span
                  className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{step}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Footer actions */}
      <div className="mt-3 flex items-center gap-1.5 border-t border-border pt-2.5">
        <button
          type="button"
          onClick={copyChecklist}
          className="flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
        >
          {copied ? 'Copied report' : 'Copy Markdown'}
        </button>
        <button
          type="button"
          onClick={requestRefactorPlan}
          className="flex-1 rounded-md bg-foreground px-2 py-1.5 text-[11px] font-medium text-background transition-opacity hover:opacity-90"
        >
          Plan with AI
        </button>
      </div>
    </section>
  );
}

function MetricCell({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: number;
  accent?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div
        className={`font-mono text-xs font-semibold tabular-nums ${
          accent ? 'text-amber-300' : 'text-foreground'
        }`}
      >
        {value}
      </div>
      <div className="truncate text-[10px] text-muted-foreground">{label}</div>
    </div>
  );
}
