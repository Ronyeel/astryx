/**
 * Reactive store for live AI inspection telemetry (`ai://activity`).
 *
 * Tracks which folder, file, or symbol context ASTRYX AI is currently reading
 * so the Map canvas, Explorer tree, Inspector, and AI chat can animate smoothly
 * while staying at 0% idle CPU when no prompt is in flight.
 */
import { useEffect, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isDesktopRuntime } from '@/lib/tauri';

export type AiActivityKind = 'graph' | 'read' | 'search' | 'inspect' | 'think' | 'done';

export interface AiActivityEvent {
  projectId: string;
  analysisId: string;
  active: boolean;
  kind: AiActivityKind;
  target: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  label: string;
}

export interface AiActivityStep {
  id: number;
  kind: AiActivityKind;
  target: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  label: string;
}

export interface AiScanRange {
  startLine: number;
  endLine: number;
}

export interface AiActivityState {
  active: boolean;
  projectId: string | null;
  analysisId: string | null;
  current: AiActivityEvent | null;
  readingFile: string | null;
  readingRange: AiScanRange | null;
  steps: AiActivityStep[];
  visitedTargets: string[];
}

const EMPTY_STATE: AiActivityState = {
  active: false,
  projectId: null,
  analysisId: null,
  current: null,
  readingFile: null,
  readingRange: null,
  steps: [],
  visitedTargets: [],
};

let state: AiActivityState = EMPTY_STATE;
let stepCounter = 0;
let listenerInitialized = false;
let unlistenFn: UnlistenFn | null = null;
const listeners = new Set<(next: AiActivityState) => void>();

function notify() {
  for (const listener of listeners) {
    listener(state);
  }
}

export function publishAiActivity(event: AiActivityEvent): void {
  if (!event.active || event.kind === 'done') {
    state = EMPTY_STATE;
    notify();
    return;
  }

  const sameRun =
    state.active && state.projectId === event.projectId && state.analysisId === event.analysisId;

  const prevSteps = sameRun ? state.steps : [];
  const lastStep = prevSteps.at(-1);
  const steps =
    lastStep &&
    lastStep.kind === event.kind &&
    lastStep.target === event.target &&
    lastStep.label === event.label
      ? prevSteps
      : [
          ...prevSteps.slice(-19),
          {
            id: ++stepCounter,
            kind: event.kind,
            target: event.target,
            lineStart: event.lineStart ?? null,
            lineEnd: event.lineEnd ?? null,
            label: event.label,
          },
        ];

  const prevVisited = sameRun ? state.visitedTargets : [];
  const visitedTargets =
    event.target &&
    (event.kind === 'read' || event.kind === 'inspect' || event.kind === 'graph') &&
    !prevVisited.includes(event.target)
      ? [...prevVisited.slice(-11), event.target]
      : prevVisited;

  const isReadEvent = event.kind === 'read' && Boolean(event.target);
  const readingFile = isReadEvent ? event.target : sameRun ? state.readingFile : null;
  const readingRange: AiScanRange | null = isReadEvent
    ? {
        startLine: Math.max(1, event.lineStart ?? 1),
        endLine: Math.max(event.lineStart ?? 1, event.lineEnd ?? 120),
      }
    : sameRun
      ? state.readingRange
      : null;

  state = {
    active: true,
    projectId: event.projectId,
    analysisId: event.analysisId,
    current: event,
    readingFile,
    readingRange,
    steps,
    visitedTargets,
  };
  notify();
}

function ensureListening() {
  if (listenerInitialized || !isDesktopRuntime()) return;
  listenerInitialized = true;
  void listen<AiActivityEvent>('ai://activity', (event) => {
    publishAiActivity(event.payload);
  })
    .then((unlisten) => {
      unlistenFn = unlisten;
      if (listeners.size === 0 && unlistenFn) {
        unlistenFn();
        unlistenFn = null;
        listenerInitialized = false;
      }
    })
    .catch(() => {
      listenerInitialized = false;
    });
}

/**
 * Subscribes to live AI reading/inspection activity, optionally scoped to a project.
 */
export function useAiActivity(projectId?: string | null): AiActivityState {
  const [snapshot, setSnapshot] = useState<AiActivityState>(state);

  useEffect(() => {
    ensureListening();
    const listener = (next: AiActivityState) => {
      setSnapshot(next);
    };
    listeners.add(listener);
    setSnapshot(state);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && unlistenFn) {
        unlistenFn();
        unlistenFn = null;
        listenerInitialized = false;
      }
    };
  }, []);

  if (!snapshot.active) return EMPTY_STATE;
  if (projectId && snapshot.projectId && snapshot.projectId !== projectId) {
    return EMPTY_STATE;
  }
  return snapshot;
}
