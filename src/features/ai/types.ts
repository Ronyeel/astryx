import type { AiActivityStep } from '@/lib/ai-activity';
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
      analyzedSteps?: AiActivityStep[];
    }
  | {
      id: string;
      role: 'error';
      text: string;
      retryText: string;
      retryMode: GeminiMode;
    };
