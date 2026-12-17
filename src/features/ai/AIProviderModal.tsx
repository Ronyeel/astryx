import { useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/components/ui/Icons';
import {
  AI_PROVIDER_PRESETS,
  deleteAiProvider,
  saveAiProvider,
  setActiveAiProvider,
  testAiProvider,
  type AiProviderKind,
  type AiProvidersState,
  type AiProviderSummary,
} from '@/lib/ai-providers';
import { readErrorMessage } from '@/lib/format';

type AIProviderModalProps = {
  open: boolean;
  state: AiProvidersState;
  hasSignedInSession: boolean;
  onClose: () => void;
};

function presetFor(kind: AiProviderKind) {
  return AI_PROVIDER_PRESETS.find((item) => item.kind === kind) ?? AI_PROVIDER_PRESETS[0];
}

export function AIProviderModal({
  open,
  state,
  hasSignedInSession,
  onClose,
}: AIProviderModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<AiProviderKind>('gemini');
  const [label, setLabel] = useState('');
  const [model, setModel] = useState(presetFor('gemini').defaultModel);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const preset = presetFor(kind);

  function resetForm(nextKind: AiProviderKind = kind) {
    const nextPreset = presetFor(nextKind);
    setEditingId(null);
    setKind(nextKind);
    setLabel('');
    setModel(nextPreset.defaultModel);
    setBaseUrl('');
    setApiKey('');
    setShowKey(false);
    setError(null);
  }

  function startEditing(provider: AiProviderSummary) {
    setEditingId(provider.id);
    setKind(provider.kind);
    setLabel(provider.label);
    setModel(provider.model);
    setBaseUrl(provider.baseUrl ?? '');
    setApiKey('');
    setShowKey(false);
    setError(null);
    setStatusMessage(null);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      await saveAiProvider({
        id: editingId,
        label: label.trim() || preset.name,
        kind,
        model: model.trim() || preset.defaultModel,
        baseUrl: preset.needsBaseUrl ? baseUrl.trim() : null,
        apiKey: apiKey.trim() || null,
        setActive: true,
      });
      setStatusMessage(
        editingId ? 'Provider updated and set active.' : 'API key saved and active.',
      );
      resetForm(kind);
    } catch (err: unknown) {
      setError(readErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectActive(id: string | null) {
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      await setActiveAiProvider(id);
    } catch (err: unknown) {
      setError(readErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      await deleteAiProvider(id);
      if (editingId === id) resetForm('gemini');
    } catch (err: unknown) {
      setError(readErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTest(id: string) {
    setTestingId(id);
    setError(null);
    setStatusMessage(null);
    try {
      const msg = await testAiProvider(id);
      setStatusMessage(msg);
    } catch (err: unknown) {
      setError(readErrorMessage(err));
    } finally {
      setTestingId(null);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-provider-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border-strong bg-card shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-border bg-card-subtle px-5 py-3.5">
          <div>
            <h2 id="ai-provider-modal-title" className="text-sm font-semibold text-foreground">
              AI Providers &amp; API Keys
            </h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Use ASTRYX&apos;s built-in free pool or connect your own Gemini, ChatGPT, Claude,
              OpenRouter, or local model key.
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close AI provider settings"
            onClick={onClose}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Active provider selector */}
          <section aria-labelledby="active-providers-heading">
            <h3
              id="active-providers-heading"
              className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Active Provider
            </h3>
            <div className="mt-2 space-y-1.5">
              <div
                className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 transition-colors ${
                  state.activeProviderId === null
                    ? 'border-accent/70 bg-accent/10'
                    : 'border-border bg-background'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">ASTRYX Free Pool</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {hasSignedInSession
                      ? 'Built-in Gemini pool with rolling 5h/weekly quota'
                      : 'Requires Google or GitHub sign-in'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || state.activeProviderId === null}
                  onClick={() => void handleSelectActive(null)}
                  className={
                    state.activeProviderId === null
                      ? 'rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-medium text-foreground'
                      : 'btn btn-sm btn-secondary'
                  }
                >
                  {state.activeProviderId === null ? 'Active' : 'Use'}
                </button>
              </div>

              {state.providers.map((provider) => {
                const isActive = state.activeProviderId === provider.id;
                const isTesting = testingId === provider.id;
                return (
                  <div
                    key={provider.id}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2.5 transition-colors ${
                      isActive ? 'border-accent/70 bg-accent/10' : 'border-border bg-background'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {provider.label}
                        </span>
                        <span className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {provider.model}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                        {provider.apiKeyHint ?? 'No key (local endpoint)'}
                        {provider.baseUrl ? `  ${provider.baseUrl}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || isTesting}
                        onClick={() => void handleTest(provider.id)}
                        className="btn btn-sm btn-ghost"
                      >
                        {isTesting ? 'Testing…' : 'Test'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEditing(provider)}
                        className="btn btn-sm btn-ghost"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDelete(provider.id)}
                        className="btn btn-sm btn-ghost text-red-400 hover:text-red-300"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        disabled={busy || isActive}
                        onClick={() => void handleSelectActive(provider.id)}
                        className={
                          isActive
                            ? 'rounded border border-accent/50 bg-accent/15 px-2.5 py-1 text-[11px] font-medium text-foreground'
                            : 'btn btn-sm btn-secondary'
                        }
                      >
                        {isActive ? 'Active' : 'Use'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Add / Edit form */}
          <section className="border-t border-border pt-4" aria-labelledby="add-provider-heading">
            <div className="flex items-center justify-between">
              <h3
                id="add-provider-heading"
                className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {editingId ? 'Edit Saved Key' : 'Add Your Own API Key'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={() => resetForm('gemini')}
                  className="text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Cancel edit
                </button>
              )}
            </div>

            <form className="mt-3 space-y-3" onSubmit={(event) => void handleSave(event)}>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Provider type">
                {AI_PROVIDER_PRESETS.map((item) => {
                  const selected = kind === item.kind;
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => {
                        setKind(item.kind);
                        setModel(item.defaultModel);
                        if (!item.needsBaseUrl) setBaseUrl('');
                      }}
                      className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        selected
                          ? 'border-accent bg-accent/15 text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:border-border-strong hover:text-foreground'
                      }`}
                    >
                      {item.shortName}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="ai-provider-label"
                    className="block text-[11px] font-medium text-muted-foreground"
                  >
                    Display name
                  </label>
                  <input
                    id="ai-provider-label"
                    type="text"
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    placeholder={preset.name}
                    className="input mt-1"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label
                    htmlFor="ai-provider-model"
                    className="block text-[11px] font-medium text-muted-foreground"
                  >
                    Model ID
                  </label>
                  <input
                    id="ai-provider-model"
                    type="text"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    placeholder={preset.defaultModel}
                    className="input mt-1 font-mono"
                    autoComplete="off"
                    required
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {preset.modelSuggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => setModel(suggestion)}
                        className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:border-border-strong hover:text-foreground"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {preset.needsBaseUrl && (
                <div>
                  <label
                    htmlFor="ai-provider-base-url"
                    className="block text-[11px] font-medium text-muted-foreground"
                  >
                    Base URL (OpenAI-compatible)
                  </label>
                  <input
                    id="ai-provider-base-url"
                    type="url"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder={preset.baseUrlPlaceholder}
                    className="input mt-1 font-mono"
                    autoComplete="off"
                    required
                  />
                </div>
              )}

              <div>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="ai-provider-key"
                    className="block text-[11px] font-medium text-muted-foreground"
                  >
                    API Key {editingId ? '(leave blank to keep existing)' : ''}
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowKey((prev) => !prev)}
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {showKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <input
                  id="ai-provider-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder={editingId ? 'Unchanged' : preset.keyPlaceholder}
                  className="input mt-1 font-mono"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>

              {error && (
                <p className="alert-error" role="alert">
                  {error}
                </p>
              )}
              {statusMessage && (
                <p
                  className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300"
                  role="status"
                >
                  {statusMessage}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <p className="text-[11px] text-muted-foreground">
                  Stored locally on your machine with user-only permissions. Never sent to ASTRYX
                  servers.
                </p>
                <button type="submit" disabled={busy} className="btn btn-primary shrink-0">
                  {busy ? 'Saving…' : editingId ? 'Update key' : 'Save & activate'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
