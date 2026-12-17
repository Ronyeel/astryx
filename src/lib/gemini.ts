/**
 * Typed frontend adapter for the read-only Gemini explanation pipeline,
 * including an in-memory LRU cache and map-location context formatting.
 */
import { invoke } from '@tauri-apps/api/core';
import { publishAiActivity } from '@/lib/ai-activity';
import { getActiveProviderSummary } from '@/lib/ai-providers';
import { isDesktopRuntime } from '@/lib/tauri';
import {
  computeAiUsage,
  formatResetCountdown,
  recordAiUsage,
  type AiUsageQuota,
} from '@/lib/ai-usage';
import { supabase, supabasePublishableKey, supabaseUrl } from '@/lib/supabase';

export interface GeminiCitation {
  path: string;
  line: number;
  reason: string;
}

export interface GeminiSuggestion {
  title: string;
  reason: string;
  affectedFiles: string[];
}

export interface GeminiExplanation {
  explanation: string;
  suggestions: GeminiSuggestion[];
  citations: GeminiCitation[];
  model: string;
  usage?: AiUsageQuota;
}

export type GeminiMode = 'auto' | 'architecture' | 'file' | 'suggestions';

export type MapFocusContext = {
  selectedPath: string | null;
  selectedFolder: string | null;
  highlightedEdge: { fromPath: string; toPath: string; reExport: boolean } | null;
  viewMode: 'overview' | 'file' | 'folder';
};

export function describeMapFocus(focus: MapFocusContext | null | undefined): {
  label: string;
  summary: string | null;
} {
  if (!focus) return { label: 'Whole repository', summary: null };
  if (focus.highlightedEdge) {
    const fromName =
      focus.highlightedEdge.fromPath.split('/').at(-1) ?? focus.highlightedEdge.fromPath;
    const toName = focus.highlightedEdge.toPath.split('/').at(-1) ?? focus.highlightedEdge.toPath;
    const verb = focus.highlightedEdge.reExport ? 're-exporting' : 'importing';
    return {
      label: `${fromName} → ${toName}`,
      summary: `inspecting the dependency edge where ${focus.highlightedEdge.fromPath} is ${verb} ${focus.highlightedEdge.toPath}`,
    };
  }
  if (focus.selectedPath) {
    return {
      label: focus.selectedPath,
      summary:
        focus.viewMode === 'file'
          ? `focused on file ${focus.selectedPath} and its direct dependency neighborhood`
          : `inspecting file ${focus.selectedPath} in the architecture map`,
    };
  }
  if (focus.selectedFolder) {
    return {
      label: `${focus.selectedFolder}/`,
      summary: `inspecting module folder ${focus.selectedFolder}/ in the architecture map`,
    };
  }
  return { label: 'Whole repository', summary: null };
}

const MAX_CACHED_EXPLANATIONS = 12;
const explanationCache = new Map<string, GeminiExplanation>();

export function clearExplanationCache(): void {
  explanationCache.clear();
}

export async function cancelAiRequest(): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invoke<void>('cancel_ai_request');
}

export function getPersistedChatThread<T>(projectId: string): Promise<T[]> {
  return invoke<T[]>('get_chat_thread', { projectId });
}

export function savePersistedChatThread<T>(projectId: string, messages: T[]): Promise<void> {
  return invoke<void>('save_chat_thread', { projectId, messages });
}

export function clearPersistedChatThread(projectId: string): Promise<void> {
  return invoke<void>('clear_chat_thread', { projectId });
}

function cacheKey(
  request: {
    projectId: string;
    analysisId: string;
    selectedPath: string | null;
    selectedFolder?: string | null;
    focusSummary?: string | null;
    mode: GeminiMode;
    question: string;
  },
  providerId: string,
): string {
  return JSON.stringify([
    providerId,
    request.projectId,
    request.analysisId,
    request.selectedPath ?? '',
    request.selectedFolder ?? '',
    request.focusSummary ?? '',
    request.mode,
    request.question.trim(),
  ]);
}

function storeCachedExplanation(key: string, result: GeminiExplanation) {
  if (explanationCache.has(key)) explanationCache.delete(key);
  explanationCache.set(key, result);
  if (explanationCache.size > MAX_CACHED_EXPLANATIONS) {
    const oldest = explanationCache.keys().next().value;
    if (oldest !== undefined) explanationCache.delete(oldest);
  }
}

export async function explainCodebase(request: {
  projectId: string;
  analysisId: string;
  selectedPath: string | null;
  selectedFolder?: string | null;
  focusSummary?: string | null;
  mode: GeminiMode;
  question: string;
}): Promise<GeminiExplanation> {
  const activeProvider = getActiveProviderSummary();
  const key = cacheKey(request, activeProvider?.id ?? 'astryx-free-pool');
  const cached = explanationCache.get(key);
  if (cached) {
    // Refresh recency in LRU cache.
    storeCachedExplanation(key, cached);
    return cached;
  }

  if (activeProvider) {
    publishAiActivity({
      projectId: request.projectId,
      analysisId: request.analysisId,
      active: true,
      kind: request.selectedPath ? 'read' : 'graph',
      target: request.selectedPath ?? request.selectedFolder ?? null,
      lineStart: request.selectedPath ? 1 : null,
      lineEnd: request.selectedPath ? 160 : null,
      label: request.selectedPath
        ? `Scanning ${request.selectedPath}`
        : request.selectedFolder
          ? `Inspecting module ${request.selectedFolder}/`
          : 'Scanning project graph…',
    });

    try {
      const result = await invoke<GeminiExplanation>('explain_codebase', {
        request: {
          ...request,
          accessToken: '',
          supabaseUrl: '',
          supabasePublishableKey: '',
        },
      });
      storeCachedExplanation(key, result);
      return result;
    } finally {
      publishAiActivity({
        projectId: request.projectId,
        analysisId: request.analysisId,
        active: false,
        kind: 'done',
        target: null,
        label: 'Done',
      });
    }
  }

  if (!supabase) {
    throw new Error('Sign in with ASTRYX or configure your own AI API key first.');
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Sign in with Google or GitHub before asking AI.');

  const userId = data.session.user.id;
  const currentUsage = computeAiUsage(userId);
  if (currentUsage.isLimited) {
    const hit5h = currentUsage.window5h.remaining === 0;
    const resetText = formatResetCountdown(
      hit5h ? currentUsage.window5h.resetAtMs : currentUsage.weekly.resetAtMs,
    );
    throw new Error(
      hit5h
        ? `5-hour AI limit reached.${resetText ? ` ${resetText}.` : ''}`
        : `Weekly AI limit reached.${resetText ? ` ${resetText}.` : ''}`,
    );
  }

  const invokeRequest = (accessToken: string) =>
    invoke<GeminiExplanation>('explain_codebase', {
      request: {
        ...request,
        accessToken,
        supabaseUrl,
        supabasePublishableKey,
      },
    });

  let result: GeminiExplanation;
  publishAiActivity({
    projectId: request.projectId,
    analysisId: request.analysisId,
    active: true,
    kind: request.selectedPath ? 'read' : 'graph',
    target: request.selectedPath ?? request.selectedFolder ?? null,
    lineStart: request.selectedPath ? 1 : null,
    lineEnd: request.selectedPath ? 160 : null,
    label: request.selectedPath
      ? `Scanning ${request.selectedPath}`
      : request.selectedFolder
        ? `Inspecting module ${request.selectedFolder}/`
        : 'Scanning project graph…',
  });

  try {
    try {
      result = await invokeRequest(data.session.access_token);
    } catch (reason) {
      if (!isUnauthorized(reason)) throw reason;

      const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError) throw refreshError;
      if (!refreshed.session) {
        throw new Error('Your sign-in session expired and could not be refreshed. Sign in again.');
      }

      result = await invokeRequest(refreshed.session.access_token);
    }
  } finally {
    publishAiActivity({
      projectId: request.projectId,
      analysisId: request.analysisId,
      active: false,
      kind: 'done',
      target: null,
      label: 'Done',
    });
  }

  recordAiUsage(userId, result.usage);
  storeCachedExplanation(key, result);
  return result;
}

function isUnauthorized(reason: unknown): boolean {
  const message =
    reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  return message.includes('HTTP 401');
}
