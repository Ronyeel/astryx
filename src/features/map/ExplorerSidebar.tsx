import { useEffect, useMemo, useState, type HTMLAttributes } from 'react';
import { ChevronIcon, FolderIcon, SearchIcon } from '@/components/ui/Icons';
import { LanguageIcon } from '@/components/ui/LanguageIcon';
import type { ScannedFile } from '@/lib/analysis';
import { formatBytes } from '@/lib/format';
import { ALL_LANGUAGES, LANGUAGE_META, mapPalette } from './palette';
import type { ExplorerTab, LanguageFilter } from './types';

interface FolderTreeNode {
  name: string;
  path: string;
  folders: FolderTreeNode[];
  files: ScannedFile[];
}

function buildFileTree(files: ScannedFile[]): FolderTreeNode {
  const root: FolderTreeNode = { name: '', path: '', folders: [], files: [] };

  for (const file of files) {
    const parts = file.relativePath.split('/').filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(file);
      continue;
    }
    let current = root;
    let accumPath = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i];
      accumPath = accumPath ? `${accumPath}/${segment}` : segment;
      let child = current.folders.find((folder) => folder.name === segment);
      if (!child) {
        child = { name: segment, path: accumPath, folders: [], files: [] };
        current.folders.push(child);
      }
      current = child;
    }
    current.files.push(file);
  }

  const sortNode = (node: FolderTreeNode) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    node.files.sort((a, b) => {
      const aName = a.relativePath.split('/').at(-1) ?? a.relativePath;
      const bName = b.relativePath.split('/').at(-1) ?? b.relativePath;
      return aName.localeCompare(bName, undefined, { sensitivity: 'base' });
    });
    for (const child of node.folders) {
      sortNode(child);
    }
  };
  sortNode(root);
  return root;
}

function collectAllFolderPaths(node: FolderTreeNode, out: Set<string>) {
  for (const folder of node.folders) {
    out.add(folder.path);
    collectAllFolderPaths(folder, out);
  }
}

interface ExplorerSidebarProps {
  visible: boolean;
  collapsed: boolean;
  explorerTab: ExplorerTab;
  onExplorerTabChange: (tab: ExplorerTab) => void;
  onCollapse: () => void;
  hasCustomFilters: boolean;
  onResetFilters: () => void;
  minDegreeFilter: 0 | 1 | 3;
  onMinDegreeFilterChange: (value: 0 | 1 | 3) => void;
  showFiles: boolean;
  onShowFilesChange: (value: boolean) => void;
  filteredFilesCount: number;
  showFolders: boolean;
  onShowFoldersChange: (value: boolean) => void;
  folderCount: number;
  languageFilter: Set<LanguageFilter>;
  languageCounts: Map<string, number>;
  onToggleAllLanguages: () => void;
  onToggleLanguage: (language: LanguageFilter) => void;
  showImports: boolean;
  onShowImportsChange: (value: boolean) => void;
  showReExports: boolean;
  onShowReExportsChange: (value: boolean) => void;
  showContains: boolean;
  onShowContainsChange: (value: boolean) => void;
  edgeCounts: { imports: number; reExports: number };
  focusedPath: string | null;
  focusDepth: number;
  onFocusDepthChange: (depth: number) => void;
  onShowOverview: () => void;
  canFocusDirectLinks: boolean;
  onFocusDirectLinks: () => void;
  explorerFilter: string;
  onExplorerFilterChange: (value: string) => void;
  results: ScannedFile[];
  searching: boolean;
  searchPerformed: boolean;
  query: string;
  explorerGroups: Array<{ name: string; files: ScannedFile[] }>;
  visibleExplorerFileCount: number;
  explorerAllOpen: boolean;
  explorerTreeVersion: number;
  onToggleExpandAll: () => void;
  activeFilePath: string | null;
  aiTargetSet: Set<string> | null;
  onSelectFile: (relativePath: string, language: ScannedFile['language']) => void;
  resizeHandleProps: HTMLAttributes<HTMLDivElement>;
}

export function ExplorerSidebar({
  visible,
  collapsed,
  explorerTab,
  onExplorerTabChange,
  onCollapse,
  hasCustomFilters,
  onResetFilters,
  minDegreeFilter,
  onMinDegreeFilterChange,
  showFiles,
  onShowFilesChange,
  filteredFilesCount,
  showFolders,
  onShowFoldersChange,
  folderCount,
  languageFilter,
  languageCounts,
  onToggleAllLanguages,
  onToggleLanguage,
  showImports,
  onShowImportsChange,
  showReExports,
  onShowReExportsChange,
  showContains,
  onShowContainsChange,
  edgeCounts,
  focusedPath,
  focusDepth,
  onFocusDepthChange,
  onShowOverview,
  canFocusDirectLinks,
  onFocusDirectLinks,
  explorerFilter,
  onExplorerFilterChange,
  results,
  searching,
  searchPerformed,
  query,
  explorerGroups,
  visibleExplorerFileCount,
  explorerAllOpen,
  explorerTreeVersion,
  onToggleExpandAll,
  activeFilePath,
  aiTargetSet,
  onSelectFile,
  resizeHandleProps,
}: ExplorerSidebarProps) {
  const fileTree = useMemo(
    () => buildFileTree(explorerGroups.flatMap((group) => group.files)),
    [explorerGroups],
  );

  const [openFolders, setOpenFolders] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const top of fileTree.folders) {
      initial.add(top.path);
    }
    return initial;
  });

  // Sync with Expand all / Collapse all toolbar toggle
  useEffect(() => {
    if (explorerTreeVersion === 0) {
      const initial = new Set<string>();
      for (const top of fileTree.folders) {
        initial.add(top.path);
      }
      setOpenFolders(initial);
      return;
    }
    if (explorerAllOpen) {
      const all = new Set<string>();
      collectAllFolderPaths(fileTree, all);
      setOpenFolders(all);
    } else {
      setOpenFolders(new Set());
    }
  }, [explorerAllOpen, explorerTreeVersion, fileTree]);

  // Auto-expand ancestor folders when a file is selected from the Map or Inspector
  useEffect(() => {
    if (!activeFilePath || !activeFilePath.includes('/')) return;
    const parts = activeFilePath.split('/');
    setOpenFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      let accum = '';
      for (let i = 0; i < parts.length - 1; i += 1) {
        accum = accum ? `${accum}/${parts[i]}` : parts[i];
        if (!next.has(accum)) {
          next.add(accum);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeFilePath]);

  const toggleFolder = (folderPath: string) => {
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const forceExpandAll = Boolean(explorerFilter.trim());

  return (
    <aside
      className={`relative ${visible ? 'flex' : 'hidden xl:flex'} ${collapsed ? 'xl:invisible' : ''} h-full min-h-0 min-w-0 flex-col overflow-hidden border-r border-border bg-card`}
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border bg-card-subtle px-2.5">
        <div className="flex gap-1" role="tablist" aria-label="Graph sidebar">
          {(['explorer', 'filters'] as const).map((tab) => (
            <button
              key={tab}
              role="tab"
              aria-selected={explorerTab === tab}
              type="button"
              onClick={() => onExplorerTabChange(tab)}
              className={`rounded px-2 py-1 text-xs font-medium capitalize transition-colors ${explorerTab === tab ? 'bg-card text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {tab}
            </button>
          ))}
        </div>
        <button
          aria-label="Collapse explorer panel"
          className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
          title="Collapse explorer"
          type="button"
          onClick={onCollapse}
        >
          <ChevronIcon direction="left" className="h-3.5 w-3.5" />
        </button>
      </div>

      {explorerTab === 'filters' ? (
        <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3 text-xs">
          {hasCustomFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="flex w-full items-center justify-center rounded border border-border-strong bg-background px-2.5 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:bg-card-subtle"
            >
              Reset filters
            </button>
          )}

          <div>
            <h4 className="text-[11px] font-medium text-muted-foreground">Connections</h4>
            <div className="mt-2 grid grid-cols-3 gap-1">
              {(
                [
                  [0, 'All'],
                  [1, 'Connected'],
                  [3, '3+ links'],
                ] as const
              ).map(([minDeg, label]) => (
                <button
                  key={minDeg}
                  type="button"
                  aria-pressed={minDegreeFilter === minDeg}
                  onClick={() => onMinDegreeFilterChange(minDeg)}
                  className={`rounded px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    minDegreeFilter === minDeg
                      ? 'bg-background text-foreground ring-1 ring-border-strong'
                      : 'text-muted-foreground hover:bg-background hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="border-t border-border pt-3">
            <h4 className="text-[11px] font-medium text-muted-foreground">Show on map</h4>
            <label className="mt-1.5 flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground">
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-accent" />
                <span>Files</span>
                <span className="tabular-nums text-[11px] text-muted-foreground/75">
                  {filteredFilesCount.toLocaleString()}
                </span>
              </span>
              <input
                className="h-3.5 w-3.5 accent-accent"
                type="checkbox"
                checked={showFiles}
                onChange={(event) => onShowFilesChange(event.target.checked)}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground">
              <span className="flex items-center gap-2">
                <span
                  className="h-2 w-2 rotate-45 border"
                  style={{ borderColor: mapPalette.folder }}
                />
                <span>Folders</span>
                <span className="tabular-nums text-[11px] text-muted-foreground/75">
                  {folderCount.toLocaleString()}
                </span>
              </span>
              <input
                className="h-3.5 w-3.5 accent-accent"
                type="checkbox"
                checked={showFolders}
                onChange={(event) => onShowFoldersChange(event.target.checked)}
              />
            </label>
          </div>

          <div className="border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <h4 className="text-[11px] font-medium text-muted-foreground">Languages</h4>
              <button
                type="button"
                onClick={onToggleAllLanguages}
                className="text-[10px] text-muted-foreground hover:text-foreground"
              >
                {languageFilter.size === ALL_LANGUAGES.length ? 'None' : 'All'}
              </button>
            </div>
            <div className="mt-1.5 space-y-0.5">
              {ALL_LANGUAGES.filter((lang) => (languageCounts.get(lang) ?? 0) > 0).map(
                (language) => (
                  <label
                    key={language}
                    className="flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <LanguageIcon language={language} className="h-3.5 w-3.5 shrink-0" />
                      <span>{LANGUAGE_META[language].label}</span>
                      <span className="tabular-nums text-[11px] text-muted-foreground/75">
                        {(languageCounts.get(language) ?? 0).toLocaleString()}
                      </span>
                    </span>
                    <input
                      className="h-3.5 w-3.5 accent-accent"
                      type="checkbox"
                      checked={languageFilter.has(language)}
                      onChange={() => onToggleLanguage(language)}
                    />
                  </label>
                ),
              )}
            </div>
          </div>

          <div className="border-t border-border pt-3">
            <h4 className="text-[11px] font-medium text-muted-foreground">Links</h4>
            <label className="mt-1.5 flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground">
              <span className="flex items-center gap-2">
                <span
                  className="h-0.5 w-4 rounded-full"
                  style={{ backgroundColor: mapPalette.importEdge }}
                  aria-hidden="true"
                />
                <span>Imports</span>
                <span className="tabular-nums text-[11px] text-muted-foreground/75">
                  {edgeCounts.imports.toLocaleString()}
                </span>
              </span>
              <input
                className="h-3.5 w-3.5 accent-accent"
                type="checkbox"
                checked={showImports}
                onChange={(event) => onShowImportsChange(event.target.checked)}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground">
              <span className="flex items-center gap-2">
                <span
                  className="w-4 border-t-2 border-dashed"
                  style={{ borderColor: mapPalette.reExportEdge }}
                  aria-hidden="true"
                />
                <span>Re-exports</span>
                <span className="tabular-nums text-[11px] text-muted-foreground/75">
                  {edgeCounts.reExports.toLocaleString()}
                </span>
              </span>
              <input
                className="h-3.5 w-3.5 accent-accent"
                type="checkbox"
                checked={showReExports}
                onChange={(event) => onShowReExportsChange(event.target.checked)}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-muted-foreground hover:bg-background hover:text-foreground">
              <span className="flex items-center gap-2">
                <span
                  className="w-4 border-t border-dotted"
                  style={{ borderColor: mapPalette.folderEdge }}
                  aria-hidden="true"
                />
                <span>Folder links</span>
              </span>
              <input
                className="h-3.5 w-3.5 accent-accent"
                type="checkbox"
                checked={showContains}
                onChange={(event) => onShowContainsChange(event.target.checked)}
              />
            </label>
          </div>

          <div className="border-t border-border pt-3">
            <h4 className="text-[11px] font-medium text-muted-foreground">Link depth</h4>
            <div className="mt-2 grid grid-cols-3 gap-1">
              {([0, 1, 2, 3, 5] as const).map((depth) => (
                <button
                  key={depth}
                  type="button"
                  disabled={!focusedPath}
                  aria-pressed={focusDepth === depth}
                  onClick={() => onFocusDepthChange(depth)}
                  className={`rounded px-1.5 py-1.5 text-[11px] ${focusDepth === depth ? 'bg-background text-foreground ring-1 ring-border-strong' : 'text-muted-foreground hover:bg-background'} disabled:cursor-not-allowed disabled:opacity-40`}
                >
                  {depth === 0 ? 'All' : `${depth} ${depth === 1 ? 'step' : 'steps'}`}
                </button>
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <button
                type="button"
                aria-pressed={!focusedPath}
                onClick={onShowOverview}
                className={`rounded px-2.5 py-1 text-[11px] ${!focusedPath ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:bg-background'}`}
              >
                Full map
              </button>
              <button
                type="button"
                aria-pressed={Boolean(focusedPath)}
                disabled={!canFocusDirectLinks}
                onClick={onFocusDirectLinks}
                className={`rounded px-2.5 py-1 text-[11px] ${focusedPath ? 'bg-background text-foreground ring-1 ring-border' : 'text-muted-foreground hover:bg-background disabled:opacity-40'}`}
              >
                Direct links
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* VS Code-style Explorer quick filter */}
          <div className="shrink-0 border-b border-border/70 px-2 py-1.5">
            <div className="flex items-center gap-1.5 rounded border border-border bg-background px-2 py-1 focus-within:border-border-strong">
              <SearchIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
              <input
                type="search"
                value={explorerFilter}
                onChange={(event) => onExplorerFilterChange(event.target.value)}
                placeholder="Filter files…"
                aria-label="Filter explorer files"
                className="min-w-0 flex-1 bg-transparent text-[11px] text-foreground outline-none placeholder:text-muted-foreground/70"
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto py-1">
            {results.length > 0 ? (
              <div className="px-1">
                <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  Search results
                </p>
                <ul className="space-y-0.5">
                  {results.map((file) => (
                    <li key={file.relativePath}>
                      <button
                        type="button"
                        onClick={() => onSelectFile(file.relativePath, file.language)}
                        className="w-full rounded px-2 py-1.5 text-left hover:bg-background"
                      >
                        <span className="block truncate font-mono text-xs">
                          {file.relativePath}
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-[10px] text-muted-foreground">
                          <span>{LANGUAGE_META[file.language]?.short ?? file.language}</span>
                          <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : searching ? (
              <p className="px-3 py-3 text-xs text-muted-foreground" role="status">
                Searching scanned files…
              </p>
            ) : searchPerformed ? (
              <p className="px-3 py-3 text-xs text-muted-foreground">
                No files match “{query.trim()}”.
              </p>
            ) : explorerGroups.length > 0 ? (
              <>
                <div className="flex items-center justify-between px-3 py-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Files ({visibleExplorerFileCount.toLocaleString()})
                  </span>
                  <button
                    type="button"
                    onClick={onToggleExpandAll}
                    className="text-[10px] text-muted-foreground hover:text-foreground"
                    title={explorerAllOpen ? 'Collapse all folders' : 'Expand all folders'}
                  >
                    {explorerAllOpen ? 'Collapse all' : 'Expand all'}
                  </button>
                </div>
                <div role="tree" aria-label="Project files" className="select-none pb-2">
                  <ExplorerTreeBranch
                    node={fileTree}
                    depth={0}
                    openFolders={openFolders}
                    forceExpandAll={forceExpandAll}
                    activeFilePath={activeFilePath}
                    aiTargetSet={aiTargetSet}
                    onToggleFolder={toggleFolder}
                    onSelectFile={onSelectFile}
                  />
                </div>
              </>
            ) : (
              <p className="px-3 py-3 text-xs text-muted-foreground">
                {explorerFilter.trim()
                  ? `No files match “${explorerFilter.trim()}”.`
                  : 'No files are available in this scan.'}
              </p>
            )}
          </div>
        </div>
      )}
      {!collapsed && <div {...resizeHandleProps} />}
    </aside>
  );
}

function ExplorerTreeBranch({
  node,
  depth,
  openFolders,
  forceExpandAll,
  activeFilePath,
  aiTargetSet,
  onToggleFolder,
  onSelectFile,
}: {
  node: FolderTreeNode;
  depth: number;
  openFolders: Set<string>;
  forceExpandAll: boolean;
  activeFilePath: string | null;
  aiTargetSet: Set<string> | null;
  onToggleFolder: (folderPath: string) => void;
  onSelectFile: (relativePath: string, language: ScannedFile['language']) => void;
}) {
  const indentGuides = useMemo(() => Array.from({ length: depth }, (_, i) => i), [depth]);

  return (
    <>
      {node.folders.map((folder) => {
        const isOpen = forceExpandAll || openFolders.has(folder.path);
        const folderAiReading = Boolean(
          aiTargetSet &&
          [...aiTargetSet].some(
            (target) => target === folder.path || target.startsWith(`${folder.path}/`),
          ),
        );
        return (
          <div key={folder.path} role="treeitem" aria-expanded={isOpen} aria-selected={false}>
            <button
              type="button"
              onClick={() => onToggleFolder(folder.path)}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className={`relative flex h-[22px] w-full items-center gap-1.5 pr-2 text-left text-[12px] transition-colors ${
                folderAiReading
                  ? 'bg-white/[0.04] text-foreground'
                  : 'text-foreground/85 hover:bg-white/[0.04] hover:text-foreground'
              }`}
              title={folder.path}
            >
              {indentGuides.map((level) => (
                <span
                  key={level}
                  aria-hidden="true"
                  style={{ left: `${level * 12 + 13}px` }}
                  className="pointer-events-none absolute bottom-0 top-0 border-l border-border/50"
                />
              ))}
              <ChevronIcon
                direction="right"
                className={`h-3 w-3 shrink-0 text-muted-foreground transition-transform ${
                  isOpen ? 'rotate-90' : ''
                }`}
              />
              <FolderIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/85" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              {folderAiReading && (
                <span
                  className="ai-pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                  aria-label="Inspecting folder"
                />
              )}
            </button>
            {isOpen && (
              <div role="group">
                <ExplorerTreeBranch
                  node={folder}
                  depth={depth + 1}
                  openFolders={openFolders}
                  forceExpandAll={forceExpandAll}
                  activeFilePath={activeFilePath}
                  aiTargetSet={aiTargetSet}
                  onToggleFolder={onToggleFolder}
                  onSelectFile={onSelectFile}
                />
              </div>
            )}
          </div>
        );
      })}

      {node.files.map((file) => {
        const isActive = activeFilePath === file.relativePath;
        const isAiReading = Boolean(aiTargetSet?.has(file.relativePath));
        const fileName = file.relativePath.split('/').at(-1) ?? file.relativePath;
        return (
          <div key={file.relativePath} role="treeitem" aria-selected={isActive}>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onSelectFile(file.relativePath, file.language)}
              style={{ paddingLeft: `${depth * 12 + 24}px` }}
              className={`relative flex h-[22px] w-full items-center gap-1.5 pr-2 text-left text-[12px] transition-colors ${
                isActive
                  ? 'bg-accent/15 text-foreground'
                  : isAiReading
                    ? 'bg-white/[0.05] text-foreground'
                    : 'text-foreground/80 hover:bg-white/[0.04] hover:text-foreground'
              }`}
              title={file.relativePath}
            >
              {indentGuides.map((level) => (
                <span
                  key={level}
                  aria-hidden="true"
                  style={{ left: `${level * 12 + 13}px` }}
                  className="pointer-events-none absolute bottom-0 top-0 border-l border-border/50"
                />
              ))}
              <LanguageIcon
                language={file.language}
                fileName={fileName}
                className="h-3.5 w-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate">{fileName}</span>
              {isAiReading && <span className="ai-spinner shrink-0" aria-label="Reading file" />}
            </button>
          </div>
        );
      })}
    </>
  );
}
