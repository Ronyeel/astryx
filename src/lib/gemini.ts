import { invoke } from '@tauri-apps/api/core';
import { supabase } from '@/lib/supabase';

export interface GeminiCitation {
  path: string;
  line: number;
  reason: string;
}

export interface GeminiSuggestion {
  title: string;
  reason: string;
  affectedFiles: string[];
}

export interface GeminiExplanation {
  explanation: string;
  suggestions: GeminiSuggestion[];
  citations: GeminiCitation[];
  model: string;
}

export type GeminiMode = 'architecture' | 'file' | 'suggestions';

export async function explainCodebase(request: {
  projectId: string;
  analysisId: string;
  selectedPath: string | null;
  mode: GeminiMode;
  question: string;
}): Promise<GeminiExplanation> {
  if (!supabase) throw new Error('The ASTRYX AI service is not configured.');

  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Sign in with Google before requesting an explanation.');

  return invoke<GeminiExplanation>('explain_codebase', {
    ...request,
    accessToken: data.session.access_token,
    supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
    supabasePublishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  });
}
