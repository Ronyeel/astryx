import brandLogo from '@/assets/brand/astryx-logo.webp';
import { KeyIcon } from '@/components/ui/Icons';

type AISignInCardProps = {
  compact: boolean;
  authBusy: boolean;
  authPending: boolean;
  authReady: boolean;
  authEnabled: boolean;
  authError: string | null;
  manualCallbackUrl: string;
  onManualCallbackUrlChange: (value: string) => void;
  onSignIn: (provider: 'google' | 'github') => void;
  onCancelSignIn: () => void;
  onSubmitManualCallback: () => void;
  onOpenApiKeys: () => void;
};

export function AISignInCard({
  compact,
  authBusy,
  authPending,
  authReady,
  authEnabled,
  authError,
  manualCallbackUrl,
  onManualCallbackUrlChange,
  onSignIn,
  onCancelSignIn,
  onSubmitManualCallback,
  onOpenApiKeys,
}: AISignInCardProps) {
  const disabled = authBusy || authPending || !authReady || !authEnabled;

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
            disabled={disabled}
            onClick={() => onSignIn('google')}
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
            disabled={disabled}
            onClick={() => onSignIn('github')}
          >
            Continue with GitHub
          </button>
          {authPending && (
            <button className="btn btn-ghost" type="button" onClick={onCancelSignIn}>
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
                onChange={(event) => onManualCallbackUrlChange(event.target.value)}
                placeholder="astryx://auth/callback?code=..."
              />
              <button
                className="btn btn-secondary"
                type="button"
                disabled={!manualCallbackUrl.trim()}
                onClick={onSubmitManualCallback}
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
        <div className="mt-5 border-t border-border pt-4">
          <p className="text-xs text-muted-foreground">
            Prefer your own Gemini, ChatGPT, Claude, OpenRouter, or local model key?
          </p>
          <button
            className="btn btn-secondary mt-2.5 inline-flex items-center gap-1.5"
            type="button"
            onClick={onOpenApiKeys}
          >
            <KeyIcon className="h-3.5 w-3.5" />
            <span>Use your own API key</span>
          </button>
        </div>
      </section>
    </div>
  );
}
