/**
 * Typed Tauri IPC adapters for local repository scanning, graph queries,
 * file search, analysis history, and windowed Rust-highlighted source reads.
 */
import { invoke } from '@tauri-apps/api/core';

export interface AnalysisProgressEvent {
  projectId: string;
  phase: 'discovering' | 'parsing';
  processedFiles: number;
  totalFiles: number;
  symbolsFound: number;
}

export type SourceLanguage =
  'typescript' | 'javascript' | 'rust' | 'python' | 'go' | 'java' | 'cpp' | 'csharp' | 'php';

export interface ScannedFile {
  relativePath: string;
  language: SourceLanguage;
  sizeBytes: number;
  parseEligible: boolean;
}

export interface ScannedSymbol {
  name: string;
  kind: 'function' | 'class' | 'method';
  relativePath: string;
  startLine: number;
  endLine: number;
  exported: boolean;
}

export interface ImportReference {
  source: string;
  relativePath: string;
  line: number;
  reExport: boolean;
  resolution: 'internal' | 'external' | 'unresolved';
  targetPath: string | null;
}

export interface DependencyEdge {
  fromPath: string;
  toPath: string;
  source: string;
  line: number;
}

export interface CircularDependencyGroup {
  files: string[];
}

export interface AnalysisGraphNode {
  relativePath: string;
  language: SourceLanguage;
  sizeBytes: number;
  inDegree: number;
  outDegree: number;
}

export interface AnalysisGraphEdge {
  fromPath: string;
  toPath: string;
  source: string;
  line: number;
  reExport: boolean;
}

export interface AnalysisGraph {
  totalNodes: number;
  totalEdges: number;
  nodes: AnalysisGraphNode[];
  edges: AnalysisGraphEdge[];
  focusPath: string | null;
}

export type HighlightedTokenTuple = [kindCode: number, text: string];

export interface HighlightedSourceLine {
  lineNumber: number;
  isImportOrExport: boolean;
  tokens: HighlightedTokenTuple[];
}

export interface AnalysisSource {
  relativePath: string;
  lineCount: number;
  startLine: number;
  hasMore: boolean;
  lines: HighlightedSourceLine[];
}

export interface AnalysisSummary {
  analysisId: string;
  projectId: string;
  analyzedAt: string;
  status: 'complete' | 'limited' | 'cancelled';
  sourceFiles: number;
  filesAnalyzed: number;
  filesUnavailable: number;
  filesTimedOut: number;
  filesWithSyntaxErrors: number;
  filesSkippedByLimit: number;
  oversizedFiles: number;
  sensitiveFilesSkipped: number;
  symlinksSkipped: number;
  inaccessibleEntries: number;
  visitedDirectories: number;
  totalSourceBytes: number;
  symbolsFound: number;
  importsFound: number;
  internalDependencies: number;
  externalImports: number;
  unresolvedLocalImports: number;
  circularDependencyGroups: number;
  truncated: boolean;
  cancelled: boolean;
  sampleFiles: ScannedFile[];
  sampleSymbols: ScannedSymbol[];
  sampleImports: ImportReference[];
  sampleEdges: DependencyEdge[];
  circularGroups: CircularDependencyGroup[];
}

export interface AnalysisHistoryItem {
  id: string;
  projectId: string;
  engineVersion: string;
  status: 'complete' | 'limited' | 'cancelled';
  sourceFileCount: number;
  parsedFileCount: number;
  filesUnavailable: number;
  filesTimedOut: number;
  filesSkippedByLimit: number;
  symbolCount: number;
  importCount: number;
  internalDependencyCount: number;
  externalImportCount: number;
  unresolvedImportCount: number;
  cycleCount: number;
  filesWithErrors: number;
  oversizedFileCount: number;
  sensitiveFileCount: number;
  symlinkCount: number;
  inaccessibleEntryCount: number;
  visitedDirectoryCount: number;
  totalSourceBytes: number;
  createdAt: string;
}

export function analyzeProject(projectId: string): Promise<AnalysisSummary> {
  return invoke<AnalysisSummary>('analyze_project', { projectId });
}

export function cancelAnalysis(projectId: string): Promise<void> {
  return invoke<void>('cancel_analysis', { projectId });
}

export function listAnalysisHistory(projectId: string): Promise<AnalysisHistoryItem[]> {
  return invoke<AnalysisHistoryItem[]>('list_analysis_history', { projectId });
}

export function getAnalysis(projectId: string, analysisId: string): Promise<AnalysisSummary> {
  return invoke<AnalysisSummary>('get_analysis', { projectId, analysisId });
}

export function getAnalysisGraph(
  projectId: string,
  analysisId: string,
  focusPath: string | null = null,
  nodeLimit = 10_000,
  folderPath: string | null = null,
  focusDepth = 1,
): Promise<AnalysisGraph> {
  return invoke<AnalysisGraph>('get_analysis_graph', {
    projectId,
    analysisId,
    focusPath,
    folderPath,
    nodeLimit,
    focusDepth,
  });
}

export function searchAnalysisFiles(
  projectId: string,
  analysisId: string,
  query: string,
): Promise<ScannedFile[]> {
  return invoke<ScannedFile[]>('search_analysis_files', { projectId, analysisId, query });
}

export function listAnalysisFiles(
  projectId: string,
  analysisId: string,
  offset = 0,
  limit = 200,
): Promise<ScannedFile[]> {
  return invoke<ScannedFile[]>('list_analysis_files', {
    projectId,
    analysisId,
    offset,
    limit,
  });
}

export interface OrphanFileItem {
  relativePath: string;
  language: SourceLanguage;
  sizeBytes: number;
  outDegree: number;
}

export interface UnusedExportItem {
  relativePath: string;
  language: SourceLanguage;
  name: string;
  kind: 'function' | 'class' | 'method';
  line: number;
  internalOnly: boolean;
}

export interface DeadCodeReport {
  totalFilesScanned: number;
  totalExportsChecked: number;
  orphanFiles: OrphanFileItem[];
  totalOrphanCount: number;
  totalOrphanBytes: number;
  unusedExports: UnusedExportItem[];
  totalUnusedExportCount: number;
}

export function getAnalysisSource(
  projectId: string,
  analysisId: string,
  relativePath: string,
  startLine = 1,
  lineLimit = 180,
): Promise<AnalysisSource> {
  return invoke<AnalysisSource>('get_analysis_source', {
    projectId,
    analysisId,
    relativePath,
    startLine,
    lineLimit,
  });
}

export function getDeadCodeReport(projectId: string, analysisId: string): Promise<DeadCodeReport> {
  return invoke<DeadCodeReport>('get_dead_code_report', { projectId, analysisId });
}

export interface CallEdgeRecord {
  callerPath: string;
  callerSymbol: string;
  calleePath: string;
  calleeSymbol: string;
  line: number;
}

export interface FileSymbolCallSummary {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  exported: boolean;
  callerCount: number;
  calleeCount: number;
}

export interface FileCallGraph {
  relativePath: string;
  symbols: FileSymbolCallSummary[];
  incoming: CallEdgeRecord[];
  outgoing: CallEdgeRecord[];
}

export interface SymbolSearchMatch {
  relativePath: string;
  name: string;
  kind: string;
  startLine: number;
  exported: boolean;
}

export interface TraceStep {
  path: string;
  symbol: string;
  line: number | null;
}

export interface ExecutionPath {
  direction: 'trace' | 'downstream' | 'upstream';
  steps: TraceStep[];
}

export interface ExecutionTraceReport {
  fromPath: string;
  fromSymbol: string | null;
  toPath: string | null;
  toSymbol: string | null;
  paths: ExecutionPath[];
}

export function getFileCallGraph(
  projectId: string,
  analysisId: string,
  relativePath: string,
): Promise<FileCallGraph> {
  return invoke<FileCallGraph>('get_file_call_graph', {
    projectId,
    analysisId,
    relativePath,
  });
}

export function searchAnalysisSymbols(
  projectId: string,
  analysisId: string,
  query: string,
): Promise<SymbolSearchMatch[]> {
  return invoke<SymbolSearchMatch[]>('search_analysis_symbols', {
    projectId,
    analysisId,
    query,
  });
}

export function traceExecutionPaths(params: {
  projectId: string;
  analysisId: string;
  fromPath: string;
  fromSymbol?: string | null;
  toPath?: string | null;
  toSymbol?: string | null;
  maxDepth?: number;
}): Promise<ExecutionTraceReport> {
  return invoke<ExecutionTraceReport>('trace_execution_paths', {
    projectId: params.projectId,
    analysisId: params.analysisId,
    fromPath: params.fromPath,
    fromSymbol: params.fromSymbol ?? null,
    toPath: params.toPath ?? null,
    toSymbol: params.toSymbol ?? null,
    maxDepth: params.maxDepth ?? 5,
  });
}
