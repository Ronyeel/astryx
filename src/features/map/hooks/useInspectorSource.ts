import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getAnalysisSource, type AnalysisSource } from '@/lib/analysis';
import { isDesktopRuntime } from '@/lib/tauri';

const SOURCE_PAGE_SIZE = 180;
const MAX_CACHED_SOURCES = 16;

type UseInspectorSourceParams = {
  projectId: string;
  analysisId: string;
  selectedRelativePath: string | null;
  citationTarget: { path: string; line: number } | null;
};

/**
 * Loads windowed Rust-highlighted source previews with an in-memory LRU cache
 * for instant tab switching and automatic line-range paging for AI citations.
 */
export function useInspectorSource({
  projectId,
  analysisId,
  selectedRelativePath,
  citationTarget,
}: UseInspectorSourceParams) {
  const [source, setSource] = useState<AnalysisSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceLoadingMore, setSourceLoadingMore] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const sourceRequestId = useRef(0);
  const sourceCacheRef = useRef<Map<string, AnalysisSource>>(new Map());
  const selectedPathRef = useRef(selectedRelativePath);
  selectedPathRef.current = selectedRelativePath;
  const citationTargetRef = useRef(citationTarget);
  citationTargetRef.current = citationTarget;

  useEffect(() => {
    sourceCacheRef.current.clear();
  }, [analysisId, projectId]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<{ projectId: string; changedPaths: string[] }>(
      'project://files-changed',
      ({ payload }) => {
        if (!active || payload.projectId !== projectId) return;
        let currentChanged = false;
        for (const changedPath of payload.changedPaths) {
          sourceCacheRef.current.delete(`${analysisId}:${changedPath}`);
          if (selectedPathRef.current === changedPath) {
            currentChanged = true;
          }
        }
        if (currentChanged) {
          setReloadTick((tick) => tick + 1);
        }
      },
    ).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [analysisId, projectId]);

  const cacheSource = useCallback(
    (path: string, value: AnalysisSource) => {
      const key = `${analysisId}:${path}`;
      const cache = sourceCacheRef.current;
      if (cache.has(key)) cache.delete(key);
      cache.set(key, value);
      if (cache.size > MAX_CACHED_SOURCES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    },
    [analysisId],
  );

  useEffect(() => {
    const requestId = ++sourceRequestId.current;
    if (!selectedRelativePath) {
      setSource(null);
      setSourceError(null);
      setSourceLoading(false);
      setSourceLoadingMore(false);
      return;
    }

    const cacheKey = `${analysisId}:${selectedRelativePath}`;
    const cached = sourceCacheRef.current.get(cacheKey);
    const activeCitation = citationTargetRef.current;
    const citationAlreadyLoaded =
      !activeCitation ||
      activeCitation.path !== selectedRelativePath ||
      (cached ? cached.lines.length >= activeCitation.line || !cached.hasMore : false);

    if (cached && citationAlreadyLoaded) {
      cacheSource(selectedRelativePath, cached);
      setSource(cached);
      setSourceError(null);
      setSourceLoading(false);
      setSourceLoadingMore(false);
      return;
    }

    let current = true;
    setSource(null);
    setSourceError(null);
    setSourceLoading(true);
    setSourceLoadingMore(false);
    const initialLimit =
      activeCitation && activeCitation.path === selectedRelativePath
        ? Math.max(SOURCE_PAGE_SIZE, activeCitation.line + 40)
        : SOURCE_PAGE_SIZE;

    void getAnalysisSource(projectId, analysisId, selectedRelativePath, 1, initialLimit)
      .then((nextSource) => {
        if (current && requestId === sourceRequestId.current) {
          cacheSource(selectedRelativePath, nextSource);
          setSource(nextSource);
        }
      })
      .catch((error: unknown) => {
        if (!current || requestId !== sourceRequestId.current) return;
        const message =
          typeof error === 'string'
            ? error
            : error && typeof error === 'object' && 'code' in error
              ? String(error.code)
              : '';
        setSourceError(
          message.includes('SOURCE_TOO_LARGE')
            ? 'This file is over the 512 KB preview limit.'
            : message.includes('SOURCE_READ_FAILED')
              ? 'This file is not valid UTF-8 text.'
              : 'Source is unavailable. It may have moved since the last scan.',
        );
      })
      .finally(() => {
        if (current && requestId === sourceRequestId.current) setSourceLoading(false);
      });

    return () => {
      current = false;
    };
  }, [analysisId, cacheSource, projectId, reloadTick, selectedRelativePath]);

  // Append only missing lines when a citation targets beyond the loaded window.
  useEffect(() => {
    if (
      !citationTarget ||
      !selectedRelativePath ||
      citationTarget.path !== selectedRelativePath ||
      !source ||
      source.relativePath !== selectedRelativePath ||
      !source.hasMore ||
      source.lines.length >= citationTarget.line ||
      sourceLoadingMore
    ) {
      return;
    }
    const requestId = sourceRequestId.current;
    const nextStartLine = source.lines.length + 1;
    const neededLines = Math.max(SOURCE_PAGE_SIZE, citationTarget.line - source.lines.length + 40);
    setSourceLoadingMore(true);
    void getAnalysisSource(projectId, analysisId, selectedRelativePath, nextStartLine, neededLines)
      .then((nextPage) => {
        if (requestId !== sourceRequestId.current) return;
        setSource((current) => {
          if (!current || current.relativePath !== nextPage.relativePath) return current;
          if (current.lines.length >= nextStartLine) return current;
          const merged = {
            ...nextPage,
            startLine: current.startLine,
            lines: [...current.lines, ...nextPage.lines],
          };
          cacheSource(nextPage.relativePath, merged);
          return merged;
        });
      })
      .finally(() => {
        if (requestId === sourceRequestId.current) setSourceLoadingMore(false);
      });
  }, [
    analysisId,
    cacheSource,
    citationTarget,
    projectId,
    selectedRelativePath,
    source,
    sourceLoadingMore,
  ]);

  const loadMoreSourceLines = useCallback(() => {
    if (!selectedRelativePath || !source || !source.hasMore || sourceLoadingMore) return;
    const requestId = sourceRequestId.current;
    const nextStartLine = source.lines.length + 1;
    setSourceLoadingMore(true);
    void getAnalysisSource(
      projectId,
      analysisId,
      selectedRelativePath,
      nextStartLine,
      SOURCE_PAGE_SIZE,
    )
      .then((nextPage) => {
        if (requestId !== sourceRequestId.current) return;
        setSource((current) => {
          if (!current || current.relativePath !== nextPage.relativePath) return current;
          if (current.lines.length >= nextStartLine) return current;
          const merged = {
            ...nextPage,
            startLine: current.startLine,
            lines: [...current.lines, ...nextPage.lines],
          };
          cacheSource(nextPage.relativePath, merged);
          return merged;
        });
      })
      .catch(() => {
        if (requestId === sourceRequestId.current) {
          setSourceError('More source lines could not be loaded.');
        }
      })
      .finally(() => {
        if (requestId === sourceRequestId.current) setSourceLoadingMore(false);
      });
  }, [analysisId, cacheSource, projectId, selectedRelativePath, source, sourceLoadingMore]);

  return {
    source,
    sourceLoading,
    sourceLoadingMore,
    sourceError,
    loadMoreSourceLines,
  };
}
