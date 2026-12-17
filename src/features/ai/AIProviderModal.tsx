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
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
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
      setStatusMessage(editingId ? 'Key updated.' : 'Key saved.');
      resetForm(kind);
    } catch (err: unknown) {
      setError(readErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSelectActive(id: string | null) {
    if (busy || state.activeProviderId === id) return;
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-provider-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border-strong bg-card shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3.5">
          <h2 id="ai-provider-modal-title" className="text-sm font-semibold text-foreground">
            API keys
          </h2>
          <button type="button" className="btn-icon" aria-label="Close API keys" onClick={onClose}>
            <CloseIcon className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Provider list */}
          <section aria-labelledby="providers-list-heading">
            <h3 id="providers-list-heading" className="text-xs font-medium text-muted-foreground">
              Active provider
            </h3>
            <div className="mt-2 divide-y divide-border overflow-hidden rounded-md border border-border bg-background">
              <div
                className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-colors ${
                  state.activeProviderId === null ? 'bg-card-subtle/70' : 'hover:bg-card-subtle/40'
                }`}
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSelectActive(null)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                      state.activeProviderId === null ? 'border-foreground' : 'border-border-strong'
                    }`}
                  >
                    {state.activeProviderId === null && (
                      <span className="h-1.5 w-1.5 rounded-full bg-foreground" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-foreground">
                      ASTRYX Free Pool
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {hasSignedInSession
                        ? 'Built-in Gemini pool'
                        : 'Requires Google or GitHub sign-in'}
                    </span>
                  </span>
                </button>
                {state.activeProviderId === null && (
                  <span className="shrink-0 text-[11px] text-muted-foreground">Selected</span>
                )}
              </div>

              {state.providers.map((provider) => {
                const isActive = state.activeProviderId === provider.id;
                const isTesting = testingId === provider.id;
                return (
                  <div
                    key={provider.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2.5 transition-colors ${
                      isActive ? 'bg-card-subtle/70' : 'hover:bg-card-subtle/40'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSelectActive(provider.id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span
                        aria-hidden="true"
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                          isActive ? 'border-foreground' : 'border-border-strong'
                        }`}
                      >
                        {isActive && <span className="h-1.5 w-1.5 rounded-full bg-foreground" />}
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-baseline gap-2">
                          <span className="truncate text-xs font-medium text-foreground">
                            {provider.label}
                          </span>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {provider.model}
                          </span>
                        </span>
                        <span className="block truncate font-mono text-[10.5px] text-muted-foreground/80">
                          {provider.apiKeyHint ?? 'Local endpoint'}
                          {provider.baseUrl ? `  ${provider.baseUrl}` : ''}
                        </span>
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || isTesting}
                        onClick={() => void handleTest(provider.id)}
                        className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-50"
                      >
                        {isTesting ? 'Testing…' : 'Test'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEditing(provider)}
                        className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-50"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDelete(provider.id)}
                        className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-card hover:text-red-400 disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Add / Edit form */}
          <section className="border-t border-border pt-4" aria-labelledby="add-key-heading">
            <div className="flex items-center justify-between">
              <h3 id="add-key-heading" className="text-xs font-medium text-muted-foreground">
                {editingId ? 'Edit key' : 'Add key'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={() => resetForm('gemini')}
                  className="text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
              )}
            </div>

            <form className="mt-2.5 space-y-3" onSubmit={(event) => void handleSave(event)}>
              <div
                className="grid grid-cols-5 gap-0.5 rounded-md border border-border bg-background p-0.5"
                role="radiogroup"
                aria-label="Provider"
              >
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
                      className={`truncate rounded px-2 py-1.5 text-xs font-medium transition-colors ${
                        selected
                          ? 'bg-card text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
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
                    className="block text-[11px] text-muted-foreground"
                  >
                    Name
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
                <div className="relative">
                  <label
                    htmlFor="ai-provider-model"
                    className="block text-[11px] text-muted-foreground"
                  >
                    Model
                  </label>
                  <input
                    id="ai-provider-model"
                    type="text"
                    value={model}
                    onFocus={() => setModelMenuOpen(true)}
                    onBlur={() => window.setTimeout(() => setModelMenuOpen(false), 140)}
                    onChange={(event) => {
                      setModel(event.target.value);
                      setModelMenuOpen(true);
                    }}
                    placeholder={preset.defaultModel}
                    className="input mt-1 font-mono"
                    autoComplete="off"
                    required
                  />
                  {modelMenuOpen && preset.modelSuggestions.length > 0 && (
                    <ul
                      role="listbox"
                      aria-label="Suggested models"
                      className="dropdown-surface absolute left-0 right-0 top-full z-50 mt-1 max-h-44 overflow-y-auto"
                    >
                      {preset.modelSuggestions.map((suggestion) => {
                        const isSelected = model.trim() === suggestion;
                        return (
                          <li key={suggestion} role="option" aria-selected={isSelected}>
                            <button
                              type="button"
                              onMouseDown={(event) => {
                                event.preventDefault();
                                setModel(suggestion);
                                setModelMenuOpen(false);
                              }}
                              className={`flex w-full items-center rounded-md px-2.5 py-1.5 text-left font-mono text-[11px] transition-colors ${
                                isSelected
                                  ? 'bg-accent/12 text-foreground'
                                  : 'text-foreground/85 hover:bg-white/[0.06] hover:text-foreground'
                              }`}
                            >
                              {suggestion}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              {preset.needsBaseUrl && (
                <div>
                  <label
                    htmlFor="ai-provider-base-url"
                    className="block text-[11px] text-muted-foreground"
                  >
                    Base URL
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
                    className="block text-[11px] text-muted-foreground"
                  >
                    API key {editingId ? '(optional)' : ''}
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
                  placeholder={editingId ? 'Keep existing key' : preset.keyPlaceholder}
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
                  className="rounded-md border border-border-strong bg-background px-3 py-2 text-xs text-foreground"
                  role="status"
                >
                  {statusMessage}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <p className="text-[11px] text-muted-foreground">Saved locally on this device.</p>
                <button type="submit" disabled={busy} className="btn btn-primary shrink-0">
                  {busy ? 'Saving…' : editingId ? 'Save changes' : 'Save key'}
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
