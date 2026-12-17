/**
 * Typed frontend adapter for local-only BYOK (Bring Your Own Key) AI providers.
 * Raw API keys are write-only and stay inside the Rust backend's user-private store.
 */
import { invoke } from '@tauri-apps/api/core';
import { clearExplanationCache } from '@/lib/gemini';

export type AiProviderKind = 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'custom';

export interface AiProviderSummary {
  id: string;
  label: string;
  kind: AiProviderKind;
  model: string;
  baseUrl: string | null;
  hasApiKey: boolean;
  apiKeyHint: string | null;
}

export interface AiProvidersState {
  activeProviderId: string | null;
  providers: AiProviderSummary[];
}

export interface SaveAiProviderInput {
  id?: string | null;
  label: string;
  kind: AiProviderKind;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  setActive?: boolean;
}

export interface ProviderPreset {
  kind: AiProviderKind;
  name: string;
  shortName: string;
  defaultModel: string;
  modelSuggestions: string[];
  keyPlaceholder: string;
  needsBaseUrl?: boolean;
  baseUrlPlaceholder?: string;
}

export const AI_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    kind: 'gemini',
    name: 'Google Gemini',
    shortName: 'Gemini',
    defaultModel: 'gemini-2.5-flash',
    modelSuggestions: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
    keyPlaceholder: 'AIzaSy...',
  },
  {
    kind: 'openai',
    name: 'OpenAI (ChatGPT)',
    shortName: 'OpenAI',
    defaultModel: 'gpt-4.1-mini',
    modelSuggestions: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'o4-mini'],
    keyPlaceholder: 'sk-proj-...',
  },
  {
    kind: 'anthropic',
    name: 'Anthropic (Claude)',
    shortName: 'Claude',
    defaultModel: 'claude-3-7-sonnet-latest',
    modelSuggestions: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    keyPlaceholder: 'sk-ant-...',
  },
  {
    kind: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    defaultModel: 'openai/gpt-4.1-mini',
    modelSuggestions: [
      'openai/gpt-4.1-mini',
      'anthropic/claude-3.7-sonnet',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat-v3-0324',
    ],
    keyPlaceholder: 'sk-or-v1-...',
  },
  {
    kind: 'custom',
    name: 'Custom (OpenAI-compatible)',
    shortName: 'Custom',
    defaultModel: 'llama3.2',
    modelSuggestions: ['llama3.2', 'qwen2.5-coder:7b', 'deepseek-chat', 'llama-3.3-70b-versatile'],
    keyPlaceholder: 'API key (optional for localhost)',
    needsBaseUrl: true,
    baseUrlPlaceholder: 'https://api.groq.com/openai/v1 or http://127.0.0.1:11434/v1',
  },
];

type Listener = (state: AiProvidersState) => void;
const listeners = new Set<Listener>();
let latestState: AiProvidersState = { activeProviderId: null, providers: [] };

function notify(state: AiProvidersState) {
  latestState = state;
  for (const listener of listeners) {
    listener(state);
  }
}

export function getCachedAiProvidersState(): AiProvidersState {
  return latestState;
}

export function subscribeAiProviders(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getActiveProviderSummary(
  state: AiProvidersState = latestState,
): AiProviderSummary | null {
  if (!state.activeProviderId) return null;
  return state.providers.find((item) => item.id === state.activeProviderId) ?? null;
}

export async function listAiProviders(): Promise<AiProvidersState> {
  const state = await invoke<AiProvidersState>('list_ai_providers');
  notify(state);
  return state;
}

export async function saveAiProvider(input: SaveAiProviderInput): Promise<AiProvidersState> {
  const state = await invoke<AiProvidersState>('save_ai_provider', {
    input: {
      id: input.id ?? null,
      label: input.label,
      kind: input.kind,
      model: input.model,
      baseUrl: input.baseUrl ?? null,
      apiKey: input.apiKey ?? null,
      setActive: input.setActive ?? true,
    },
  });
  clearExplanationCache();
  notify(state);
  return state;
}

export async function deleteAiProvider(id: string): Promise<AiProvidersState> {
  const state = await invoke<AiProvidersState>('delete_ai_provider', { id });
  clearExplanationCache();
  notify(state);
  return state;
}

export async function setActiveAiProvider(id: string | null): Promise<AiProvidersState> {
  const state = await invoke<AiProvidersState>('set_active_ai_provider', { id });
  clearExplanationCache();
  notify(state);
  return state;
}

export async function testAiProvider(id: string): Promise<string> {
  return invoke<string>('test_ai_provider', { id });
}
