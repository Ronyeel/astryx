import type { GeminiExplanation, GeminiMode } from '@/lib/gemini';

export type ChatMessage =
  | {
      id: string;
      role: 'user';
      text: string;
      mode: GeminiMode;
      selectedPath: string | null;
      contextLabel?: string | null;
    }
  | {
      id: string;
      role: 'assistant';
      answer: GeminiExplanation;
    }
  | {
      id: string;
      role: 'error';
      text: string;
      retryText: string;
      retryMode: GeminiMode;
    };

export const MODE_OPTIONS: { id: GeminiMode; label: string }[] = [
  { id: 'architecture', label: 'Architecture' },
  { id: 'file', label: 'File' },
  { id: 'suggestions', label: 'Review' },
];
