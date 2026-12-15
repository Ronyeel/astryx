import { Fragment, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useAiActivity, type AiActivityKind } from '@/lib/ai-activity';
import type { ScannedFile } from '@/lib/analysis';
import { searchAnalysisFiles } from '@/lib/analysis';
import { readErrorMessage } from '@/lib/format';
import {
  clearExplanationCache,
  describeMapFocus,
  explainCodebase,
  type GeminiExplanation,
  type GeminiMode,
  type MapFocusContext,
} from '@/lib/gemini';
import {
  clearGitHubAccessToken,
  handleGoogleAuthUrl,
  signInWithGitHub,
  signInWithGoogle,
  subscribeGoogleAuth,
  supabase,
} from '@/lib/supabase';
import { AIUsageIndicator } from '@/components/AIUsageIndicator';
import brandLogo from '@/assets/brand/astryx-logo.webp';

type AIWorkspaceProps = {
  projectId: string;
  analysisId: string;
  projectName?: string;
  mapSelectedPath?: string | null;
  mapFocus?: MapFocusContext | null;
  layout?: 'workspace' | 'compact';
  externalDraft?: { id: number; text: string; mode: GeminiMode } | null;
  onSelectCitation?: (path: string, line: number) => void;
};

type ChatMessage =
  | {
      id: string;
      role: 'user';
      text: string;
      mode: GeminiMode;
      selectedPath: string | null;
      contextLabel?: string | null;
    }
  | {
      id: string;
      role: 'assistant';
      answer: GeminiExplanation;
    }
  | {
      id: string;
      role: 'error';
      text: string;
      retryText: string;
      retryMode: GeminiMode;
    };

const MODE_OPTIONS: { id: GeminiMode; label: string }[] = [
  { id: 'architecture', label: 'Architecture' },
  { id: 'file', label: 'File' },
  { id: 'suggestions', label: 'Review' },
];

const threadStore = new Map<string, ChatMessage[]>();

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
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<GeminiMode>('architecture');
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
  const aiActivity = useAiActivity(projectId);

  const authTimeoutRef = useRef<number | null>(null);
  const questionInputRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const askRequestIdRef = useRef(0);
  const mapSelectedPathRef = useRef(mapSelectedPath);
  mapSelectedPathRef.current = mapSelectedPath;
  const mapFocusRef = useRef(mapFocus);
  mapFocusRef.current = mapFocus;

  function clearAuthTimeout() {
    if (authTimeoutRef.current !== null) {
      window.clearTimeout(authTimeoutRef.current);
      authTimeoutRef.current = null;
    }
  }

  useEffect(() => {
    askRequestIdRef.current += 1;
    const key = threadKey(projectId, analysisId);
    setMessages(threadStore.get(key) ?? []);
    const initialPath = mapFocusRef.current?.selectedPath ?? mapSelectedPathRef.current ?? null;
    setSelectedPath(initialPath);
    setSelectedFolder(mapFocusRef.current?.selectedFolder ?? null);
    setHighlightedEdge(mapFocusRef.current?.highlightedEdge ?? null);
    setFilePickerOpen(false);
    setFileQuery('');
    setFileResults([]);
    setFileError(null);
    setLoading(false);
    if (!initialPath) {
      setMode((current) => (current === 'file' ? 'architecture' : current));
    }
  }, [analysisId, projectId]);

  useEffect(() => {
    threadStore.set(threadKey(projectId, analysisId), messages);
  }, [analysisId, messages, projectId]);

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
      askRequestIdRef.current += 1;
      setLoading(false);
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
    if (overrideText === undefined) setQuestion('');
    setFilePickerOpen(false);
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
        setMessages((prev) => [
          ...prev,
          { id: `a-${Date.now()}-${requestId}`, role: 'assistant', answer: result },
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
        setLoading(false);
        questionInputRef.current?.focus();
      }
    }
  }

  function startNewChat() {
    askRequestIdRef.current += 1;
    setLoading(false);
    setMessages([]);
    setQuestion('');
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

  if (!session) {
    return (
      <div className={compact ? 'p-3' : 'mx-auto my-auto w-full max-w-md px-4 py-8'}>
        <section className="rounded-lg border border-border bg-card p-6">
          <div className="flex items-center gap-2.5">
            <img className="h-6 w-6 object-contain" src={brandLogo} alt="" />
            <h2 className="text-base font-semibold tracking-tight">Sign in to chat with ASTRYX</h2>
          </div>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Sign in with Google or GitHub to ask read-only questions grounded in your latest local
            scan. Source excerpts are sent only when you send a message.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              className="btn btn-primary"
              type="button"
              disabled={authBusy || authPending || !authReady || !supabase}
              onClick={() => void signIn('google')}
            >
              {authBusy
                ? 'Opening browser…'
                : authPending
                  ? 'Waiting for browser sign-in…'
                  : 'Continue with Google'}
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              disabled={authBusy || authPending || !authReady || !supabase}
              onClick={() => void signIn('github')}
            >
              Continue with GitHub
            </button>
            {authPending && (
              <button className="btn btn-ghost" type="button" onClick={cancelSignIn}>
                Cancel
              </button>
            )}
          </div>
          {authPending && (
            <details className="mt-4 border-t border-border pt-3">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                Browser did not return to ASTRYX? Paste the callback URL
              </summary>
              <div className="mt-2 flex gap-2">
                <input
                  className="input font-mono"
                  type="url"
                  value={manualCallbackUrl}
                  onChange={(event) => setManualCallbackUrl(event.target.value)}
                  placeholder="astryx://auth/callback?code=..."
                />
                <button
                  className="btn btn-secondary"
                  type="button"
                  disabled={!manualCallbackUrl.trim()}
                  onClick={() => void submitManualCallback()}
                >
                  Complete
                </button>
              </div>
            </details>
          )}
          {authError && (
            <p className="alert-error mt-4" role="alert">
              {authError}
            </p>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background">
      {/* Subtle chat topbar */}
      <header
        className={`flex shrink-0 items-center justify-between gap-2 border-b border-border ${compact ? 'px-2.5 py-2' : 'px-4 py-2.5 sm:px-6'}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <img className="h-4 w-4 shrink-0 object-contain" src={brandLogo} alt="" />
          {!compact && (
            <span className="truncate text-xs font-medium text-foreground">
              {projectName ? projectName : 'Architecture AI'}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {messages.length > 0 && (
            <button className="btn btn-sm btn-ghost" type="button" onClick={startNewChat}>
              New chat
            </button>
          )}
          <AIUsageIndicator userId={session.user.id} />
          {!compact && (
            <span className="hidden max-w-44 truncate text-[11px] text-muted-foreground md:inline">
              {session.user.email}
            </span>
          )}
          <button className="btn btn-sm btn-secondary" type="button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </header>

      {authError && (
        <p className="alert-error mx-3 mt-2 shrink-0" role="alert">
          {authError}
        </p>
      )}

      {/* Scrollable conversation thread */}
      <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div
          className={`mx-auto flex min-h-full w-full min-w-0 flex-col ${compact ? 'px-2.5 py-3' : 'max-w-3xl px-4 py-6 sm:px-6'}`}
        >
          {messages.length === 0 ? (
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
                  ? `Focused on ${activeFocus.label}`
                  : 'Ask anything about your codebase, dependencies, or structure.'}
              </p>
              <div
                className={`mt-5 grid w-full gap-2 ${compact ? 'grid-cols-1' : 'max-w-xl sm:grid-cols-2'}`}
              >
                {highlightedEdge ? (
                  <>
                    <StarterChip
                      title="Explain this dependency"
                      detail={`${highlightedEdge.fromPath.split('/').at(-1)} → ${highlightedEdge.toPath.split('/').at(-1)}`}
                      disabled={loading}
                      onClick={() =>
                        void sendMessage(
                          `Explain why ${highlightedEdge.fromPath} imports ${highlightedEdge.toPath} and what symbols cross this boundary.`,
                          'architecture',
                        )
                      }
                    />
                    <StarterChip
                      title="Check coupling risk"
                      detail="Is this link clean or tightly coupled?"
                      disabled={loading}
                      onClick={() =>
                        void sendMessage(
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
                        void sendMessage(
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
                        void sendMessage(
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
                        void sendMessage(
                          `Review ${selectedPath} and its immediate neighbors for concrete structural improvements.`,
                          'suggestions',
                        )
                      }
                    />
                    <StarterChip
                      title="Zoom out to whole repo"
                      detail="Clear file focus and map the full system"
                      disabled={loading}
                      onClick={clearFocusScope}
                    />
                  </>
                ) : selectedFolder ? (
                  <>
                    <StarterChip
                      title={`Explain ${selectedFolder}/`}
                      detail="Module responsibilities and internal flow"
                      disabled={loading}
                      onClick={() =>
                        void sendMessage(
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
                        void sendMessage(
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
                        void sendMessage(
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
                        void sendMessage(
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
                        void sendMessage(
                          'Review the architecture for potential structural improvements, using evidence and affected files.',
                          'suggestions',
                        )
                      }
                    />
                    <StarterChip
                      title="Focus a file to inspect"
                      detail="Use @ File below to pick any scanned file"
                      disabled={loading}
                      onClick={() => setFilePickerOpen(true)}
                    />
                  </>
                )}
              </div>
            </div>
          ) : (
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
                          onClick={() => void sendMessage(msg.retryText, msg.retryMode)}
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
                          <p className="text-[11px] font-medium text-muted-foreground">
                            Suggestions
                          </p>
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

                      <p className="font-mono text-[10px] text-muted-foreground/75">
                        {msg.answer.model}
                      </p>
                    </div>
                  </div>
                );
              })}

              {loading && (
                <div className="flex min-w-0 items-start gap-2.5" role="status" aria-live="polite">
                  <div className="relative mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border border-accent/40 bg-card">
                    <img className="h-3.5 w-3.5 object-contain" src={brandLogo} alt="" />
                    <span
                      className="ai-sonar-dot absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="ai-takeover-glow relative min-w-0 flex-1 overflow-hidden rounded-lg border border-border-strong bg-card px-3 py-2.5">
                    <span
                      className="ai-scan-track pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-border"
                      aria-hidden="true"
                    />
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-accent">
                        {activityBadge(aiActivity.current?.kind ?? 'graph')}
                      </span>
                      <span className="min-w-0 truncate text-xs font-medium text-foreground">
                        {aiActivity.current?.label ?? 'Inspecting codebase context…'}
                      </span>
                    </div>
                    {aiActivity.steps.length > 0 && (
                      <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
                        {aiActivity.steps.map((step, idx) => {
                          const isCurrent = idx === aiActivity.steps.length - 1;
                          return (
                            <li
                              key={step.id}
                              className={`flex min-w-0 items-center gap-2 text-[11px] ${
                                isCurrent ? 'text-foreground' : 'text-muted-foreground/75'
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  isCurrent ? 'ai-sonar-dot bg-accent' : 'bg-emerald-400/75'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 truncate font-mono">{step.label}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Bottom-docked chatbot composer */}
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
                  onClick={() => setFilePickerOpen(false)}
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
                onChange={(event) => setFileQuery(event.target.value)}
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
                            onClick={() => selectFile(file.relativePath)}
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
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                    aria-hidden="true"
                  />
                  <span className="truncate">{activeFocus.label}</span>
                  <button
                    type="button"
                    aria-label="Clear auto-detected focus"
                    onClick={clearFocusScope}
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
              rows={compact ? 2 : 2}
              className="max-h-40 min-h-[2.75rem] w-full resize-none bg-transparent px-2 py-1 text-sm leading-6 text-foreground outline-none placeholder:text-muted-foreground/65"
              maxLength={1_000}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void sendMessage();
                }
              }}
              placeholder="Ask anything about your codebase… (Enter to send)"
            />

            <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5 px-1 pt-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setFilePickerOpen((open) => !open)}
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
                      onClick={() => setMode(option.id)}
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
                onClick={() => void sendMessage()}
              >
                ↑
              </button>
            </div>
          </div>
        </div>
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

function activityBadge(kind: AiActivityKind): string {
  switch (kind) {
    case 'read':
      return 'Reading';
    case 'inspect':
      return 'Inspecting';
    case 'search':
      return 'Searching';
    case 'think':
      return 'Thinking';
    default:
      return 'Scanning';
  }
}

function readError(error: unknown): string {
  return readErrorMessage(error, 'The request could not be completed. Please try again.');
}
