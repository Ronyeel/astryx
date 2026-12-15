/**
 * Supabase Auth client and desktop Google OAuth PKCE callback coordinator.
 *
 * Prefers the ephemeral Rust loopback callback server (`127.0.0.1:<port>/auth/callback`)
 * so the browser closes/returns cleanly, while retaining `astryx://auth/callback`
 * deep-link handling as a fallback.
 */
import { createClient, type Session } from '@supabase/supabase-js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { openUrl } from '@tauri-apps/plugin-opener';
import { readErrorMessage } from '@/lib/format';

export const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? '';
export const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';

export const supabase =
  supabaseUrl && supabasePublishableKey
    ? createClient(supabaseUrl, supabasePublishableKey, {
        auth: {
          flowType: 'pkce',
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      })
    : null;

type AuthCallbacks = {
  onSession: (session: Session) => void;
  onError: (message: string) => void;
};

const handledCodes = new Set<string>();
const handledTokens = new Set<string>();
const subscribers = new Set<AuthCallbacks>();
let listenerInitPromise: Promise<void> | null = null;
let pendingError: string | null = null;
// Kept strictly in process memory (never written to localStorage or sent to Gemini).
let githubProviderToken: string | null = null;

export function getGitHubAccessToken(): string | null {
  return githubProviderToken;
}

export function clearGitHubAccessToken(): void {
  githubProviderToken = null;
}

function captureProviderToken(session: Session | null) {
  if (!session) {
    githubProviderToken = null;
    return;
  }
  const provider = session.user?.app_metadata?.provider;
  const providers = Array.isArray(session.user?.app_metadata?.providers)
    ? (session.user.app_metadata.providers as string[])
    : [];
  if (session.provider_token && (provider === 'github' || providers.includes('github'))) {
    githubProviderToken = session.provider_token;
  }
}

function notifySession(session: Session) {
  pendingError = null;
  captureProviderToken(session);
  for (const subscriber of subscribers) subscriber.onSession(session);
}

function notifyError(message: string) {
  pendingError = message;
  for (const subscriber of subscribers) subscriber.onError(message);
}

export async function signInWithGitHub(includePrivate = false): Promise<void> {
  if (!supabase) throw new Error('The ASTRYX authentication service is not configured.');

  pendingError = null;
  let redirectTo = 'astryx://auth/callback';
  try {
    redirectTo = await invoke<string>('start_oauth_callback_server');
  } catch {
    // Fall back to deep-link callback if loopback listener cannot bind.
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'github',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      scopes: includePrivate ? 'repo' : 'public_repo',
    },
  });
  if (error) throw error;
  if (!data.url) throw new Error('GitHub sign-in could not be started.');

  await openUrl(data.url);
}

export async function signInWithGoogle(): Promise<void> {
  if (!supabase) throw new Error('The ASTRYX AI service is not configured.');

  pendingError = null;
  let redirectTo = 'astryx://auth/callback';
  try {
    redirectTo = await invoke<string>('start_oauth_callback_server');
  } catch {
    // Fall back to deep-link callback if loopback listener cannot bind.
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw error;
  if (!data.url) throw new Error('Google sign-in could not be started.');

  await openUrl(data.url);
}

export async function handleGoogleAuthUrl(value: string): Promise<boolean> {
  if (!supabase) throw new Error('The ASTRYX AI service is not configured.');

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }

  const normalizedPath = url.pathname.replace(/\/+$/, '');
  const isDeepLinkCallback =
    url.protocol === 'astryx:' &&
    ((url.hostname === 'auth' && normalizedPath === '/callback') ||
      (url.hostname === '' && normalizedPath === '/auth/callback'));
  const isLoopbackCallback =
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
    normalizedPath === '/auth/callback';
  if (!isDeepLinkCallback && !isLoopbackCallback) return false;

  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const authError =
    url.searchParams.get('error_description') ??
    hashParams.get('error_description') ??
    url.searchParams.get('error') ??
    hashParams.get('error');
  if (authError) {
    notifyError(authError);
    return true;
  }

  const code = url.searchParams.get('code');
  if (code) {
    if (handledCodes.has(code)) return true;
    handledCodes.add(code);
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      notifyError(error.message);
      return true;
    }
    if (!data.session) {
      notifyError('Google sign-in completed, but no session was returned.');
      return true;
    }
    notifySession(data.session);
    return true;
  }

  const accessToken = hashParams.get('access_token') ?? url.searchParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token') ?? url.searchParams.get('refresh_token');
  if (accessToken && refreshToken) {
    if (handledTokens.has(accessToken)) return true;
    handledTokens.add(accessToken);
    const { data, error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) {
      notifyError(error.message);
      return true;
    }
    if (!data.session) {
      notifyError('Google sign-in completed, but no session was returned.');
      return true;
    }
    notifySession(data.session);
    return true;
  }

  notifyError('The Google sign-in callback did not include an authorization code.');
  return true;
}

export function initGoogleAuthListener(): Promise<void> {
  if (!supabase) return Promise.resolve();
  if (listenerInitPromise) return listenerInitPromise;

  listenerInitPromise = (async () => {
    await listen<string>('oauth://callback', ({ payload }) => {
      void handleGoogleAuthUrl(payload).catch((error: unknown) => notifyError(readError(error)));
    });
    await onOpenUrl((urls) => {
      for (const url of urls) {
        void handleGoogleAuthUrl(url).catch((error: unknown) => notifyError(readError(error)));
      }
    });
    const currentUrls = await getCurrent();
    for (const url of currentUrls ?? []) {
      await handleGoogleAuthUrl(url).catch((error: unknown) => notifyError(readError(error)));
    }
  })().catch((error: unknown) => {
    listenerInitPromise = null;
    throw error;
  });

  return listenerInitPromise;
}

export function subscribeGoogleAuth(
  onSession: (session: Session) => void,
  onError: (message: string) => void,
): () => void {
  const entry = { onSession, onError };
  subscribers.add(entry);
  if (pendingError) {
    const message = pendingError;
    pendingError = null;
    onError(message);
  }
  void initGoogleAuthListener().catch((error: unknown) => onError(readError(error)));
  return () => {
    subscribers.delete(entry);
  };
}

function readError(error: unknown): string {
  return readErrorMessage(error, 'Google sign-in could not be completed.');
}
