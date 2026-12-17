import { Fragment, type RefObject } from 'react';
import brandLogo from '@/assets/brand/astryx-logo.webp';
import type { AiActivityState, AiActivityStep } from '@/lib/ai-activity';
import type { GeminiMode } from '@/lib/gemini';
import type { ChatMessage } from './types';

type ChatMessageListProps = {
  messages: ChatMessage[];
  compact: boolean;
  loading: boolean;
  aiActivity: AiActivityState;
  messagesEndRef: RefObject<HTMLDivElement | null>;
  onRetry: (text: string, mode: GeminiMode) => void;
  onSelectCitation?: (path: string, line: number) => void;
};

export function ChatMessageList({
  messages,
  compact,
  loading,
  aiActivity,
  messagesEndRef,
  onRetry,
  onSelectCitation,
}: ChatMessageListProps) {
  return (
    <div className="space-y-5 pb-4">
      {messages.map((msg) => {
        if (msg.role === 'user') {
          return (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[92%] break-words rounded-2xl rounded-br-sm border border-border-strong bg-card px-3.5 py-2.5 text-sm leading-6 text-foreground sm:max-w-[85%]">
                {(msg.contextLabel || msg.selectedPath) && (
                  <p className="mb-1 truncate font-mono text-[11px] text-accent">
                    @{msg.contextLabel ?? msg.selectedPath}
                  </p>
                )}
                <p className="whitespace-pre-wrap">{msg.text}</p>
              </div>
            </div>
          );
        }

        if (msg.role === 'error') {
          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-rose-500/30 bg-rose-950/30 text-[11px] text-rose-300">
                !
              </div>
              <div className="min-w-0 flex-1 rounded-lg border border-rose-500/30 bg-rose-950/20 px-3.5 py-2.5 text-xs text-rose-200">
                <p>{msg.text}</p>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => onRetry(msg.retryText, msg.retryMode)}
                  className="btn btn-sm btn-danger mt-2"
                >
                  Retry
                </button>
              </div>
            </div>
          );
        }

        return (
          <div key={msg.id} className="flex min-w-0 items-start gap-2.5">
            <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border border-border bg-card">
              <img className="h-3.5 w-3.5 object-contain" src={brandLogo} alt="" />
            </div>
            <div className="min-w-0 flex-1 space-y-3">
              {msg.analyzedSteps && msg.analyzedSteps.length > 0 && (
                <CompletedAnalysisTrace
                  steps={msg.analyzedSteps}
                  onSelectCitation={onSelectCitation}
                />
              )}
              <div className="space-y-2 break-words text-sm leading-6 text-foreground">
                <FormattedExplanation text={msg.answer.explanation} />
              </div>

              {msg.answer.suggestions.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-medium text-muted-foreground">Suggestions</p>
                  <ul
                    className={`grid gap-2 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}
                  >
                    {msg.answer.suggestions.map((suggestion, index) => (
                      <li
                        className="min-w-0 rounded-lg border border-border bg-card p-3"
                        key={`${suggestion.title}:${index}`}
                      >
                        <p className="break-words text-xs font-semibold text-foreground">
                          {suggestion.title}
                        </p>
                        <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">
                          {suggestion.reason}
                        </p>
                        {suggestion.affectedFiles.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {suggestion.affectedFiles.map((filePath) =>
                              onSelectCitation ? (
                                <button
                                  key={filePath}
                                  type="button"
                                  onClick={() => onSelectCitation(filePath, 1)}
                                  className="max-w-full break-all rounded border border-border-strong bg-background px-1.5 py-0.5 text-left font-mono text-[11px] text-accent hover:bg-card-subtle"
                                >
                                  {filePath}
                                </button>
                              ) : (
                                <span
                                  key={filePath}
                                  className="max-w-full break-all rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-accent"
                                >
                                  {filePath}
                                </span>
                              ),
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {msg.answer.citations.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {msg.answer.citations.map((citation, index) =>
                    onSelectCitation ? (
                      <button
                        key={`${citation.path}:${citation.line}:${index}`}
                        type="button"
                        title={citation.reason}
                        onClick={() => onSelectCitation(citation.path, citation.line)}
                        className="inline-flex max-w-full items-center rounded-md border border-border bg-card-subtle px-2 py-0.5 font-mono text-[11px] text-accent transition-colors hover:border-border-strong hover:bg-card"
                      >
                        <span className="truncate">
                          {citation.path}:{citation.line}
                        </span>
                      </button>
                    ) : (
                      <span
                        key={`${citation.path}:${citation.line}:${index}`}
                        title={citation.reason}
                        className="inline-flex max-w-full items-center rounded-md border border-border bg-card-subtle px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
                      >
                        <span className="truncate">
                          {citation.path}:{citation.line}
                        </span>
                      </span>
                    ),
                  )}
                </div>
              )}

              <p className="font-mono text-[10px] text-muted-foreground/75">{msg.answer.model}</p>
            </div>
          </div>
        );
      })}

      {loading && (
        <div className="flex min-w-0 items-start gap-2.5" role="status" aria-live="polite">
          <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border border-border bg-card">
            <img className="h-3.5 w-3.5 object-contain" src={brandLogo} alt="" />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            {aiActivity.steps.length > 0 ? (
              <ul className="space-y-1.5">
                {aiActivity.steps.map((step, index) => (
                  <AnalysisStepRow
                    key={step.id}
                    step={step}
                    active={index === aiActivity.steps.length - 1}
                    onSelectCitation={onSelectCitation}
                  />
                ))}
              </ul>
            ) : (
              <div className="ai-step-enter flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <span className="ai-spinner shrink-0" aria-hidden="true" />
                <span className="truncate">Analyzing codebase…</span>
              </div>
            )}
          </div>
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}

function isNavigableFileStep(step: AiActivityStep): boolean {
  return Boolean(
    step.target &&
    !step.target.endsWith('/') &&
    (step.kind === 'read' || step.kind === 'inspect' || step.kind === 'graph'),
  );
}

function formatStepVerb(step: AiActivityStep, active: boolean): string {
  if (step.kind === 'read' || step.kind === 'inspect') {
    return active ? 'Analyzing' : 'Analyzed';
  }
  if (step.kind === 'graph') {
    return active ? 'Mapping' : 'Mapped';
  }
  if (step.kind === 'search') {
    return active ? 'Searching' : 'Searched';
  }
  return active ? 'Thinking' : 'Thought';
}

function AnalysisStepRow({
  step,
  active,
  onSelectCitation,
}: {
  step: AiActivityStep;
  active: boolean;
  onSelectCitation?: (path: string, line: number) => void;
}) {
  const isFile = isNavigableFileStep(step);
  const filePath = isFile && step.target ? step.target : null;
  const fileName = filePath ? (filePath.split('/').at(-1) ?? filePath) : null;
  const lineRange =
    filePath && step.lineStart && step.lineEnd
      ? `L${step.lineStart}–${step.lineEnd}`
      : filePath && step.lineStart
        ? `L${step.lineStart}`
        : null;

  return (
    <li className="ai-step-enter flex min-w-0 items-center gap-2 text-xs">
      {active ? (
        <span className="ai-spinner shrink-0" aria-hidden="true" />
      ) : (
        <svg
          className="h-3 w-3 shrink-0 text-muted-foreground/75"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      )}
      {filePath && fileName ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className={active ? 'text-foreground' : 'text-muted-foreground'}>
            {formatStepVerb(step, active)}
          </span>
          {onSelectCitation ? (
            <button
              type="button"
              title={filePath}
              onClick={() => onSelectCitation(filePath, step.lineStart ?? 1)}
              className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-card-subtle px-1.5 py-0.5 font-mono text-[11px] text-accent transition-colors hover:border-border-strong hover:bg-card"
            >
              <span className="truncate">{fileName}</span>
              {lineRange && (
                <span className="shrink-0 text-[10px] text-muted-foreground/80">{lineRange}</span>
              )}
            </button>
          ) : (
            <span
              title={filePath}
              className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-card-subtle px-1.5 py-0.5 font-mono text-[11px] text-foreground"
            >
              <span className="truncate">{fileName}</span>
              {lineRange && (
                <span className="shrink-0 text-[10px] text-muted-foreground/80">{lineRange}</span>
              )}
            </span>
          )}
        </div>
      ) : (
        <span
          className={`min-w-0 truncate ${active ? 'text-foreground' : 'text-muted-foreground/80'}`}
        >
          {step.label}
        </span>
      )}
    </li>
  );
}

function CompletedAnalysisTrace({
  steps,
  onSelectCitation,
}: {
  steps: AiActivityStep[];
  onSelectCitation?: (path: string, line: number) => void;
}) {
  const uniqueFiles = new Set(
    steps.filter(isNavigableFileStep).map((step) => step.target as string),
  );
  const summary =
    uniqueFiles.size > 0
      ? `Analyzed ${uniqueFiles.size} ${uniqueFiles.size === 1 ? 'file' : 'files'}`
      : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;

  return (
    <details className="group rounded-lg border border-border/80 bg-card/50 px-2.5 py-1.5">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
        <svg
          className="h-3 w-3 shrink-0 transition-transform group-open:rotate-90"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 4l4 4-4 4" />
        </svg>
        <span>{summary}</span>
      </summary>
      <ul className="mt-2 space-y-1.5 border-l border-border/80 pl-2.5">
        {steps.map((step) => (
          <AnalysisStepRow
            key={step.id}
            step={step}
            active={false}
            onSelectCitation={onSelectCitation}
          />
        ))}
      </ul>
    </details>
  );
}

function FormattedExplanation({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, blockIndex) => {
        const lines = block.split('\n').filter((line) => line.trim().length > 0);
        const isBulletList = lines.length > 0 && lines.every((line) => /^\s*[-*•]\s+/.test(line));
        if (isBulletList) {
          return (
            <ul key={blockIndex} className="list-disc space-y-1.5 pl-5">
              {lines.map((line, lineIndex) => (
                <li key={lineIndex}>{renderInlineFormatting(line.replace(/^\s*[-*•]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={blockIndex} className="whitespace-pre-wrap">
            {renderInlineFormatting(block)}
          </p>
        );
      })}
    </>
  );
}

function renderInlineFormatting(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={index}
          className="break-all rounded bg-card px-1.5 py-0.5 font-mono text-[12px] text-accent"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={index} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}
