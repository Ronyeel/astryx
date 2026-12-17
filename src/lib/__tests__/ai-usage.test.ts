import { beforeEach, describe, expect, it } from 'vitest';
import {
  AI_WEEKLY_LIMIT,
  AI_WINDOW_5H_LIMIT,
  computeAiUsage,
  formatResetCountdown,
  recordAiUsage,
} from '../ai-usage';

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: mockStorage },
    configurable: true,
    writable: true,
  });
}

describe('ai-usage rolling quota tracker', () => {
  beforeEach(() => {
    installMockLocalStorage();
  });

  it('starts at 100% remaining for a fresh user', () => {
    const usage = computeAiUsage('user-fresh', 1_700_000_000_000);
    expect(usage.window5h.used).toBe(0);
    expect(usage.window5h.remaining).toBe(AI_WINDOW_5H_LIMIT);
    expect(usage.weekly.remaining).toBe(AI_WEEKLY_LIMIT);
    expect(usage.tightestPercentLeft).toBe(100);
    expect(usage.isLimited).toBe(false);
  });

  it('syncs server quota snapshots and flags when 5h limit is reached', () => {
    const now = Date.now();
    recordAiUsage('user-quota', {
      window5hUsed: AI_WINDOW_5H_LIMIT,
      window5hLimit: AI_WINDOW_5H_LIMIT,
      window5hResetAt: new Date(now + 90 * 60 * 1000).toISOString(),
      weeklyUsed: AI_WINDOW_5H_LIMIT,
      weeklyLimit: AI_WEEKLY_LIMIT,
      weeklyResetAt: new Date(now + 6 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const usage = computeAiUsage('user-quota', now + 1000);
    expect(usage.window5h.remaining).toBe(0);
    expect(usage.isLimited).toBe(true);
    expect(usage.tightestPercentLeft).toBe(0);
  });

  it('formats reset countdowns cleanly', () => {
    const now = 1_700_000_000_000;
    expect(formatResetCountdown(null, now)).toBeNull();
    expect(formatResetCountdown(now + 2 * 60 * 60 * 1000 + 30 * 60 * 1000, now)).toBe(
      'Resets in 2h 30m',
    );
    expect(formatResetCountdown(now + 3 * 24 * 60 * 60 * 1000 + 4 * 60 * 60 * 1000, now)).toBe(
      'Resets in 3d 4h',
    );
  });
});
