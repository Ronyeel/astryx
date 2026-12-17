import type { RefObject } from 'react';
import type { ScannedFile } from '@/lib/analysis';

type ChatComposerProps = {
  compact: boolean;
  loading: boolean;
  question: string;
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
  onToggleFilePicker: () => void;
  onCloseFilePicker: () => void;
  onFileQueryChange: (value: string) => void;
  onSelectFile: (path: string) => void;
  onClearFocusScope: () => void;
  onSend: () => void;
  onStop: () => void;
};

export function ChatComposer({
  compact,
  loading,
  question,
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
  onToggleFilePicker,
  onCloseFilePicker,
  onFileQueryChange,
  onSelectFile,
  onClearFocusScope,
  onSend,
  onStop,
}: ChatComposerProps) {
  return (
    <div
      className={`shrink-0 border-t border-border bg-background pb-[max(0.625rem,env(safe-area-inset-bottom))] ${compact ? 'px-2.5 pt-2.5' : 'px-3 pt-3 sm:px-6 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]'}`}
    >
      <div className={`mx-auto w-full ${compact ? '' : 'max-w-3xl'}`}>
        {filePickerOpen && (
          <div className="dropdown-surface mb-2 p-2.5">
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
              if (event.key === 'Escape' && loading) {
                event.preventDefault();
                onStop();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (!loading) onSend();
              }
            }}
            placeholder="Ask anything about your codebase… (Enter to send)"
          />

          <div className="mt-1 flex items-center justify-between gap-1.5 px-1 pt-1">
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

            {loading ? (
              <button
                className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-background text-foreground transition-colors hover:border-rose-400/50 hover:bg-rose-950/35 hover:text-rose-200"
                type="button"
                aria-label="Stop generating"
                title="Stop (Esc)"
                onClick={onStop}
              >
                <svg
                  className="h-2.5 w-2.5"
                  viewBox="0 0 10 10"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect x="1" y="1" width="8" height="8" rx="1.5" />
                </svg>
              </button>
            ) : (
              <button
                className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-foreground text-xs font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-35"
                type="button"
                aria-label="Send message"
                title="Send (Enter)"
                onClick={onSend}
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
