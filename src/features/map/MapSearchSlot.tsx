import type { FormEvent, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { SearchIcon } from '@/components/ui/Icons';
import { LanguageIcon } from '@/components/ui/LanguageIcon';
import type { AnalysisGraphNode } from '@/lib/analysis';

interface MapSearchSlotProps {
  target: HTMLElement | null;
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  searching: boolean;
  quickJumpOpen: boolean;
  quickJumpMatches: AnalysisGraphNode[];
  onQueryChange: (value: string) => void;
  onQuickJumpOpenChange: (open: boolean) => void;
  onSubmitSearch: (event: FormEvent<HTMLFormElement>) => void;
  onSelectQuickJump: (file: AnalysisGraphNode) => void;
}

export function MapSearchSlot({
  target,
  inputRef,
  query,
  searching,
  quickJumpOpen,
  quickJumpMatches,
  onQueryChange,
  onQuickJumpOpenChange,
  onSubmitSearch,
  onSelectQuickJump,
}: MapSearchSlotProps) {
  if (!target) return null;

  return createPortal(
    <div className="relative mx-auto w-full max-w-2xl">
      <form
        className="flex w-full items-center"
        onSubmit={(event) => {
          if (quickJumpMatches.length > 0 && quickJumpOpen) {
            event.preventDefault();
            onSelectQuickJump(quickJumpMatches[0]);
            return;
          }
          onSubmitSearch(event);
        }}
        role="search"
      >
        <label className="sr-only" htmlFor="map-file-search">
          Search files and map nodes
        </label>
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-card px-2.5 focus-within:border-border-strong">
          <SearchIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            id="map-file-search"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none placeholder:text-muted-foreground"
            value={query}
            onFocus={() => onQuickJumpOpenChange(true)}
            onBlur={() => window.setTimeout(() => onQuickJumpOpenChange(false), 140)}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search files (Ctrl+K)…"
            autoComplete="off"
          />
          <button
            className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
            type="submit"
            aria-label={searching ? 'Searching nodes' : 'Search nodes'}
            title={searching ? 'Searching' : 'Search'}
            disabled={searching || !query.trim()}
          >
            <SearchIcon className="h-4 w-4" />
          </button>
        </div>
      </form>
      {quickJumpOpen && quickJumpMatches.length > 0 && (
        <ul
          role="listbox"
          aria-label="Matching map nodes"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-auto rounded-md border border-border-strong bg-card py-1 shadow-xl"
        >
          {quickJumpMatches.map((file) => (
            <li key={file.relativePath}>
              <button
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelectQuickJump(file);
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-card-subtle"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <LanguageIcon
                    language={file.language}
                    fileName={file.relativePath}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="min-w-0 truncate font-mono text-foreground">
                    {file.relativePath}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                  {file.inDegree + file.outDegree}{' '}
                  {file.inDegree + file.outDegree === 1 ? 'link' : 'links'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>,
    target,
  );
}
