import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';

export type ResizablePane = 'explorer' | 'inspector' | 'details';

const DEFAULT_WIDTHS: Record<ResizablePane, number> = {
  explorer: 200,
  inspector: 300,
  details: 310,
};

const PANE_BOUNDS: Record<ResizablePane, readonly [number, number]> = {
  explorer: [160, 380],
  inspector: [220, 840],
  details: [260, 540],
};

const MIN_MAP_WIDTH = 300;

interface PaneCollapseState {
  explorerCollapsed?: boolean;
  inspectorCollapsed?: boolean;
  detailsCollapsed?: boolean;
}

export function usePaneResize(collapsed: PaneCollapseState = {}) {
  const [explorerWidth, setExplorerWidth] = useState(DEFAULT_WIDTHS.explorer);
  const [inspectorWidth, setInspectorWidth] = useState(DEFAULT_WIDTHS.inspector);
  const [detailsWidth, setDetailsWidth] = useState(DEFAULT_WIDTHS.details);
  const [activePane, setActivePane] = useState<ResizablePane | null>(null);

  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  const widthsRef = useRef({
    explorer: explorerWidth,
    inspector: inspectorWidth,
    details: detailsWidth,
  });
  widthsRef.current = {
    explorer: explorerWidth,
    inspector: inspectorWidth,
    details: detailsWidth,
  };

  const dragRef = useRef<{
    pane: ResizablePane;
    startX: number;
    startWidth: number;
    direction: 1 | -1;
  } | null>(null);

  const clampPaneWidth = useCallback((pane: ResizablePane, rawWidth: number) => {
    const [min, hardMax] = PANE_BOUNDS[pane];
    const current = widthsRef.current;
    const state = collapsedRef.current;
    const otherPanesWidth =
      (pane === 'explorer' || state.explorerCollapsed ? 0 : current.explorer) +
      (pane === 'inspector' || state.inspectorCollapsed ? 0 : current.inspector) +
      (pane === 'details' || state.detailsCollapsed ? 0 : current.details);
    const viewportBudget =
      typeof window !== 'undefined'
        ? Math.max(min, window.innerWidth - otherPanesWidth - MIN_MAP_WIDTH)
        : hardMax;
    const max = Math.min(hardMax, viewportBudget);
    return Math.round(Math.max(min, Math.min(max, rawWidth)));
  }, []);

  const setPaneWidth = useCallback(
    (pane: ResizablePane, width: number) => {
      const next = clampPaneWidth(pane, width);
      if (pane === 'explorer') setExplorerWidth(next);
      else if (pane === 'inspector') setInspectorWidth(next);
      else setDetailsWidth(next);
    },
    [clampPaneWidth],
  );

  // Re-clamp pane widths whenever the viewport shrinks so Details never gets pushed off-screen.
  useEffect(() => {
    const handleViewportResize = () => {
      const vw = window.innerWidth;
      if (vw < 1280) return;
      const state = collapsedRef.current;
      const cur = widthsRef.current;
      const exp = state.explorerCollapsed ? 0 : cur.explorer;
      const ins = state.inspectorCollapsed ? 0 : cur.inspector;
      const det = state.detailsCollapsed ? 0 : cur.details;
      const overflow = exp + ins + det + MIN_MAP_WIDTH - vw;
      if (overflow <= 0) return;

      let remaining = overflow;
      if (!state.inspectorCollapsed && remaining > 0) {
        const shrink = Math.min(remaining, Math.max(0, cur.inspector - PANE_BOUNDS.inspector[0]));
        if (shrink > 0) {
          setInspectorWidth(cur.inspector - shrink);
          remaining -= shrink;
        }
      }
      if (!state.explorerCollapsed && remaining > 0) {
        const shrink = Math.min(remaining, Math.max(0, cur.explorer - PANE_BOUNDS.explorer[0]));
        if (shrink > 0) {
          setExplorerWidth(cur.explorer - shrink);
          remaining -= shrink;
        }
      }
      if (!state.detailsCollapsed && remaining > 0) {
        const shrink = Math.min(remaining, Math.max(0, cur.details - PANE_BOUNDS.details[0]));
        if (shrink > 0) {
          setDetailsWidth(cur.details - shrink);
        }
      }
    };
    handleViewportResize();
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  useEffect(() => {
    if (!activePane) return;

    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handlePointerMove = (event: globalThis.PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const nextWidth = drag.startWidth + (event.clientX - drag.startX) * drag.direction;
      setPaneWidth(drag.pane, nextWidth);
    };

    const stopDragging = () => {
      dragRef.current = null;
      setActivePane(null);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
    window.addEventListener('blur', stopDragging);

    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
      window.removeEventListener('blur', stopDragging);
    };
  }, [activePane, setPaneWidth]);

  const resizeSeparator = (pane: ResizablePane, direction: 1 | -1) => {
    const [min, max] = PANE_BOUNDS[pane];
    const currentWidth = widthsRef.current[pane];
    const isDragging = activePane === pane;

    return {
      role: 'separator' as const,
      tabIndex: 0,
      title: 'Drag to resize (double-click to reset)',
      'aria-label': `Resize ${pane} panel`,
      'aria-orientation': 'vertical' as const,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': currentWidth,
      className: `absolute ${direction === 1 ? 'right-0' : 'left-0'} top-0 z-30 hidden h-full w-2 cursor-col-resize select-none touch-none transition-colors xl:block ${
        isDragging ? 'bg-accent/70' : 'bg-transparent hover:bg-accent/45 focus-visible:bg-accent/55'
      }`,
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = {
          pane,
          startX: event.clientX,
          startWidth: widthsRef.current[pane],
          direction,
        };
        setActivePane(pane);
      },
      onDoubleClick: (event: MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        setPaneWidth(pane, DEFAULT_WIDTHS[pane]);
      },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          const delta = (event.key === 'ArrowRight' ? 20 : -20) * direction;
          setPaneWidth(pane, widthsRef.current[pane] + delta);
        } else if (event.key === 'Home') {
          event.preventDefault();
          setPaneWidth(pane, DEFAULT_WIDTHS[pane]);
        }
      },
    };
  };

  return { explorerWidth, inspectorWidth, detailsWidth, resizeSeparator };
}
