import { useEffect, useRef, useState } from 'react';
import {
  computeAiUsage,
  formatResetCountdown,
  subscribeAiUsage,
  type ComputedWindowUsage,
} from '@/lib/ai-usage';

type AIUsageIndicatorProps = {
  userId: string;
};

function ringStrokeColor(percentLeft: number): string {
  if (percentLeft <= 10) return '#f87171';
  if (percentLeft <= 30) return '#f59e0b';
  return '#22c55e';
}

function percentTextClass(percentLeft: number): string {
  if (percentLeft <= 10) return 'text-rose-400 font-medium';
  if (percentLeft <= 30) return 'text-amber-300 font-medium';
  return 'text-muted-foreground';
}

function CircularQuotaRing({
  percentLeft,
  size = 16,
  strokeWidth = 2.1,
}: {
  percentLeft: number;
  size?: number;
  strokeWidth?: number;
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percentLeft));
  const dashOffset = circumference * (1 - clamped / 100);
  const stroke = ringStrokeColor(clamped);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="-rotate-90 shrink-0"
      aria-hidden="true"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="text-border-strong"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
      />
    </svg>
  );
}

function UsageWindowRow({
  label,
  windowUsage,
  now,
}: {
  label: string;
  windowUsage: ComputedWindowUsage;
  now: number;
}) {
  const resetText = formatResetCountdown(windowUsage.resetAtMs, now);
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        {resetText && (
          <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground/75">{resetText}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <span
          className={`text-xs tabular-nums ${percentTextClass(windowUsage.percentLeft)}`}
          title={`${windowUsage.remaining} of ${windowUsage.limit} prompts remaining`}
        >
          {windowUsage.percentLeft}% left
        </span>
        <CircularQuotaRing percentLeft={windowUsage.percentLeft} size={16} strokeWidth={2} />
      </div>
    </div>
  );
}

export function AIUsageIndicator({ userId }: AIUsageIndicatorProps) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [, setVersion] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => subscribeAiUsage(() => setVersion((v) => v + 1)), []);

  // Only tick countdown text while the popover is actually open (zero idle timers).
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const usage = computeAiUsage(userId, now);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`AI usage: ${usage.tightestPercentLeft}% remaining`}
        title={`Usage: ${usage.window5h.percentLeft}% left (5h), ${usage.weekly.percentLeft}% left (weekly)`}
        className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
      >
        <CircularQuotaRing percentLeft={usage.tightestPercentLeft} size={13} strokeWidth={2} />
        <span className="tabular-nums">{usage.tightestPercentLeft}%</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="AI Usage"
          className="absolute right-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border-strong bg-card p-3 shadow-2xl"
        >
          <p className="text-[11px] font-medium text-muted-foreground">Usage</p>

          <div className="mt-2">
            <p className="text-xs font-semibold text-foreground">Gemini Models</p>
            <div className="mt-1 divide-y divide-border/50">
              <UsageWindowRow label="Weekly limit" windowUsage={usage.weekly} now={now} />
              <UsageWindowRow label="5h limit" windowUsage={usage.window5h} now={now} />
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-border pt-2.5 text-[11px]">
            <div>
              <p className="font-medium text-foreground">ASTRYX Free Pool</p>
              <p className="text-[10px] tabular-nums text-muted-foreground">
                {usage.window5h.remaining}/{usage.window5h.limit} (5h) and {usage.weekly.remaining}/
                {usage.weekly.limit} (weekly)
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
