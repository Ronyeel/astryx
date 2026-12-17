import { Fragment, type RefObject } from 'react';
import brandLogo from '@/assets/brand/astryx-logo.webp';
import type { AiActivityState } from '@/lib/ai-activity';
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
            <div className="flex min-w-0 items-center gap-2">
              <span className="ai-spinner shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-xs text-foreground">
                {aiActivity.current?.label ?? 'Inspecting codebase context…'}
              </span>
            </div>
            {aiActivity.steps.length > 1 && (
              <ul className="mt-2 space-y-1 border-l border-border pl-2.5">
                {aiActivity.steps.slice(0, -1).map((step) => (
                  <li
                    key={step.id}
                    className="truncate font-mono text-[11px] text-muted-foreground/75"
                  >
                    {step.label}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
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
