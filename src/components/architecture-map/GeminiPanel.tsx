import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { AnalysisGraphNode } from '@/lib/analysis';
import { explainCodebase, type GeminiExplanation, type GeminiMode } from '@/lib/gemini';
import { listenForGoogleAuth, signInWithGoogle, supabase } from '@/lib/supabase';

export function GeminiPanel({
  projectId,
  analysisId,
  selected,
  onOpenCitation,
}: {
  projectId: string;
  analysisId: string;
  selected: AnalysisGraphNode | null;
  onOpenCitation: (path: string, line: number) => void;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<GeminiExplanation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    if (!supabase) {
      setAuthError('The ASTRYX AI service is not configured.');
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
    if (loading) return;
    setLoading(true);
    setError(null);
    setAnswer(null);
    const defaultQuestion =
      mode === 'file'
        ? `Explain ${selected?.relativePath ?? 'this file'} and how it connects to the rest of the project.`
        : mode === 'suggestions'
          ? 'Suggest a few small structural improvements, with evidence and affected files.'
          : 'Explain the project architecture and its main dependency paths in plain language.';
    try {
      const result = await explainCodebase({
        projectId,
        analysisId,
        selectedPath: mode === 'architecture' ? null : (selected?.relativePath ?? null),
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

  return (
    <section className="rounded-md border border-border bg-card p-3" aria-labelledby="gemini-title">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 id="gemini-title" className="text-sm font-semibold">
            Gemini explanations
          </h4>
          <p className="mt-1 text-xs text-muted-foreground">
            Optional. Sign in to request an explanation; code context is sent only on request.
          </p>
        </div>
        {session && (
          <button
            className="shrink-0 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-50"
            type="button"
            onClick={() => void signOut()}
          >
            Sign out
          </button>
        )}
      </div>

      {!session && (
        <div className="mt-3 space-y-2">
          <p className="text-xs leading-5 text-muted-foreground">
            Sign in with Google to use ASTRYX AI. No Gemini API key is needed in the app.
          </p>
          <button
            className="w-full rounded border border-border px-2 py-2 text-left text-xs hover:bg-background disabled:opacity-50"
            type="button"
            disabled={authBusy || !authReady || !supabase}
            onClick={() => void signIn()}
          >
            {authBusy ? 'Opening Google sign-in…' : 'Continue with Google'}
          </button>
        </div>
      )}

      {session && (
        <>
          <p className="mt-3 text-xs text-muted-foreground">
            Signed in{session.user.email ? ` as ${session.user.email}` : ' with Google'}.
          </p>
          <label
            className="mt-3 block text-xs font-medium text-muted-foreground"
            htmlFor="gemini-question"
          >
            Ask about the analyzed code
          </label>
          <textarea
            id="gemini-question"
            className="mt-1 min-h-16 w-full resize-y rounded border border-border bg-background px-2 py-2 text-xs leading-5 outline-none focus:border-sky-400"
            maxLength={1_000}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Optional question"
          />
          <div className="mt-2 grid grid-cols-1 gap-1.5">
            <button
              className="rounded border border-border px-2 py-2 text-left text-xs hover:bg-background disabled:opacity-50"
              type="button"
              disabled={loading}
              onClick={() => void ask('architecture')}
            >
              Explain project architecture
            </button>
            <button
              className="rounded border border-border px-2 py-2 text-left text-xs hover:bg-background disabled:opacity-50"
              type="button"
              disabled={loading || !selected}
              onClick={() => void ask('file')}
            >
              Explain selected file
            </button>
            <button
              className="rounded border border-border px-2 py-2 text-left text-xs hover:bg-background disabled:opacity-50"
              type="button"
              disabled={loading}
              onClick={() => void ask('suggestions')}
            >
              Suggest structural improvements
            </button>
          </div>
        </>
      )}

      {(authError || error) && (
        <p className="mt-2 text-xs leading-5 text-muted-foreground" role="status">
          {error ?? authError}
        </p>
      )}
      {loading && (
        <p className="mt-3 text-xs text-muted-foreground" role="status">
          Reviewing verified graph data and local source…
        </p>
      )}
      {answer && (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <p className="whitespace-pre-wrap text-sm leading-6">{answer.explanation}</p>
          {answer.suggestions.length > 0 && (
            <div>
              <h5 className="text-xs font-semibold text-muted-foreground">Possible next steps</h5>
              <ul className="mt-1 space-y-2">
                {answer.suggestions.map((suggestion, index) => (
                  <li
                    className="rounded border border-border p-2"
                    key={`${suggestion.title}:${index}`}
                  >
                    <p className="text-xs font-medium">{suggestion.title}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {suggestion.reason}
                    </p>
                    {suggestion.affectedFiles.length > 0 && (
                      <p className="mt-1 break-all font-mono text-[11px] text-sky-200">
                        {suggestion.affectedFiles.join(', ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h5 className="text-xs font-semibold text-muted-foreground">
              Evidence ({answer.citations.length})
            </h5>
            {answer.citations.length > 0 ? (
              <ul className="mt-1 space-y-1">
                {answer.citations.map((citation, index) => (
                  <li key={`${citation.path}:${citation.line}:${index}`}>
                    <button
                      className="w-full truncate rounded px-1.5 py-1 text-left font-mono text-xs text-sky-200 hover:bg-background"
                      type="button"
                      onClick={() => onOpenCitation(citation.path, citation.line)}
                      title={`${citation.path}:${citation.line} — ${citation.reason}`}
                    >
                      {citation.path}:{citation.line}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                The response did not provide citations that matched the supplied evidence.
              </p>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Suggestions are optional and never edit files.
          </p>
        </div>
      )}
    </section>
  );
}

function readError(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return 'The Gemini request could not be completed.';
}
