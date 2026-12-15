/**
 * Modal dialog for importing repositories from GitHub — either by pasting any
 * public GitHub HTTPS URL or by linking a GitHub account via Supabase OAuth.
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { CloseIcon } from '@/components/architecture-map/Icons';
import { readErrorMessage } from '@/lib/format';
import { importGitHubRepo, listGitHubRepos, type GitHubRepo } from '@/lib/github';
import type { Project } from '@/lib/projects';
import {
  clearGitHubAccessToken,
  getGitHubAccessToken,
  signInWithGitHub,
  subscribeGoogleAuth,
  supabase,
} from '@/lib/supabase';

export function GitHubImportModal({
  open,
  busy,
  onClose,
  onImported,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onImported: (project: Project) => void;
}) {
  const [repoUrl, setRepoUrl] = useState('');
  const [includePrivate, setIncludePrivate] = useState(false);
  const [token, setToken] = useState<string | null>(() => getGitHubAccessToken());
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [filter, setFilter] = useState('');
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [authPending, setAuthPending] = useState(false);
  const [importingUrl, setImportingUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !importingUrl) onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [importingUrl, onClose, open]);

  useEffect(() => {
    if (!open) return;
    setToken(getGitHubAccessToken());
    const unsubscribe = subscribeGoogleAuth(
      () => {
        const nextToken = getGitHubAccessToken();
        setAuthPending(false);
        if (nextToken) {
          setToken(nextToken);
          setError(null);
        }
      },
      (message) => {
        setAuthPending(false);
        setError(message);
      },
    );
    return unsubscribe;
  }, [open]);

  useEffect(() => {
    if (!open || !token) {
      setRepos([]);
      return;
    }
    let active = true;
    setLoadingRepos(true);
    setError(null);
    void listGitHubRepos(token)
      .then((list) => {
        if (active) setRepos(list);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        const message = readErrorMessage(reason, 'Could not load GitHub repositories.');
        setError(message);
        if (message.includes('expired')) {
          clearGitHubAccessToken();
          setToken(null);
        }
      })
      .finally(() => {
        if (active) setLoadingRepos(false);
      });
    return () => {
      active = false;
    };
  }, [open, token]);

  const filteredRepos = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return repos;
    return repos.filter(
      (repo) =>
        repo.fullName.toLowerCase().includes(term) ||
        (repo.description?.toLowerCase().includes(term) ?? false) ||
        (repo.language?.toLowerCase().includes(term) ?? false),
    );
  }, [filter, repos]);

  if (!open) return null;

  async function handleConnectGitHub() {
    if (authPending) return;
    setError(null);
    setAuthPending(true);
    try {
      await signInWithGitHub(includePrivate);
    } catch (reason) {
      setAuthPending(false);
      setError(readErrorMessage(reason, 'Could not start GitHub sign-in.'));
    }
  }

  async function handleImport(url: string) {
    const trimmed = url.trim();
    if (!trimmed || importingUrl || busy) return;
    setError(null);
    setImportingUrl(trimmed);
    try {
      const project = await importGitHubRepo(trimmed, token);
      setRepoUrl('');
      onImported(project);
    } catch (reason) {
      setError(readErrorMessage(reason, 'Repository could not be imported.'));
    } finally {
      setImportingUrl(null);
    }
  }

  function handleSubmitUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void handleImport(repoUrl);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="github-import-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !importingUrl) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-border-strong bg-background shadow-2xl sm:max-h-[82vh] sm:rounded-lg">
        <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
          <h2 id="github-import-title" className="text-sm font-semibold text-foreground">
            Import from GitHub
          </h2>
          <button
            type="button"
            disabled={Boolean(importingUrl)}
            onClick={onClose}
            aria-label="Close GitHub import"
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-card hover:text-foreground disabled:opacity-40"
          >
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <form onSubmit={handleSubmitUrl} className="space-y-1.5">
            <label
              htmlFor="github-repo-url"
              className="block text-xs font-medium text-muted-foreground"
            >
              Public repository URL
            </label>
            <div className="flex gap-2">
              <input
                id="github-repo-url"
                type="url"
                value={repoUrl}
                onChange={(event) => setRepoUrl(event.target.value)}
                placeholder="https://github.com/owner/repo"
                disabled={Boolean(importingUrl)}
                className="min-w-0 flex-1 rounded-md border border-border bg-card px-3 py-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-border-strong"
              />
              <button
                type="submit"
                disabled={!repoUrl.trim() || Boolean(importingUrl) || busy}
                className="shrink-0 rounded-md bg-foreground px-3.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-45"
              >
                {importingUrl === repoUrl.trim() && repoUrl.trim() ? 'Cloning…' : 'Import'}
              </button>
            </div>
          </form>

          {error && (
            <p
              className="rounded-md border border-rose-500/30 bg-rose-950/20 px-3 py-2 text-xs text-rose-200"
              role="alert"
            >
              {error}
            </p>
          )}

          <div className="border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">Your GitHub account</h3>
              {token && (
                <button
                  type="button"
                  disabled={Boolean(importingUrl)}
                  onClick={() => {
                    clearGitHubAccessToken();
                    setToken(null);
                    setRepos([]);
                  }}
                  className="text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-45"
                >
                  Disconnect
                </button>
              )}
            </div>

            {!token ? (
              <div className="mt-2.5 space-y-3 rounded-lg border border-border bg-card p-3.5">
                <p className="text-xs leading-5 text-muted-foreground">
                  Connect GitHub to browse and clone your repositories with one click. Tokens stay
                  in memory only and are never written to disk.
                </p>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={includePrivate}
                    onChange={(event) => setIncludePrivate(event.target.checked)}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span>Include private repositories</span>
                </label>
                <button
                  type="button"
                  disabled={authPending || !supabase || Boolean(importingUrl)}
                  onClick={() => void handleConnectGitHub()}
                  className="rounded-md border border-border-strong bg-background px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
                >
                  {authPending ? 'Waiting for GitHub sign-in…' : 'Connect GitHub'}
                </button>
              </div>
            ) : (
              <div className="mt-2.5 space-y-2.5">
                <input
                  type="search"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Filter your repositories…"
                  aria-label="Filter your GitHub repositories"
                  className="w-full rounded-md border border-border bg-card px-3 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-border-strong"
                />
                {loadingRepos ? (
                  <p className="py-4 text-xs text-muted-foreground">Loading repositories…</p>
                ) : filteredRepos.length === 0 ? (
                  <p className="py-4 text-xs text-muted-foreground">
                    {filter.trim()
                      ? `No repositories match “${filter.trim()}”.`
                      : 'No repositories found on this GitHub account.'}
                  </p>
                ) : (
                  <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                    {filteredRepos.map((repo) => {
                      const isCloning = importingUrl === repo.htmlUrl;
                      return (
                        <li
                          key={repo.fullName}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-mono text-xs font-medium text-foreground">
                                {repo.fullName}
                              </span>
                              {repo.private && (
                                <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  Private
                                </span>
                              )}
                            </div>
                            {(repo.description || repo.language) && (
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {repo.language ? `${repo.language} ` : ''}
                                {repo.description ?? ''}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={Boolean(importingUrl) || busy}
                            onClick={() => void handleImport(repo.htmlUrl)}
                            className="shrink-0 rounded-md border border-border-strong bg-background px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-card-subtle disabled:opacity-45"
                          >
                            {isCloning ? 'Cloning…' : 'Import'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
