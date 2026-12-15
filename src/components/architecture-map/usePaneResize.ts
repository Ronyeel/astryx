import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export type ResizablePane = 'explorer' | 'inspector' | 'details';

const PANE_BOUNDS: Record<ResizablePane, readonly [number, number]> = {
  explorer: [160, 340],
  inspector: [240, 520],
  details: [200, 420],
};

export function usePaneResize() {
  const [explorerWidth, setExplorerWidth] = useState(210);
  const [inspectorWidth, setInspectorWidth] = useState(300);
  const [detailsWidth, setDetailsWidth] = useState(260);
  const resizeRef = useRef<{
    pane: ResizablePane;
    startX: number;
    startWidth: number;
    direction: 1 | -1;
  } | null>(null);

  const widths = {
    explorer: explorerWidth,
    inspector: inspectorWidth,
    details: detailsWidth,
  };

  const setPaneWidth = useCallback((pane: ResizablePane, width: number) => {
    const [min, max] = PANE_BOUNDS[pane];
    const next = Math.max(min, Math.min(max, width));
    if (pane === 'explorer') setExplorerWidth(next);
    else if (pane === 'inspector') setInspectorWidth(next);
    else setDetailsWidth(next);
  }, []);

  const resizeSeparator = (pane: ResizablePane, direction: 1 | -1) => {
    const [min, max] = PANE_BOUNDS[pane];
    return {
      role: 'separator' as const,
      tabIndex: 0,
      'aria-label': `Resize ${pane} panel`,
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': widths[pane],
      className: `absolute ${direction === 1 ? 'right-0' : 'left-0'} top-0 z-20 hidden h-full w-1.5 cursor-col-resize touch-none hover:bg-sky-300/50 focus-visible:bg-sky-300/50 xl:block`,
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeRef.current = {
          pane,
          startX: event.clientX,
          startWidth: widths[pane],
          direction,
        };
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
        const start = resizeRef.current;
        if (start?.pane === pane) {
          setPaneWidth(pane, start.startWidth + (event.clientX - start.startX) * start.direction);
        }
      },
      onPointerUp: () => {
        resizeRef.current = null;
      },
      onPointerCancel: () => {
        resizeRef.current = null;
      },
      onLostPointerCapture: () => {
        resizeRef.current = null;
      },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          const delta = (event.key === 'ArrowRight' ? 16 : -16) * direction;
          setPaneWidth(pane, widths[pane] + delta);
        }
      },
    };
  };

  return { explorerWidth, inspectorWidth, detailsWidth, resizeSeparator };
}
