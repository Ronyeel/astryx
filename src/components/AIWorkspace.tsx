import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { ScannedFile } from '@/lib/analysis';
import { searchAnalysisFiles } from '@/lib/analysis';
import { explainCodebase, type GeminiExplanation, type GeminiMode } from '@/lib/gemini';
import { listenForGoogleAuth, signInWithGoogle, supabase } from '@/lib/supabase';
import brandLogo from '@/assets/brand/astryx-logo.webp';

export function AIWorkspace({
  projectId,
  analysisId,
  mapSelectedPath,
}: {
  projectId: string;
  analysisId: string;
  mapSelectedPath?: string | null;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [fileQuery, setFileQuery] = useState('');
  const [fileResults, setFileResults] = useState<ScannedFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<GeminiExplanation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mapSelectedPath !== undefined) {
      setSelectedPath(mapSelectedPath);
      setAnswer(null);
      setError(null);
    }
  }, [mapSelectedPath]);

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
    });
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const stopListening = await listenForGoogleAuth((message) => {
          if (mounted) setAuthError(message);
        });
        if (!mounted) {
          stopListening();
          return;
        }
        unlisten = stopListening;

        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (!mounted) return;
        if (sessionError) setAuthError(sessionError.message);
        setSession(sessionData.session);
      } catch (reason) {
        if (mounted) setAuthError(readError(reason));
      } finally {
        if (mounted) setAuthReady(true);
      }
    })();

    return () => {
      mounted = false;
      data.subscription.unsubscribe();
      unlisten?.();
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
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [analysisId, fileQuery, projectId]);

  async function signIn() {
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (reason) {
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
      setAnswer(null);
    } catch (reason) {
      setAuthError(readError(reason));
    }
  }

  async function ask(mode: GeminiMode) {
    if (loading || (mode === 'file' && !selectedPath)) return;
    setLoading(true);
    setError(null);
    setAnswer(null);
    const defaultQuestion =
      mode === 'file'
        ? `Explain ${selectedPath} and how it connects to the rest of the project.`
        : mode === 'suggestions'
          ? 'Suggest a few small structural improvements, with evidence and affected files.'
          : selectedPath
            ? `Explain the architecture around ${selectedPath} and how its nearby files connect.`
            : 'Explain the project architecture and its main dependency paths in plain language.';
    try {
      const result = await explainCodebase({
        projectId,
        analysisId,
        selectedPath,
        mode,
        question: question.trim() || defaultQuestion,
      });
      setAnswer(result);
    } catch (reason) {
      setError(readError(reason));
    } finally {
      setLoading(false);
    }
  }

  if (!session) {
    return (
      <div className="mx-auto mt-12 max-w-md">
        <section className="rounded-xl border border-border bg-card p-7 text-center sm:p-9">
          <img className="mx-auto h-12 w-12 object-contain" src={brandLogo} alt="" />
          <h2 className="mt-4 text-xl font-semibold">Sign in to ASTRYX</h2>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Continue with Google to get AI-powered help with your codebase. No API key is needed.
          </p>
          <button
            className="mt-6 w-full rounded-md bg-sky-500 px-4 py-3 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            type="button"
            disabled={authBusy || !authReady || !supabase}
            onClick={() => void signIn()}
          >
            {authBusy ? 'Opening Google sign-in…' : 'Continue with Google'}
          </button>
          {authError && (
            <p className="mt-4 text-sm text-rose-300" role="alert">
              {authError}
            </p>
          )}
          <p className="mt-5 text-xs leading-5 text-muted-foreground">
            Your files stay on this device unless you ask AI to analyze them.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-6 max-w-5xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">AI assistant</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Ask about your latest scan. AI only sees context when you request an answer.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {session.user.email}
          </span>
          <button
            className="rounded border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-card hover:text-foreground"
            type="button"
            onClick={() => void signOut()}
          >
            Sign out
          </button>
        </div>
      </header>

      <section className="rounded-lg border border-border bg-background p-5 sm:p-6">
        <label className="block text-sm font-medium" htmlFor="ai-file-search">
          File <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <input
          id="ai-file-search"
          className="mt-2 w-full rounded-md border border-border bg-card px-3 py-2.5 text-sm outline-none focus:border-sky-400"
          value={fileQuery}
          onChange={(event) => setFileQuery(event.target.value)}
          placeholder="Search files in this scan"
          type="search"
        />
        {selectedPath && (
          <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
            <span className="min-w-0 truncate font-mono text-xs">
              {selectedPath}
              {selectedPath === mapSelectedPath && (
                <span className="ml-2 font-sans text-muted-foreground">Map selection</span>
              )}
            </span>
            <button
              className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
              type="button"
              onClick={() => setSelectedPath(null)}
            >
              Clear
            </button>
          </div>
        )}
        {fileQuery.trim() && (
          <div className="mt-2 max-h-40 overflow-auto rounded-md border border-border">
            {searchingFiles ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">Searching…</p>
            ) : fileResults.length > 0 ? (
              <ul className="divide-y divide-border">
                {fileResults.slice(0, 10).map((file) => (
                  <li key={file.relativePath}>
                    <button
                      className="w-full truncate px-3 py-2 text-left font-mono text-xs hover:bg-card"
                      type="button"
                      onClick={() => {
                        setSelectedPath(file.relativePath);
                        setFileQuery('');
                      }}
                    >
                      {file.relativePath}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {fileError ?? 'No matching files.'}
              </p>
            )}
          </div>
        )}
        {fileError && !fileQuery.trim() && (
          <p className="mt-2 text-xs text-rose-300" role="status">
            {fileError}
          </p>
        )}

        <label className="mt-5 block text-sm font-medium" htmlFor="ai-question">
          Question <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="ai-question"
          className="mt-2 min-h-24 w-full resize-y rounded-md border border-border bg-card px-3 py-2.5 text-sm leading-6 outline-none focus:border-sky-400"
          maxLength={1_000}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Ask a question about this project"
        />
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            className="rounded-md bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            type="button"
            disabled={loading}
            onClick={() => void ask('architecture')}
          >
            {loading ? 'Thinking…' : 'Explain architecture'}
          </button>
          <button
            className="rounded-md border border-border px-4 py-2.5 text-sm hover:bg-card disabled:cursor-not-allowed disabled:opacity-50"
            type="button"
            disabled={loading || !selectedPath}
            onClick={() => void ask('file')}
          >
            Explain file
          </button>
          <button
            className="rounded-md border border-border px-4 py-2.5 text-sm hover:bg-card disabled:cursor-not-allowed disabled:opacity-50"
            type="button"
            disabled={loading}
            onClick={() => void ask('suggestions')}
          >
            Suggest improvements
          </button>
        </div>
        {error && (
          <p
            className="mt-4 rounded-md border border-rose-900/60 bg-rose-950/20 px-3 py-2 text-sm text-rose-200"
            role="alert"
          >
            {error}
          </p>
        )}
      </section>

      {answer && (
        <section
          className="rounded-lg border border-border bg-card p-5 sm:p-6"
          aria-labelledby="ai-answer-heading"
          aria-live="polite"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="ai-answer-heading" className="text-lg font-semibold">
              Answer
            </h3>
            <span className="text-xs text-muted-foreground">{answer.model}</span>
          </div>
          <p className="mt-4 whitespace-pre-wrap text-sm leading-6">{answer.explanation}</p>
          {answer.suggestions.length > 0 && (
            <div className="mt-5">
              <h4 className="text-sm font-semibold">Suggestions</h4>
              <ul className="mt-2 grid gap-2 md:grid-cols-2">
                {answer.suggestions.map((suggestion, index) => (
                  <li
                    className="rounded-md border border-border p-3"
                    key={`${suggestion.title}:${index}`}
                  >
                    <p className="text-sm font-medium">{suggestion.title}</p>
                    <p className="mt-1 text-sm leading-5 text-muted-foreground">
                      {suggestion.reason}
                    </p>
                    {suggestion.affectedFiles.length > 0 && (
                      <p className="mt-2 break-all font-mono text-xs text-sky-200">
                        {suggestion.affectedFiles.join(', ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {answer.citations.length > 0 && (
            <div className="mt-5 border-t border-border pt-4">
              <h4 className="text-sm font-semibold">Evidence</h4>
              <ul className="mt-2 grid gap-2 md:grid-cols-2">
                {answer.citations.map((citation, index) => (
                  <li
                    className="rounded-md border border-border px-3 py-2"
                    key={`${citation.path}:${citation.line}:${index}`}
                  >
                    <p className="font-mono text-xs text-sky-200">
                      {citation.path}:{citation.line}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {citation.reason}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function readError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return 'The request could not be completed. Please try again.';
}
