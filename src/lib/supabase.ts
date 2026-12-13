import { createClient } from '@supabase/supabase-js';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { openUrl } from '@tauri-apps/plugin-opener';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://mxcxetcfpbhqzgruvtvh.supabase.co';
const publishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_ojblYZuX5RZ3_Gyr1N3XWg_mEn45EeP';

export const supabase =
  supabaseUrl && publishableKey
    ? createClient(supabaseUrl, publishableKey, {
        auth: {
          flowType: 'pkce',
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      })
    : null;

export async function signInWithGoogle(): Promise<void> {
  if (!supabase) throw new Error('The ASTRYX AI service is not configured.');

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: 'astryx://auth/callback',
      skipBrowserRedirect: true,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw error;
  if (!data.url) throw new Error('Google sign-in could not be started.');

  await openUrl(data.url);
}

export async function listenForGoogleAuth(onError: (message: string) => void): Promise<() => void> {
  if (!supabase) throw new Error('The ASTRYX AI service is not configured.');

  const handledCodes = new Set<string>();
  const handleUrl = async (value: string) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return;
    }
    if (url.protocol !== 'astryx:' || url.hostname !== 'auth' || url.pathname !== '/callback') {
      return;
    }

    const authError = url.searchParams.get('error_description');
    if (authError) {
      onError(authError);
      return;
    }

    const code = url.searchParams.get('code');
    if (!code || handledCodes.has(code)) return;
    handledCodes.add(code);
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) onError(error.message);
  };

  const unlisten = await onOpenUrl((urls) => {
    for (const url of urls)
      void handleUrl(url).catch((error: unknown) => onError(readError(error)));
  });
  try {
    const currentUrls = await getCurrent();
    for (const url of currentUrls ?? []) {
      await handleUrl(url);
    }
  } catch (error) {
    unlisten();
    throw error;
  }
  return unlisten;
}

function readError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'Google sign-in could not be completed.';
}
