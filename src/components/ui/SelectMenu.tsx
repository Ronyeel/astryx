import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronIcon } from './Icons';

export interface SelectMenuOption {
  value: string;
  label: string;
  detail?: string;
}

type SelectMenuProps = {
  id?: string;
  value: string;
  options: SelectMenuOption[];
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  onChange: (value: string) => void;
};

export function SelectMenu({
  id,
  value,
  options,
  placeholder = 'Select…',
  ariaLabel,
  className = '',
  onChange,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLUListElement | null>(null);

  const selected = options.find((opt) => opt.value === value) ?? null;

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const maxHeight = 224;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const openAbove = spaceBelow < 140 && rect.top > spaceBelow;
      const top = openAbove
        ? Math.max(8, rect.top - Math.min(maxHeight, options.length * 32 + 12) - 4)
        : Math.min(rect.bottom + 4, window.innerHeight - 16);
      const width = Math.max(rect.width, 160);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setMenuPos({ top, left, width });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        onClick={() => setOpen((prev) => !prev)}
        className={`flex h-7 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-background px-2 text-left text-[11px] text-foreground transition-colors hover:border-border-strong focus-visible:border-border-strong ${className}`}
      >
        <span className="truncate font-mono">{selected ? selected.label : placeholder}</span>
        <ChevronIcon
          direction="right"
          className={`h-3 w-3 shrink-0 text-muted-foreground transition-transform ${open ? '-rotate-90' : 'rotate-90'}`}
        />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <ul
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{ top: menuPos.top, left: menuPos.left, width: menuPos.width }}
            className="dropdown-surface fixed z-50 max-h-56 overflow-y-auto"
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <li key={opt.value} role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                      isSelected
                        ? 'bg-accent/12 text-foreground'
                        : 'text-foreground/85 hover:bg-white/[0.06] hover:text-foreground'
                    }`}
                  >
                    <span className="truncate font-mono">{opt.label}</span>
                    {opt.detail && (
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {opt.detail}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>,
          document.body,
        )}
    </>
  );
}
