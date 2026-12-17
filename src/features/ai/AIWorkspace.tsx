import { useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import brandLogo from '@/assets/brand/astryx-logo.webp';
import { KeyIcon, MinimizeIcon } from '@/components/ui/Icons';
import { publishAiActivity, useAiActivity, type AiActivityStep } from '@/lib/ai-activity';
import {
  getActiveProviderSummary,
  getCachedAiProvidersState,
  listAiProviders,
  subscribeAiProviders,
  type AiProvidersState,
} from '@/lib/ai-providers';
import type { ScannedFile } from '@/lib/analysis';
import { searchAnalysisFiles } from '@/lib/analysis';
import { readErrorMessage } from '@/lib/format';
import {
  cancelAiRequest,
  clearExplanationCache,
  clearPersistedChatThread,
  describeMapFocus,
  explainCodebase,
  getPersistedChatThread,
  savePersistedChatThread,
  type GeminiMode,
  type MapFocusContext,
} from '@/lib/gemini';
import { isDesktopRuntime } from '@/lib/tauri';
import {
  clearGitHubAccessToken,
  handleGoogleAuthUrl,
  signInWithGitHub,
  signInWithGoogle,
  subscribeGoogleAuth,
  supabase,
} from '@/lib/supabase';
import { AIProviderModal } from './AIProviderModal';
import { AISignInCard } from './AISignInCard';
import { AIUsageIndicator } from './AIUsageIndicator';
import { ChatComposer } from './ChatComposer';
import { ChatMessageList } from './ChatMessageList';
import type { ChatMessage } from './types';

type AIWorkspaceProps = {
  projectId: string;
  analysisId: string;
  projectName?: string;
  mapSelectedPath?: string | null;
  mapFocus?: MapFocusContext | null;
  layout?: 'workspace' | 'compact';
  externalDraft?: { id: number; text: string; mode: GeminiMode } | null;
  onExitFullscreen?: () => void;
  onSelectCitation?: (path: string, line: number) => void;
};

const threadStore = new Map<string, ChatMessage[]>();
const draftStore = new Map<string, { question: string; mode: GeminiMode }>();

function threadKey(projectId: string, analysisId: string): string {
  return `${projectId}:${analysisId}`;
}

export function AIWorkspace({
  projectId,
  analysisId,
  projectName,
  mapSelectedPath,
  mapFocus,
  layout = 'workspace',
  externalDraft,
  onExitFullscreen,
  onSelectCitation,
}: AIWorkspaceProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authPending, setAuthPending] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [manualCallbackUrl, setManualCallbackUrl] = useState('');

  const [messages, setMessages] = useState<ChatMessage[]>(
    () => threadStore.get(threadKey(projectId, analysisId)) ?? [],
  );
  const [question, setQuestion] = useState(
    () => draftStore.get(threadKey(projectId, analysisId))?.question ?? '',
  );
  const [mode, setMode] = useState<GeminiMode>(
    () => draftStore.get(threadKey(projectId, analysisId))?.mode ?? 'auto',
  );
  const [selectedPath, setSelectedPath] = useState<string | null>(
    mapFocus?.selectedPath ?? mapSelectedPath ?? null,
  );
  const [selectedFolder, setSelectedFolder] = useState<string | null>(
    mapFocus?.selectedFolder ?? null,
  );
  const [highlightedEdge, setHighlightedEdge] = useState<MapFocusContext['highlightedEdge']>(
    mapFocus?.highlightedEdge ?? null,
  );
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [fileQuery, setFileQuery] = useState('');
  const [fileResults, setFileResults] = useState<ScannedFile[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [loading, setLoading] = useState(false);
  const [providersState, setProvidersState] = useState<AiProvidersState>(getCachedAiProvidersState);
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const aiActivity = useAiActivity(projectId);

  const authTimeoutRef = useRef<number | null>(null);
  const questionInputRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const askRequestIdRef = useRef(0);
  const activeStepsRef = useRef<AiActivityStep[]>([]);
  const mapSelectedPathRef = useRef(mapSelectedPath);
  mapSelectedPathRef.current = mapSelectedPath;
  const mapFocusRef = useRef(mapFocus);
  mapFocusRef.current = mapFocus;

  useEffect(() => {
    if (loading && aiActivity.active && aiActivity.steps.length > 0) {
      activeStepsRef.current = aiActivity.steps;
    }
  }, [aiActivity.active, aiActivity.steps, loading]);

  function clearAuthTimeout() {
    if (authTimeoutRef.current !== null) {
      window.clearTimeout(authTimeoutRef.current);
      authTimeoutRef.current = null;
    }
  }

  const hydratedProjectRef = useRef<string | null>(null);

  useEffect(() => {
    askRequestIdRef.current += 1;
    const key = threadKey(projectId, analysisId);
    const cached = threadStore.get(key);
    setMessages(cached ?? []);
    const savedDraft = draftStore.get(key);
    setQuestion(savedDraft?.question ?? '');
    const initialPath = mapFocusRef.current?.selectedPath ?? mapSelectedPathRef.current ?? null;
    setSelectedPath(initialPath);
    setSelectedFolder(mapFocusRef.current?.selectedFolder ?? null);
    setHighlightedEdge(mapFocusRef.current?.highlightedEdge ?? null);
    setFilePickerOpen(false);
    setFileQuery('');
    setFileResults([]);
    setFileError(null);
    setLoading(false);
    setMode(savedDraft?.mode ?? 'auto');

    let active = true;
    hydratedProjectRef.current = null;
    if (isDesktopRuntime()) {
      void getPersistedChatThread<ChatMessage>(projectId)
        .then((persisted) => {
          if (!active) return;
          hydratedProjectRef.current = projectId;
          if (!cached && persisted.length > 0) {
            threadStore.set(key, persisted);
            setMessages(persisted);
          }
        })
        .catch(() => {
          if (active) hydratedProjectRef.current = projectId;
        });
    } else {
      hydratedProjectRef.current = projectId;
    }
    return () => {
      active = false;
    };
  }, [analysisId, projectId]);

  useEffect(() => {
    threadStore.set(threadKey(projectId, analysisId), messages);
    if (!isDesktopRuntime() || hydratedProjectRef.current !== projectId) return;
    const timer = window.setTimeout(() => {
      void savePersistedChatThread(projectId, messages).catch(() => undefined);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [analysisId, messages, projectId]);

  useEffect(() => {
    draftStore.set(threadKey(projectId, analysisId), { question, mode });
  }, [analysisId, mode, projectId, question]);

  useEffect(() => {
    if (mapFocus) {
      setSelectedPath(mapFocus.selectedPath);
      setSelectedFolder(mapFocus.selectedFolder);
      setHighlightedEdge(mapFocus.highlightedEdge);
      if (!mapFocus.selectedPath) {
        setMode((current) => (current === 'file' ? 'architecture' : current));
      }
      return;
    }
    if (mapSelectedPath !== undefined) {
      setSelectedPath(mapSelectedPath);
      if (!mapSelectedPath) {
        setMode((current) => (current === 'file' ? 'architecture' : current));
      }
    }
  }, [mapFocus, mapSelectedPath]);

  useEffect(() => {
    const unsubscribe = subscribeAiProviders(setProvidersState);
    void listAiProviders().catch(() => undefined);
    return unsubscribe;
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, loading, aiActivity.steps.length]);

  useEffect(() => {
    if (!externalDraft) return;
    setQuestion(externalDraft.text);
    setMode(externalDraft.mode);
    window.requestAnimationFrame(() => {
      questionInputRef.current?.focus();
    });
  }, [externalDraft]);

  useEffect(() => {
    let mounted = true;
    if (!supabase) {
      setAuthError('AI sign-in is unavailable in this build.');
      setAuthReady(true);
      return;
    }

    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      setAuthError(null);
      if (nextSession) {
        setAuthPending(false);
        setManualCallbackUrl('');
        clearAuthTimeout();
      }
    });
    const unsubscribeAuth = subscribeGoogleAuth(
      (nextSession) => {
        if (!mounted) return;
        setSession(nextSession);
        setAuthError(null);
        setAuthPending(false);
        setManualCallbackUrl('');
        clearAuthTimeout();
      },
      (message) => {
        if (!mounted) return;
        setAuthPending(false);
        clearAuthTimeout();
        setAuthError(message);
      },
    );
    void supabase.auth
      .getSession()
      .then(({ data: sessionData, error: sessionError }) => {
        if (!mounted) return;
        if (sessionError) setAuthError(sessionError.message);
        setSession(sessionData.session);
      })
      .catch((reason: unknown) => {
        if (mounted) setAuthError(readError(reason));
      })
      .finally(() => {
        if (mounted) setAuthReady(true);
      });

    return () => {
      mounted = false;
      clearAuthTimeout();
      data.subscription.unsubscribe();
      unsubscribeAuth();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const query = fileQuery.trim();
    setFileError(null);
    if (!query) {
      setFileResults([]);
      setSearchingFiles(false);
      return () => {
        active = false;
      };
    }

    setSearchingFiles(true);
    const timeout = window.setTimeout(() => {
      void searchAnalysisFiles(projectId, analysisId, query)
        .then((files) => {
          if (active) setFileResults(files);
        })
        .catch((reason: unknown) => {
          if (active) setFileError(readError(reason));
        })
        .finally(() => {
          if (active) setSearchingFiles(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [analysisId, fileQuery, projectId]);

  async function signIn(provider: 'google' | 'github') {
    if (authBusy || authPending) return;
    setAuthBusy(true);
    setAuthPending(true);
    setAuthError(null);
    authTimeoutRef.current = window.setTimeout(() => {
      authTimeoutRef.current = null;
      setAuthPending(false);
      setAuthError('Sign-in did not finish. Close the browser flow and try again.');
    }, 120_000);
    try {
      if (provider === 'github') {
        await signInWithGitHub(true);
      } else {
        await signInWithGoogle();
      }
    } catch (reason) {
      clearAuthTimeout();
      setAuthPending(false);
      setAuthError(readError(reason));
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    if (!supabase) return;
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      clearGitHubAccessToken();
      clearExplanationCache();
      threadStore.clear();
      draftStore.clear();
      askRequestIdRef.current += 1;
      activeStepsRef.current = [];
      setLoading(false);
      void cancelAiRequest().catch(() => undefined);
      setMessages([]);
    } catch (reason) {
      setAuthError(readError(reason));
    }
  }

  function cancelSignIn() {
    clearAuthTimeout();
    setAuthPending(false);
    setManualCallbackUrl('');
    setAuthError(null);
  }

  async function submitManualCallback() {
    const trimmed = manualCallbackUrl.trim();
    if (!trimmed) return;
    setAuthError(null);
    try {
      const handled = await handleGoogleAuthUrl(trimmed);
      if (!handled) {
        setAuthError('Paste the full astryx://auth/callback?... URL from your browser.');
      }
    } catch (reason) {
      setAuthError(readError(reason));
    }
  }

  async function sendMessage(overrideText?: string, overrideMode?: GeminiMode) {
    const effectiveMode = overrideMode ?? mode;
    if (loading || (effectiveMode === 'file' && !selectedPath)) return;

    const effectiveFocus: MapFocusContext = {
      selectedPath,
      selectedFolder,
      highlightedEdge,
      viewMode: selectedFolder ? 'folder' : selectedPath ? 'file' : 'overview',
    };
    const { label: contextLabel, summary: focusSummary } = describeMapFocus(effectiveFocus);

    const rawText = (overrideText ?? question).trim();
    const defaultQuestion = highlightedEdge
      ? `Explain why ${highlightedEdge.fromPath} depends on ${highlightedEdge.toPath} and how tightly coupled they are.`
      : effectiveMode === 'file'
        ? `Explain ${selectedPath} and how it connects to the rest of the project.`
        : effectiveMode === 'suggestions'
          ? selectedFolder
            ? `Review module ${selectedFolder}/ for structural improvements, with evidence and affected files.`
            : 'Review the architecture for structural improvements, with evidence and affected files.'
          : selectedPath
            ? `Explain the architecture around ${selectedPath} and how its nearby files connect.`
            : selectedFolder
              ? `Explain the architecture of ${selectedFolder}/ and how it connects to the rest of the project.`
              : 'Explain the project architecture and its main dependency paths.';
    const promptText = rawText || defaultQuestion;

    const requestId = ++askRequestIdRef.current;
    const userMessage: ChatMessage = {
      id: `u-${Date.now()}-${requestId}`,
      role: 'user',
      text: promptText,
      mode: effectiveMode,
      selectedPath,
      contextLabel: focusSummary ? contextLabel : null,
    };

    setMessages((prev) => [...prev, userMessage]);
    if (overrideText === undefined) {
      setQuestion('');
      setMode('auto');
    }
    setFilePickerOpen(false);
    activeStepsRef.current = [];
    setLoading(true);

    try {
      const result = await explainCodebase({
        projectId,
        analysisId,
        selectedPath,
        selectedFolder,
        focusSummary,
        mode: effectiveMode,
        question: promptText,
      });
      if (requestId === askRequestIdRef.current) {
        const analyzedSteps =
          activeStepsRef.current.length > 0 ? [...activeStepsRef.current] : undefined;
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}-${requestId}`,
            role: 'assistant',
            answer: result,
            analyzedSteps,
          },
        ]);
      }
    } catch (reason) {
      if (requestId === askRequestIdRef.current) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}-${requestId}`,
            role: 'error',
            text: readError(reason),
            retryText: promptText,
            retryMode: effectiveMode,
          },
        ]);
      }
    } finally {
      if (requestId === askRequestIdRef.current) {
        activeStepsRef.current = [];
        setLoading(false);
        questionInputRef.current?.focus();
      }
    }
  }

  function stopRequest() {
    if (!loading) return;
    askRequestIdRef.current += 1;
    activeStepsRef.current = [];
    setLoading(false);
    publishAiActivity({
      projectId,
      analysisId,
      active: false,
      kind: 'done',
      target: null,
      label: 'Stopped',
    });
    void cancelAiRequest().catch(() => undefined);
    questionInputRef.current?.focus();
  }

  function startNewChat() {
    if (loading) {
      void cancelAiRequest().catch(() => undefined);
    }
    askRequestIdRef.current += 1;
    activeStepsRef.current = [];
    setLoading(false);
    setMessages([]);
    setQuestion('');
    if (isDesktopRuntime()) {
      void clearPersistedChatThread(projectId).catch(() => undefined);
    }
    questionInputRef.current?.focus();
  }

  function selectFile(path: string | null) {
    setSelectedPath(path);
    setSelectedFolder(null);
    setHighlightedEdge(null);
    setFileQuery('');
    setFilePickerOpen(false);
    if (!path) {
      setMode((current) => (current === 'file' ? 'architecture' : current));
    }
  }

  function clearFocusScope() {
    setSelectedPath(null);
    setSelectedFolder(null);
    setHighlightedEdge(null);
    setMode((current) => (current === 'file' ? 'architecture' : current));
  }

  const activeFocus = describeMapFocus({
    selectedPath,
    selectedFolder,
    highlightedEdge,
    viewMode: selectedFolder ? 'folder' : selectedPath ? 'file' : 'overview',
  });
  const hasScopedFocus = Boolean(activeFocus.summary);

  const compact = layout === 'compact';
  const fileSearchId = compact ? 'ai-file-search-compact' : 'ai-file-search-workspace';
  const activeByokProvider = getActiveProviderSummary(providersState);

  if (!session && !activeByokProvider) {
    return (
      <>
        <AISignInCard
          compact={compact}
          authBusy={authBusy}
          authPending={authPending}
          authReady={authReady}
          authEnabled={Boolean(supabase)}
          authError={authError}
          manualCallbackUrl={manualCallbackUrl}
          onManualCallbackUrlChange={setManualCallbackUrl}
          onSignIn={(provider) => void signIn(provider)}
          onCancelSignIn={cancelSignIn}
          onSubmitManualCallback={() => void submitManualCallback()}
          onOpenApiKeys={() => setProviderModalOpen(true)}
        />
        <AIProviderModal
          open={providerModalOpen}
          state={providersState}
          hasSignedInSession={Boolean(session)}
          onClose={() => setProviderModalOpen(false)}
        />
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
      <header
        className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border ${compact ? 'px-2.5 py-2' : 'px-4 py-2.5 sm:px-6'}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <img className="h-4 w-4 shrink-0 object-contain" src={brandLogo} alt="" />
          {!compact && (
            <span className="truncate text-xs font-medium text-foreground">
              {projectName ? projectName : 'Architecture AI'}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          {messages.length > 0 && (
            <button className="btn btn-sm btn-ghost" type="button" onClick={startNewChat}>
              New chat
            </button>
          )}
          <button
            className={`btn btn-sm btn-secondary inline-flex items-center gap-1.5 ${compact ? 'max-w-28' : 'max-w-36'}`}
            type="button"
            onClick={() => setProviderModalOpen(true)}
            title={
              activeByokProvider
                ? `${activeByokProvider.label} (${activeByokProvider.model})`
                : 'Configure your own Gemini, ChatGPT, Claude, or custom API key'
            }
          >
            <KeyIcon className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {activeByokProvider ? activeByokProvider.label : 'API keys'}
            </span>
          </button>
          {!activeByokProvider && session && <AIUsageIndicator userId={session.user.id} />}
          {!compact && session && (
            <span className="hidden max-w-44 truncate text-[11px] text-muted-foreground md:inline">
              {session.user.email}
            </span>
          )}
          {session && (
            <button
              className="btn btn-sm btn-secondary"
              type="button"
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          )}
          {!compact && onExitFullscreen && (
            <button
              type="button"
              onClick={onExitFullscreen}
              aria-label="Return to map view"
              title="Back to map"
              className="btn-icon"
            >
              <MinimizeIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {authError && (
        <p className="alert-error mx-3 mt-2 shrink-0" role="alert">
          {authError}
        </p>
      )}

      <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div
          className={`mx-auto flex min-h-full w-full min-w-0 flex-col ${compact ? 'px-2.5 py-3' : 'max-w-3xl px-4 py-6 sm:px-6'}`}
        >
          {messages.length === 0 ? (
            <EmptyStarterPrompts
              compact={compact}
              loading={loading}
              projectName={projectName}
              selectedPath={selectedPath}
              selectedFolder={selectedFolder}
              highlightedEdge={highlightedEdge}
              hasScopedFocus={hasScopedFocus}
              focusLabel={activeFocus.label}
              onSend={(text, promptMode) => void sendMessage(text, promptMode)}
              onClearFocusScope={clearFocusScope}
              onOpenFilePicker={() => setFilePickerOpen(true)}
            />
          ) : (
            <ChatMessageList
              messages={messages}
              compact={compact}
              loading={loading}
              aiActivity={aiActivity}
              messagesEndRef={messagesEndRef}
              onRetry={(text, retryMode) => void sendMessage(text, retryMode)}
              onSelectCitation={onSelectCitation}
            />
          )}
        </div>
      </div>

      <ChatComposer
        compact={compact}
        loading={loading}
        question={question}
        selectedPath={selectedPath}
        hasScopedFocus={hasScopedFocus}
        focusLabel={activeFocus.label}
        filePickerOpen={filePickerOpen}
        fileSearchId={fileSearchId}
        fileQuery={fileQuery}
        fileResults={fileResults}
        fileError={fileError}
        searchingFiles={searchingFiles}
        questionInputRef={questionInputRef}
        onQuestionChange={setQuestion}
        onToggleFilePicker={() => setFilePickerOpen((open) => !open)}
        onCloseFilePicker={() => setFilePickerOpen(false)}
        onFileQueryChange={setFileQuery}
        onSelectFile={selectFile}
        onClearFocusScope={clearFocusScope}
        onSend={() => void sendMessage()}
        onStop={stopRequest}
      />

      <AIProviderModal
        open={providerModalOpen}
        state={providersState}
        hasSignedInSession={Boolean(session)}
        onClose={() => setProviderModalOpen(false)}
      />
    </div>
  );
}

function EmptyStarterPrompts({
  compact,
  loading,
  projectName,
  selectedPath,
  selectedFolder,
  highlightedEdge,
  hasScopedFocus,
  focusLabel,
  onSend,
  onClearFocusScope,
  onOpenFilePicker,
}: {
  compact: boolean;
  loading: boolean;
  projectName?: string;
  selectedPath: string | null;
  selectedFolder: string | null;
  highlightedEdge: MapFocusContext['highlightedEdge'];
  hasScopedFocus: boolean;
  focusLabel: string;
  onSend: (text: string, mode: GeminiMode) => void;
  onClearFocusScope: () => void;
  onOpenFilePicker: () => void;
}) {
  return (
    <div className="my-auto flex flex-col items-center py-6 text-center">
      <img className="h-9 w-9 object-contain opacity-90" src={brandLogo} alt="" />
      <h2 className="mt-3 text-base font-semibold tracking-tight text-foreground">
        {highlightedEdge
          ? 'Ask about this dependency'
          : selectedPath
            ? `Ask about ${selectedPath.split('/').at(-1)}`
            : selectedFolder
              ? `Ask about ${selectedFolder}/`
              : projectName
                ? `Ask about ${projectName}`
                : 'Ask about this codebase'}
      </h2>
      <p className="mt-1 max-w-md text-xs leading-5 text-muted-foreground">
        {hasScopedFocus
          ? `Focused on ${focusLabel}`
          : 'Ask anything about your codebase, dependencies, or structure.'}
      </p>
      <div
        className={`mt-5 grid w-full gap-2 ${compact ? 'grid-cols-1' : 'max-w-xl sm:grid-cols-2'}`}
      >
        {highlightedEdge ? (
          <>
            <StarterChip
              title="Explain this connection"
              detail={`${highlightedEdge.fromPath.split('/').at(-1)} → ${highlightedEdge.toPath.split('/').at(-1)}`}
              disabled={loading}
              onClick={() =>
                onSend(
                  `Explain why ${highlightedEdge.fromPath} imports ${highlightedEdge.toPath} and what crosses this boundary.`,
                  'architecture',
                )
              }
            />
            <StarterChip
              title="Review this connection"
              detail="Check if these files are too tightly coupled"
              disabled={loading}
              onClick={() =>
                onSend(
                  `Assess coupling between ${highlightedEdge.fromPath} and ${highlightedEdge.toPath} and suggest any cleaner boundary.`,
                  'suggestions',
                )
              }
            />
          </>
        ) : selectedPath ? (
          <>
            <StarterChip
              title="Explain this file"
              detail={selectedPath}
              disabled={loading}
              onClick={() =>
                onSend(
                  `Explain ${selectedPath}: its responsibility, key exports, and how it fits in the architecture.`,
                  'file',
                )
              }
            />
            <StarterChip
              title="Trace callers & dependencies"
              detail="Who uses this file and what it relies on"
              disabled={loading}
              onClick={() =>
                onSend(
                  `Trace what imports ${selectedPath} and what it depends on, highlighting any critical paths.`,
                  'architecture',
                )
              }
            />
            <StarterChip
              title="Review this area"
              detail="Coupling, complexity, or refactor ideas"
              disabled={loading}
              onClick={() =>
                onSend(
                  `Review ${selectedPath} and its immediate neighbors for concrete structural improvements.`,
                  'suggestions',
                )
              }
            />
            <StarterChip
              title="Zoom out to whole repo"
              detail="Clear file focus and map the full system"
              disabled={loading}
              onClick={onClearFocusScope}
            />
          </>
        ) : selectedFolder ? (
          <>
            <StarterChip
              title={`Explain ${selectedFolder}/`}
              detail="Module responsibilities and internal flow"
              disabled={loading}
              onClick={() =>
                onSend(
                  `Explain the architecture of ${selectedFolder}/: its key files and how it connects to the rest of the repo.`,
                  'architecture',
                )
              }
            />
            <StarterChip
              title="Review this module"
              detail="Coupling, hotspots, and boundaries"
              disabled={loading}
              onClick={() =>
                onSend(
                  `Review ${selectedFolder}/ for structural improvements, coupling issues, or simplification opportunities.`,
                  'suggestions',
                )
              }
            />
          </>
        ) : (
          <>
            <StarterChip
              title="Map major components"
              detail="Key modules and how they connect"
              disabled={loading}
              onClick={() =>
                onSend(
                  'Explain the main architectural areas and how their dependencies connect.',
                  'architecture',
                )
              }
            />
            <StarterChip
              title="Trace a dependency path"
              detail="Follow how core files import each other"
              disabled={loading}
              onClick={() =>
                onSend(
                  'Trace an important dependency path and explain the role of each file.',
                  'architecture',
                )
              }
            />
            <StarterChip
              title="Review structural risks"
              detail="Cycles, hotspots, and tight coupling"
              disabled={loading}
              onClick={() =>
                onSend(
                  'Review the architecture for potential structural improvements, using evidence and affected files.',
                  'suggestions',
                )
              }
            />
            <StarterChip
              title="Focus a file to inspect"
              detail="Use @ File below to pick any scanned file"
              disabled={loading}
              onClick={onOpenFilePicker}
            />
          </>
        )}
      </div>
    </div>
  );
}

function StarterChip({
  title,
  detail,
  disabled,
  onClick,
}: {
  title: string;
  detail: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className="rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-card-subtle disabled:opacity-40"
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      <span className="block text-xs font-medium text-foreground">{title}</span>
      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{detail}</span>
    </button>
  );
}

function readError(error: unknown): string {
  return readErrorMessage(error, 'The request could not be completed. Please try again.');
}
