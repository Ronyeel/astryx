/**
 * Lightweight rolling AI usage quota tracker (5-hour + weekly windows).
 *
 * Syncs automatically with server-returned quota snapshots from the Supabase
 * Edge Function while keeping a local rolling timestamp mirror in localStorage
 * for zero-latency renders and instant feedback across reloads.
 */

export const AI_WINDOW_5H_LIMIT = 40;
export const AI_WEEKLY_LIMIT = 200;

const WINDOW_5H_MS = 5 * 60 * 60 * 1000;
const WINDOW_WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = 'astryx:ai-usage:v1:';

export interface AiUsageQuota {
  window5hUsed: number;
  window5hLimit: number;
  window5hResetAt: string | null;
  weeklyUsed: number;
  weeklyLimit: number;
  weeklyResetAt: string | null;
}

export interface ComputedWindowUsage {
  used: number;
  limit: number;
  remaining: number;
  percentLeft: number;
  resetAtMs: number | null;
}

export interface ComputedAiUsage {
  window5h: ComputedWindowUsage;
  weekly: ComputedWindowUsage;
  tightestPercentLeft: number;
  isLimited: boolean;
}

type StoredUsage = {
  events: number[];
  serverSnapshot?: AiUsageQuota;
  syncedAt?: number;
};

type Listener = () => void;
const listeners = new Set<Listener>();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeAiUsage(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

function readStored(userId: string): StoredUsage {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return { events: [] };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { events: [] };
    const record = parsed as Partial<StoredUsage>;
    const now = Date.now();
    const events = Array.isArray(record.events)
      ? record.events.filter(
          (ts): ts is number => typeof ts === 'number' && now - ts < WINDOW_WEEKLY_MS,
        )
      : [];
    return {
      events,
      serverSnapshot: record.serverSnapshot,
      syncedAt: typeof record.syncedAt === 'number' ? record.syncedAt : undefined,
    };
  } catch {
    return { events: [] };
  }
}

function writeStored(userId: string, data: StoredUsage): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function recordAiUsage(userId: string, serverSnapshot?: AiUsageQuota | null): void {
  const now = Date.now();
  const current = readStored(userId);
  const events = [...current.events.filter((ts) => now - ts < WINDOW_WEEKLY_MS), now];
  writeStored(userId, {
    events,
    serverSnapshot: serverSnapshot ?? current.serverSnapshot,
    syncedAt: serverSnapshot ? now : current.syncedAt,
  });
  emitChange();
}

export function syncServerAiUsage(userId: string, snapshot: AiUsageQuota): void {
  const now = Date.now();
  const current = readStored(userId);
  writeStored(userId, {
    events: current.events.filter((ts) => now - ts < WINDOW_WEEKLY_MS),
    serverSnapshot: snapshot,
    syncedAt: now,
  });
  emitChange();
}

function toWindowUsage(used: number, limit: number, resetAtMs: number | null): ComputedWindowUsage {
  const safeLimit = Math.max(limit, 1);
  const safeUsed = Math.max(0, Math.min(used, safeLimit));
  const remaining = Math.max(0, safeLimit - safeUsed);
  const percentLeft = Math.round((remaining / safeLimit) * 100);
  return {
    used: safeUsed,
    limit: safeLimit,
    remaining,
    percentLeft,
    resetAtMs: safeUsed > 0 ? resetAtMs : null,
  };
}

export function computeAiUsage(
  userId: string | null | undefined,
  now = Date.now(),
): ComputedAiUsage {
  if (!userId) {
    const empty5h = toWindowUsage(0, AI_WINDOW_5H_LIMIT, null);
    const emptyWeekly = toWindowUsage(0, AI_WEEKLY_LIMIT, null);
    return {
      window5h: empty5h,
      weekly: emptyWeekly,
      tightestPercentLeft: 100,
      isLimited: false,
    };
  }

  const stored = readStored(userId);
  const recentWeekly = stored.events.filter((ts) => now - ts < WINDOW_WEEKLY_MS);
  const recent5h = recentWeekly.filter((ts) => now - ts < WINDOW_5H_MS);

  let used5h = recent5h.length;
  let limit5h = AI_WINDOW_5H_LIMIT;
  let reset5hMs: number | null = recent5h.length > 0 ? Math.min(...recent5h) + WINDOW_5H_MS : null;

  let usedWeekly = recentWeekly.length;
  let limitWeekly = AI_WEEKLY_LIMIT;
  let resetWeeklyMs: number | null =
    recentWeekly.length > 0 ? Math.min(...recentWeekly) + WINDOW_WEEKLY_MS : null;

  // Prefer the authoritative server snapshot when present and still within its reset window.
  const snap = stored.serverSnapshot;
  if (snap) {
    limit5h = snap.window5hLimit;
    limitWeekly = snap.weeklyLimit;

    const snap5hReset = snap.window5hResetAt ? Date.parse(snap.window5hResetAt) : null;
    if (snap5hReset && snap5hReset > now) {
      used5h = Math.max(snap.window5hUsed, used5h);
      reset5hMs = snap5hReset;
    } else if (snap.window5hUsed === 0 && recent5h.length === 0) {
      used5h = 0;
      reset5hMs = null;
    }

    const snapWeeklyReset = snap.weeklyResetAt ? Date.parse(snap.weeklyResetAt) : null;
    if (snapWeeklyReset && snapWeeklyReset > now) {
      usedWeekly = Math.max(snap.weeklyUsed, usedWeekly);
      resetWeeklyMs = snapWeeklyReset;
    } else if (snap.weeklyUsed === 0 && recentWeekly.length === 0) {
      usedWeekly = 0;
      resetWeeklyMs = null;
    }
  }

  const window5h = toWindowUsage(used5h, limit5h, reset5hMs);
  const weekly = toWindowUsage(usedWeekly, limitWeekly, resetWeeklyMs);
  const tightestPercentLeft = Math.min(window5h.percentLeft, weekly.percentLeft);

  return {
    window5h,
    weekly,
    tightestPercentLeft,
    isLimited: window5h.remaining === 0 || weekly.remaining === 0,
  };
}

export function formatResetCountdown(resetAtMs: number | null, now = Date.now()): string | null {
  if (!resetAtMs) return null;
  const remainingMs = resetAtMs - now;
  if (remainingMs <= 0) return 'Resets soon';

  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `Resets in ${hours}h ${minutes}m` : `Resets in ${hours}h`;
  }
  return `Resets in ${minutes}m`;
}
