import type { RefObject } from 'react';
import type { ScannedFile } from '@/lib/analysis';
import type { GeminiMode } from '@/lib/gemini';
import { MODE_OPTIONS } from './types';

type ChatComposerProps = {
  compact: boolean;
  loading: boolean;
  question: string;
  mode: GeminiMode;
  selectedPath: string | null;
  hasScopedFocus: boolean;
  focusLabel: string;
  filePickerOpen: boolean;
  fileSearchId: string;
  fileQuery: string;
  fileResults: ScannedFile[];
  fileError: string | null;
  searchingFiles: boolean;
  questionInputRef: RefObject<HTMLTextAreaElement | null>;
  onQuestionChange: (value: string) => void;
  onModeChange: (mode: GeminiMode) => void;
  onToggleFilePicker: () => void;
  onCloseFilePicker: () => void;
  onFileQueryChange: (value: string) => void;
  onSelectFile: (path: string) => void;
  onClearFocusScope: () => void;
  onSend: () => void;
};

export function ChatComposer({
  compact,
  loading,
  question,
  mode,
  selectedPath,
  hasScopedFocus,
  focusLabel,
  filePickerOpen,
  fileSearchId,
  fileQuery,
  fileResults,
  fileError,
  searchingFiles,
  questionInputRef,
  onQuestionChange,
  onModeChange,
  onToggleFilePicker,
  onCloseFilePicker,
  onFileQueryChange,
  onSelectFile,
  onClearFocusScope,
  onSend,
}: ChatComposerProps) {
  return (
    <div
      className={`shrink-0 border-t border-border bg-background pb-[max(0.625rem,env(safe-area-inset-bottom))] ${compact ? 'px-2.5 pt-2.5' : 'px-3 pt-3 sm:px-6 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'}`}
    >
      <div className={`mx-auto w-full ${compact ? '' : 'max-w-3xl'}`}>
        {filePickerOpen && (
          <div className="mb-2 rounded-lg border border-border-strong bg-card p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label
                className="text-[11px] font-medium text-muted-foreground"
                htmlFor={fileSearchId}
              >
                Attach file context
              </label>
              <button
                type="button"
                onClick={onCloseFilePicker}
                className="text-[11px] text-muted-foreground hover:text-foreground"
              >
                Close
              </button>
            </div>
            <input
              id={fileSearchId}
              autoFocus
              className="mt-1.5 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-border-strong"
              value={fileQuery}
              onChange={(event) => onFileQueryChange(event.target.value)}
              placeholder="Type a file path or name…"
              type="search"
            />
            {fileQuery.trim() && (
              <div className="mt-1.5 max-h-36 overflow-auto rounded-md border border-border bg-background">
                {searchingFiles ? (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">Searching…</p>
                ) : fileResults.length > 0 ? (
                  <ul className="divide-y divide-border">
                    {fileResults.slice(0, 8).map((file) => (
                      <li key={file.relativePath}>
                        <button
                          className="w-full break-all px-2.5 py-1.5 text-left font-mono text-[11px] text-muted-foreground hover:bg-card hover:text-foreground"
                          type="button"
                          onClick={() => onSelectFile(file.relativePath)}
                        >
                          {file.relativePath}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">
                    {fileError ?? 'No matching files.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl border border-border-strong bg-card p-2 transition-colors focus-within:border-accent/60">
          {hasScopedFocus && (
            <div className="mb-1.5 flex items-center gap-1.5 px-1">
              <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-card-subtle px-2 py-0.5 font-mono text-[11px] text-foreground">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span className="truncate">{focusLabel}</span>
                <button
                  type="button"
                  aria-label="Clear auto-detected focus"
                  onClick={onClearFocusScope}
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  ×
                </button>
              </span>
            </div>
          )}

          <label className="sr-only" htmlFor={compact ? 'ai-question-compact' : 'ai-question'}>
            Message ASTRYX AI
          </label>
          <textarea
            ref={questionInputRef}
            id={compact ? 'ai-question-compact' : 'ai-question'}
            rows={2}
            className="max-h-40 min-h-[2.75rem] w-full resize-none bg-transparent px-2 py-1 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/65"
            maxLength={1_000}
            value={question}
            onChange={(event) => onQuestionChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                onSend();
              }
            }}
            placeholder="Ask anything about your codebase… (Enter to send)"
          />

          <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5 px-1 pt-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={onToggleFilePicker}
                className={`whitespace-nowrap rounded-md border ${compact ? 'px-1.5' : 'px-2'} py-1 text-[11px] font-medium transition-colors ${
                  filePickerOpen || selectedPath
                    ? 'border-border-strong bg-background text-foreground'
                    : 'border-transparent text-muted-foreground hover:bg-background hover:text-foreground'
                }`}
              >
                @ File
              </button>
              <span className="select-none text-border-strong" aria-hidden="true">
                |
              </span>
              <div
                className="flex flex-wrap items-center gap-0.5"
                role="group"
                aria-label="Chat mode"
              >
                {MODE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={mode === option.id}
                    disabled={loading || (option.id === 'file' && !selectedPath)}
                    onClick={() => onModeChange(option.id)}
                    className={`whitespace-nowrap rounded-md ${compact ? 'px-1.5' : 'px-2'} py-1 text-[11px] font-medium transition-colors ${
                      mode === option.id
                        ? 'bg-background text-foreground shadow-[inset_0_0_0_1px_var(--border-strong)]'
                        : 'text-muted-foreground hover:text-foreground'
                    } disabled:opacity-35`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground text-xs font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-35"
              type="button"
              aria-label={loading ? 'Sending message' : 'Send message'}
              title="Send (Enter)"
              disabled={loading || (mode === 'file' && !selectedPath)}
              onClick={onSend}
            >
              ↑
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
