/**
 * Hardware-accelerated HTML5 2D Canvas renderer for the ASTRYX constellation map.
 *
 * Keeps camera, hover, and animation state in refs so pan, inertial coasting,
 * cursor-anchored damped wheel zoom, and hover blast-radius highlighting run at
 * 60+ FPS with zero React re-renders and 0% idle CPU usage.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import type { ClusterHalo, MapEdge, MapNode } from './types';
import { mapPalette } from './palette';

export type GraphViewport = {
  x: number;
  y: number;
  zoom: number;
};

export type GraphCanvasHandle = {
  fitView: (options?: {
    nodeIds?: string[];
    padding?: number;
    duration?: number;
    maxZoom?: number;
  }) => void;
  getViewport: () => GraphViewport;
  setViewport: (viewport: GraphViewport, duration?: number) => void;
  zoomBy: (factor: number) => void;
};

type GraphCanvasProps = {
  nodes: MapNode[];
  edges: MapEdge[];
  halos: ClusterHalo[];
  aiFocusNodeIds?: ReadonlySet<string>;
  onNodeClick: (node: MapNode) => void;
  onNodeDoubleClick: (node: MapNode) => void;
  onPaneClick: () => void;
};

const MIN_ZOOM = 0.06;
const MAX_ZOOM = 3.2;

type AmbientStar = {
  x: number;
  y: number;
  r: number;
  parallax: number;
  fill: string;
};

// Pre-computed 2-layer deterministic starfield (far dust + crisp foreground stars) for subtle cinematic parallax.
const AMBIENT_STARS: readonly AmbientStar[] = Array.from({ length: 105 }, (_, index) => {
  const frac = (n: number) => n - Math.floor(n);
  const x = frac(Math.sin(index * 127.1 + 311.7) * 43758.5453);
  const y = frac(Math.sin(index * 269.5 + 183.3) * 43758.5453);
  const s = frac(Math.sin(index * 419.2 + 71.9) * 43758.5453);
  const isNear = index < 34;
  const r = isNear ? (s > 0.72 ? 1.2 : 0.9) : 0.65;
  const alpha = isNear ? 0.14 + s * 0.18 : 0.06 + s * 0.1;
  const rgb = s > 0.86 ? '255, 241, 224' : s < 0.25 ? '191, 219, 254' : '226, 232, 240';
  return {
    x,
    y,
    r,
    parallax: isNear ? 0.1 : 0.035,
    fill: `rgba(${rgb}, ${alpha.toFixed(3)})`,
  };
});

type CameraAnim = {
  fromX: number;
  fromY: number;
  fromZoom: number;
  toX: number;
  toY: number;
  toZoom: number;
  startTime: number;
  duration: number;
};

type WheelTarget = {
  zoom: number;
  anchorX: number;
  anchorY: number;
  worldX: number;
  worldY: number;
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(125, 211, 252, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  { nodes, edges, halos, aiFocusNodeIds, onNodeClick, onNodeDoubleClick, onPaneClick },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Mutable scene state kept in refs so pan/zoom/hover never trigger React re-renders.
  const nodesRef = useRef<MapNode[]>(nodes);
  const edgesRef = useRef<MapEdge[]>(edges);
  const halosRef = useRef<ClusterHalo[]>(halos);
  const aiFocusNodeIdsRef = useRef<ReadonlySet<string> | undefined>(aiFocusNodeIds);
  const nodeMapRef = useRef<Map<string, MapNode>>(new Map());
  const adjacencyRef = useRef<Map<string, Set<string>>>(new Map());

  const callbacksRef = useRef({ onNodeClick, onNodeDoubleClick, onPaneClick });
  callbacksRef.current = { onNodeClick, onNodeDoubleClick, onPaneClick };

  const cameraRef = useRef<GraphViewport>({ x: 0, y: 0, zoom: 0.75 });
  const animRef = useRef<CameraAnim | null>(null);
  const wheelTargetRef = useRef<WheelTarget | null>(null);
  const inertiaRef = useRef<{ vx: number; vy: number; lastTime: number }>({
    vx: 0,
    vy: 0,
    lastTime: 0,
  });
  const lastFrameTimeRef = useRef(0);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const prefersReducedMotionRef = useRef(
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const hoveredIdRef = useRef<string | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    camStartX: number;
    camStartY: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    camStartX: 0,
    camStartY: 0,
  });
  const rafRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => undefined);

  const scheduleDraw = () => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      drawRef.current();
    });
  };

  // Update indexed lookup tables whenever graph data changes.
  useEffect(() => {
    nodesRef.current = nodes;
    edgesRef.current = edges;
    halosRef.current = halos;

    const map = new Map<string, MapNode>();
    for (let i = 0; i < nodes.length; i += 1) {
      map.set(nodes[i].id, nodes[i]);
    }
    nodeMapRef.current = map;

    const adj = new Map<string, Set<string>>();
    for (let i = 0; i < edges.length; i += 1) {
      const edge = edges[i];
      if (edge.kind === 'contains') continue;
      let fromSet = adj.get(edge.source);
      if (!fromSet) {
        fromSet = new Set();
        adj.set(edge.source, fromSet);
      }
      fromSet.add(edge.target);

      let toSet = adj.get(edge.target);
      if (!toSet) {
        toSet = new Set();
        adj.set(edge.target, toSet);
      }
      toSet.add(edge.source);
    }
    adjacencyRef.current = adj;

    if (hoveredIdRef.current && !map.has(hoveredIdRef.current)) {
      hoveredIdRef.current = null;
    }
    scheduleDraw();
  }, [nodes, edges, halos]);

  useEffect(() => {
    aiFocusNodeIdsRef.current = aiFocusNodeIds;
    scheduleDraw();
  }, [aiFocusNodeIds]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      prefersReducedMotionRef.current = mq.matches;
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const animateCameraToRef = useRef<(target: GraphViewport, duration?: number) => void>(
    () => undefined,
  );
  const animateCameraTo = (target: GraphViewport, duration = 220) => {
    wheelTargetRef.current = null;
    inertiaRef.current.vx = 0;
    inertiaRef.current.vy = 0;
    const nextZoom = clamp(target.zoom, MIN_ZOOM, MAX_ZOOM);
    if (duration <= 0) {
      animRef.current = null;
      cameraRef.current = { x: target.x, y: target.y, zoom: nextZoom };
      scheduleDraw();
      return;
    }
    const current = cameraRef.current;
    animRef.current = {
      fromX: current.x,
      fromY: current.y,
      fromZoom: current.zoom,
      toX: target.x,
      toY: target.y,
      toZoom: nextZoom,
      startTime: performance.now(),
      duration,
    };
    scheduleDraw();
  };
  animateCameraToRef.current = animateCameraTo;

  const computeFitViewport = (
    nodeIds?: string[],
    padding = 0.14,
    maxZoom = 1.6,
  ): GraphViewport | null => {
    const { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) return null;

    const allNodes = nodesRef.current;
    let targetNodes = allNodes;
    if (nodeIds && nodeIds.length > 0) {
      const lookup = nodeMapRef.current;
      const subset: MapNode[] = [];
      for (const id of nodeIds) {
        const node = lookup.get(id);
        if (node) subset.push(node);
      }
      if (subset.length > 0) targetNodes = subset;
    }
    if (targetNodes.length === 0) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < targetNodes.length; i += 1) {
      const node = targetNodes[i];
      const pad = node.radius + 24;
      if (node.x - pad < minX) minX = node.x - pad;
      if (node.y - pad < minY) minY = node.y - pad;
      if (node.x + pad > maxX) maxX = node.x + pad;
      if (node.y + pad > maxY) maxY = node.y + pad;
    }

    const spanX = Math.max(120, maxX - minX);
    const spanY = Math.max(120, maxY - minY);
    const usableW = width * (1 - padding * 2);
    const usableH = height * (1 - padding * 2);
    const zoom = clamp(Math.min(usableW / spanX, usableH / spanY), MIN_ZOOM, maxZoom);
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    return {
      x: width / 2 - centerX * zoom,
      y: height / 2 - centerY * zoom,
      zoom,
    };
  };

  useImperativeHandle(ref, () => ({
    fitView: (options) => {
      const vp = computeFitViewport(
        options?.nodeIds,
        options?.padding ?? 0.14,
        options?.maxZoom ?? 1.6,
      );
      if (vp) animateCameraTo(vp, options?.duration ?? 220);
    },
    getViewport: () => ({ ...cameraRef.current }),
    setViewport: (viewport, duration = 220) => {
      animateCameraTo(viewport, duration);
    },
    zoomBy: (factor) => {
      const { width, height } = sizeRef.current;
      const aiFocusIds = aiFocusNodeIdsRef.current;
      const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
      const prefersReducedMotion = prefersReducedMotionRef.current;
      if (hasAiPulse && !prefersReducedMotion) {
        scheduleDraw();
      }

      const cam = cameraRef.current;
      const nextZoom = clamp(cam.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      const cx = width / 2;
      const cy = height / 2;
      const worldX = (cx - cam.x) / cam.zoom;
      const worldY = (cy - cam.y) / cam.zoom;
      animateCameraTo(
        {
          x: cx - worldX * nextZoom,
          y: cy - worldY * nextZoom,
          zoom: nextZoom,
        },
        160,
      );
    },
  }));

  // Main render function
  drawRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const { width, height, dpr } = sizeRef.current;
    if (width <= 0 || height <= 0) return;

    const now = performance.now();
    const dt = lastFrameTimeRef.current > 0 ? Math.min(40, now - lastFrameTimeRef.current) : 16.67;
    lastFrameTimeRef.current = now;

    // Advance camera animation, smooth wheel zoom, or pan inertia
    const anim = animRef.current;
    if (anim) {
      const elapsed = now - anim.startTime;
      const t = clamp(elapsed / anim.duration, 0, 1);
      const k = easeOutCubic(t);
      cameraRef.current = {
        x: anim.fromX + (anim.toX - anim.fromX) * k,
        y: anim.fromY + (anim.toY - anim.fromY) * k,
        zoom: anim.fromZoom + (anim.toZoom - anim.fromZoom) * k,
      };
      if (t >= 1) {
        animRef.current = null;
      } else {
        scheduleDraw();
      }
    } else {
      let keepAnimating = false;

      // Smooth damped wheel zoom anchored to cursor
      const wt = wheelTargetRef.current;
      if (wt) {
        const aiFocusIds = aiFocusNodeIdsRef.current;
        const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
        const prefersReducedMotion = prefersReducedMotionRef.current;
        if (hasAiPulse && !prefersReducedMotion) {
          scheduleDraw();
        }

        const cam = cameraRef.current;
        const alpha = 1 - Math.exp(-dt * 0.022);
        const nextZoom = cam.zoom + (wt.zoom - cam.zoom) * alpha;
        if (Math.abs(wt.zoom - nextZoom) / Math.max(wt.zoom, 0.01) < 0.0015) {
          cameraRef.current = {
            x: wt.anchorX - wt.worldX * wt.zoom,
            y: wt.anchorY - wt.worldY * wt.zoom,
            zoom: wt.zoom,
          };
          wheelTargetRef.current = null;
        } else {
          cameraRef.current = {
            x: wt.anchorX - wt.worldX * nextZoom,
            y: wt.anchorY - wt.worldY * nextZoom,
            zoom: nextZoom,
          };
          keepAnimating = true;
        }
      }

      // Smooth time-normalized momentum coast after drag release
      const inertia = inertiaRef.current;
      if (!dragRef.current.active && (Math.abs(inertia.vx) > 0.03 || Math.abs(inertia.vy) > 0.03)) {
        const aiFocusIds = aiFocusNodeIdsRef.current;
        const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
        const prefersReducedMotion = prefersReducedMotionRef.current;
        if (hasAiPulse && !prefersReducedMotion) {
          scheduleDraw();
        }

        const cam = cameraRef.current;
        cameraRef.current = {
          ...cam,
          x: cam.x + inertia.vx * dt,
          y: cam.y + inertia.vy * dt,
        };
        const decay = Math.pow(0.9, dt / 16.67);
        inertia.vx *= decay;
        inertia.vy *= decay;
        if (Math.hypot(inertia.vx, inertia.vy) < 0.04) {
          inertia.vx = 0;
          inertia.vy = 0;
        } else {
          keepAnimating = true;
        }
      }

      if (keepAnimating) {
        scheduleDraw();
      } else {
        lastFrameTimeRef.current = 0;
      }
    }

    const aiFocusIds = aiFocusNodeIdsRef.current;
    const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
    const prefersReducedMotion = prefersReducedMotionRef.current;
    if (hasAiPulse && !prefersReducedMotion) {
      scheduleDraw();
    }

    const cam = cameraRef.current;
    const zoom = cam.zoom;
    const allNodes = nodesRef.current;
    const allEdges = edgesRef.current;
    const allHalos = halosRef.current;
    const nodeMap = nodeMapRef.current;
    const hoveredId = hoveredIdRef.current;
    const hoveredNeighbors = hoveredId ? (adjacencyRef.current.get(hoveredId) ?? null) : null;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Subtle deep-sky observatory vignette + faint 12-house ecliptic astrolabe + parallax starfield
    const bgGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.45,
      Math.min(width, height) * 0.08,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.78,
    );
    bgGrad.addColorStop(0, '#0e1017');
    bgGrad.addColorStop(1, '#08090d');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Whisper-thin zodiac ecliptic astrolabe rings (12 houses at 30-degree intervals)
    const astroCx = width * 0.5 + ((cam.x * 0.02) % 60);
    const astroCy = height * 0.5 + ((cam.y * 0.02) % 60);
    const outerRadius = Math.min(width, height) * 0.44;
    const innerRadius = outerRadius * 0.72;
    ctx.save();
    ctx.strokeStyle = 'rgba(212, 176, 114, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(astroCx, astroCy, outerRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(astroCx, astroCy, innerRadius, 0, Math.PI * 2);
    ctx.stroke();
    for (let house = 0; house < 12; house += 1) {
      const angle = (house * Math.PI) / 6;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const tickInner = house % 3 === 0 ? outerRadius - 14 : outerRadius - 8;
      ctx.beginPath();
      ctx.moveTo(astroCx + cos * tickInner, astroCy + sin * tickInner);
      ctx.lineTo(astroCx + cos * (outerRadius + 4), astroCy + sin * (outerRadius + 4));
      ctx.stroke();
    }
    ctx.restore();

    for (let i = 0; i < AMBIENT_STARS.length; i += 1) {
      const star = AMBIENT_STARS[i];
      const sx = (((star.x * width + cam.x * star.parallax) % width) + width) % width;
      const sy = (((star.y * height + cam.y * star.parallax) % height) + height) % height;
      ctx.fillStyle = star.fill;
      ctx.beginPath();
      ctx.arc(sx, sy, star.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Visible world bounds for frustum culling
    const viewMinX = -cam.x / zoom - 120;
    const viewMaxX = (width - cam.x) / zoom + 120;
    const viewMinY = -cam.y / zoom - 120;
    const viewMaxY = (height - cam.y) / zoom + 120;

    // 2. World-space pass: Subtle monochrome constellation region rings (no rainbow blobs)
    ctx.save();
    ctx.translate(cam.x, cam.y);
    ctx.scale(zoom, zoom);

    for (let i = 0; i < allHalos.length; i += 1) {
      const halo = allHalos[i];
      if (
        halo.x + halo.radius < viewMinX ||
        halo.x - halo.radius > viewMaxX ||
        halo.y + halo.radius < viewMinY ||
        halo.y - halo.radius > viewMaxY
      ) {
        continue;
      }
      ctx.beginPath();
      ctx.arc(halo.x, halo.y, halo.radius, 0, Math.PI * 2);
      ctx.fillStyle = hoveredId ? 'rgba(212, 176, 114, 0.01)' : 'rgba(212, 176, 114, 0.018)';
      ctx.fill();
      ctx.lineWidth = Math.max(0.75 / zoom, 0.75);
      ctx.strokeStyle = hoveredId ? 'rgba(212, 176, 114, 0.035)' : 'rgba(212, 176, 114, 0.07)';
      ctx.stroke();
    }

    // 3. World-space pass: Edges (frustum-culled, directional gradients on highlighted links, dashed re-exports)
    const invZoom = 1 / zoom;
    const drawEdge = (
      edge: MapEdge,
      alpha: number,
      lineWidth: number,
      withArrow: boolean,
      emphasized: boolean,
    ) => {
      const src = nodeMap.get(edge.source);
      const tgt = nodeMap.get(edge.target);
      if (!src || !tgt) return;

      // Frustum cull segment bounding box
      const eMinX = src.x < tgt.x ? src.x : tgt.x;
      const eMaxX = src.x > tgt.x ? src.x : tgt.x;
      const eMinY = src.y < tgt.y ? src.y : tgt.y;
      const eMaxY = src.y > tgt.y ? src.y : tgt.y;
      if (eMaxX < viewMinX || eMinX > viewMaxX || eMaxY < viewMinY || eMinY > viewMaxY) {
        return;
      }

      const dx = tgt.x - src.x;
      const dy = tgt.y - src.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) return;

      const ux = dx / dist;
      const uy = dy / dist;
      const startX = src.x + ux * (src.radius + 1.5);
      const startY = src.y + uy * (src.radius + 1.5);
      const arrowGap = withArrow ? Math.min(7, 4.5 + 2 * invZoom) : 1.5;
      const endX = tgt.x - ux * (tgt.radius + arrowGap);
      const endY = tgt.y - uy * (tgt.radius + arrowGap);

      ctx.globalAlpha = emphasized ? 1 : alpha;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';

      if (edge.kind === 'reexport') {
        const dash = clamp(5 * invZoom, 3, 12);
        ctx.setLineDash([dash, dash * 0.7]);
      } else if (edge.kind === 'contains' && zoom >= 0.45) {
        const dot = clamp(2 * invZoom, 1.5, 5);
        ctx.setLineDash([dot, dot * 1.6]);
      } else {
        ctx.setLineDash([]);
      }

      if (emphasized && edge.directed && dist > 16) {
        const grad = ctx.createLinearGradient(startX, startY, endX, endY);
        grad.addColorStop(0, hexToRgba(edge.color, 0.35));
        grad.addColorStop(0.55, hexToRgba(edge.color, 0.78));
        grad.addColorStop(1, hexToRgba(edge.color, 0.98));
        ctx.strokeStyle = grad;
      } else {
        ctx.strokeStyle = edge.color;
      }

      ctx.beginPath();
      ctx.moveTo(startX, startY);

      if (edge.directed && dist > 26) {
        const curve = clamp(dist * 0.095, 6, 32);
        const mx = (startX + endX) * 0.5 - uy * curve;
        const my = (startY + endY) * 0.5 + ux * curve;
        ctx.quadraticCurveTo(mx, my, endX, endY);
        ctx.stroke();

        if (withArrow) {
          ctx.setLineDash([]);
          const angle = Math.atan2(endY - my, endX - mx);
          const arrowLen = clamp(6.5 * invZoom * 0.55 + 3.5, 4.8, 10.5);
          ctx.fillStyle = emphasized ? hexToRgba(edge.color, 0.98) : edge.color;
          ctx.beginPath();
          ctx.moveTo(endX + Math.cos(angle) * 2.2, endY + Math.sin(angle) * 2.2);
          ctx.lineTo(
            endX - Math.cos(angle - 0.38) * arrowLen,
            endY - Math.sin(angle - 0.38) * arrowLen,
          );
          ctx.lineTo(
            endX - Math.cos(angle + 0.38) * arrowLen,
            endY - Math.sin(angle + 0.38) * arrowLen,
          );
          ctx.closePath();
          ctx.fill();
        }
      } else {
        ctx.lineTo(endX, endY);
        ctx.stroke();
      }
    };

    const highlightedEdges: MapEdge[] = [];
    for (let i = 0; i < allEdges.length; i += 1) {
      const edge = allEdges[i];
      const isHoverConnected =
        hoveredId !== null && (edge.source === hoveredId || edge.target === hoveredId);
      if (edge.highlighted || isHoverConnected) {
        highlightedEdges.push(edge);
        continue;
      }
      const alpha = hoveredId ? Math.min(edge.opacity, 0.04) : edge.opacity;
      const lw = clamp(edge.width * invZoom * 0.8, 0.45, 2.2);
      const showArrow = edge.directed && zoom >= 0.58 && alpha >= 0.24;
      drawEdge(edge, alpha, lw, showArrow, false);
    }

    // Draw highlighted / hover-connected edges on top with crisp directional flow gradients
    for (let i = 0; i < highlightedEdges.length; i += 1) {
      const edge = highlightedEdges[i];
      const lw = clamp((edge.highlighted ? 2.1 : 1.65) * invZoom, 1.0, 3.6);
      drawEdge(edge, 0.95, lw, edge.directed, true);
    }

    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // 4. World-space pass: Crisp, restrained constellation nodes
    const drawNode = (node: MapNode, isHovered: boolean, isHoverNeighbor: boolean) => {
      if (
        node.x + node.radius * 2.5 < viewMinX ||
        node.x - node.radius * 2.5 > viewMaxX ||
        node.y + node.radius * 2.5 < viewMinY ||
        node.y - node.radius * 2.5 > viewMaxY
      ) {
        return;
      }

      const isDimmed = hoveredId
        ? !isHovered && !isHoverNeighbor && !node.selected
        : Boolean(node.dimmed);
      const r = node.radius;
      const tint = node.selected ? mapPalette.selected : node.color;

      ctx.globalAlpha = isDimmed ? 0.14 : 1;

      if (node.data.kind === 'folder') {
        const d = r * 1.05;
        if (node.selected || isHovered) {
          ctx.beginPath();
          ctx.arc(node.x, node.y, d + Math.max(3, 3.5 * invZoom), 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(tint, 0.16);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(node.x, node.y - d);
        ctx.lineTo(node.x + d, node.y);
        ctx.lineTo(node.x, node.y + d);
        ctx.lineTo(node.x - d, node.y);
        ctx.closePath();
        ctx.fillStyle = '#11141b';
        ctx.fill();
        ctx.lineWidth = Math.max(1, (node.selected || isHovered ? 1.8 : 1.15) * invZoom * 0.7);
        ctx.strokeStyle = isHovered ? '#e2e8f0' : tint;
        ctx.stroke();
      } else {
        if (node.selected || isHovered) {
          ctx.beginPath();
          ctx.arc(node.x, node.y, r + Math.max(3.5, 4 * invZoom), 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(tint, 0.18);
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isHovered && !node.selected ? '#e2e8f0' : tint;
        ctx.fill();
        ctx.lineWidth = Math.max(0.8, 1.1 * invZoom * 0.65);
        ctx.strokeStyle = '#0b0d11';
        ctx.stroke();
      }
    };

    const topNodes: Array<{ node: MapNode; isHovered: boolean; isHoverNeighbor: boolean }> = [];
    for (let i = 0; i < allNodes.length; i += 1) {
      const node = allNodes[i];
      const isHovered = node.id === hoveredId;
      const isHoverNeighbor = Boolean(hoveredNeighbors?.has(node.id));
      if (node.selected || isHovered || isHoverNeighbor || node.highlighted) {
        topNodes.push({ node, isHovered, isHoverNeighbor });
        continue;
      }
      drawNode(node, false, false);
    }
    for (let i = 0; i < topNodes.length; i += 1) {
      const item = topNodes[i];
      drawNode(item.node, item.isHovered, item.isHoverNeighbor);
    }

    // 4b. Calm node blink/pulse on files/folders currently being read (zero idle CPU)
    if (aiFocusIds && aiFocusIds.size > 0) {
      const wave = prefersReducedMotion
        ? 0.55
        : 0.25 + 0.55 * (0.5 - 0.5 * Math.cos((performance.now() / 1200) * Math.PI * 2));
      ctx.globalAlpha = 1;
      for (const targetId of aiFocusIds) {
        const targetNode = nodeMap.get(targetId);
        if (!targetNode) continue;
        const baseR = targetNode.radius;
        ctx.beginPath();
        ctx.arc(targetNode.x, targetNode.y, baseR + 4.5 * invZoom, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(1.1, 1.4 * invZoom);
        ctx.strokeStyle = `rgba(226, 232, 240, ${wave.toFixed(3)})`;
        ctx.stroke();
      }
    }

    ctx.restore();
    ctx.globalAlpha = 1;

    // 5. Screen-space pass: Crisp non-overlapping LOD Labels
    const placedBoxes: Array<[number, number, number, number]> = [];
    const overlapsExisting = (x1: number, y1: number, x2: number, y2: number): boolean => {
      for (let i = 0; i < placedBoxes.length; i += 1) {
        const b = placedBoxes[i];
        if (x1 < b[2] && x2 > b[0] && y1 < b[3] && y2 > b[1]) return true;
      }
      return false;
    };

    // 5a. Quiet cluster labels when zoomed out (plain floating text with dark halo, no pills)
    if (zoom < 0.85 && allHalos.length > 0 && !hoveredId) {
      ctx.font = '500 11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (let i = 0; i < allHalos.length; i += 1) {
        const halo = allHalos[i];
        const sx = halo.x * zoom + cam.x;
        const sy = (halo.y - halo.radius) * zoom + cam.y - 10;
        if (sx < -80 || sx > width + 80 || sy < -20 || sy > height + 20) continue;
        const text = halo.label;
        const tw = ctx.measureText(text).width + 8;
        const x1 = sx - tw / 2;
        const y1 = sy - 8;
        const x2 = sx + tw / 2;
        const y2 = sy + 8;
        if (overlapsExisting(x1, y1, x2, y2)) continue;
        placedBoxes.push([x1, y1, x2, y2]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(11, 13, 17, 0.9)';
        ctx.strokeText(text, sx, sy);
        ctx.fillStyle = 'rgba(156, 163, 175, 0.78)';
        ctx.fillText(text, sx, sy);
      }
    }

    // 5b. Node labels (priority-sorted: hovered/selected > neighbors > high-degree hubs > rest)
    const labelCandidates: Array<{ node: MapNode; score: number; forcePill: boolean }> = [];
    const showAllNodeLabels = zoom >= 0.72 || allNodes.length <= 45;
    const showHubLabels = zoom >= 0.35;

    for (let i = 0; i < allNodes.length; i += 1) {
      const node = allNodes[i];
      const isHovered = node.id === hoveredId;
      const isHoverNeighbor = Boolean(hoveredNeighbors?.has(node.id));
      const isImportant = Boolean(
        node.selected || isHovered || isHoverNeighbor || node.highlighted,
      );

      if (!isImportant) {
        if (hoveredId) continue;
        if (node.dimmed) continue;
        if (!showAllNodeLabels && !(showHubLabels && node.priority >= 28)) continue;
      }

      const sx = node.x * zoom + cam.x;
      const sy = node.y * zoom + cam.y;
      if (sx < -120 || sx > width + 120 || sy < -30 || sy > height + 30) continue;

      const score = isHovered
        ? 10000
        : node.selected
          ? 9000
          : isHoverNeighbor
            ? 5000 + node.priority
            : node.highlighted
              ? 4000 + node.priority
              : node.priority;
      labelCandidates.push({ node, score, forcePill: isImportant });
    }

    labelCandidates.sort((a, b) => b.score - a.score);
    const maxLabels = hoveredId ? 28 : zoom >= 0.9 ? 110 : 48;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let drawnLabels = 0;

    for (let i = 0; i < labelCandidates.length && drawnLabels < maxLabels; i += 1) {
      const { node } = labelCandidates[i];
      const isHovered = node.id === hoveredId;
      const sx = node.x * zoom + cam.x;
      const sy = node.y * zoom + cam.y;
      const offsetX = node.radius * zoom + 7;
      const lx = sx + offsetX;
      const ly = sy;

      ctx.font =
        isHovered || node.selected
          ? '500 12px Inter, system-ui, sans-serif'
          : '400 11px Inter, system-ui, sans-serif';

      const text = node.label;
      const tw = ctx.measureText(text).width;
      const x1 = lx - 3;
      const y1 = ly - 8;
      const x2 = lx + tw + 3;
      const y2 = ly + 8;

      if (!isHovered && !node.selected && overlapsExisting(x1, y1, x2, y2)) continue;
      placedBoxes.push([x1, y1, x2, y2]);
      drawnLabels += 1;

      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(11, 13, 17, 0.92)';
      ctx.strokeText(text, lx, ly);
      ctx.fillStyle = isHovered || node.selected ? '#f8fafc' : '#b8c0ce';
      ctx.fillText(text, lx, ly);
    }

    // 5c. Quiet single-line detail under hovered node
    if (hoveredId) {
      const hovered = nodeMap.get(hoveredId);
      if (hovered) {
        const sx = hovered.x * zoom + cam.x;
        const sy = hovered.y * zoom + cam.y + hovered.radius * zoom + 16;
        const detail =
          hovered.data.kind === 'file'
            ? hovered.sublabel && hovered.sublabel !== '(root)'
              ? `${hovered.sublabel} (${hovered.data.file.inDegree} in, ${hovered.data.file.outDegree} out)`
              : `${hovered.data.file.inDegree} in, ${hovered.data.file.outDegree} out`
            : `${hovered.data.path} (${hovered.data.fileCount} ${hovered.data.fileCount === 1 ? 'file' : 'files'})`;
        ctx.font = '400 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(detail).width + 12;
        const bx = clamp(sx - tw / 2, 8, Math.max(8, width - tw - 8));
        const by = clamp(sy, 8, Math.max(8, height - 26));
        ctx.fillStyle = 'rgba(17, 20, 27, 0.94)';
        ctx.beginPath();
        ctx.roundRect(bx, by, tw, 20, 4);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(46, 53, 70, 0.9)';
        ctx.stroke();
        ctx.fillStyle = '#9ca3af';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(detail, bx + 6, by + 10);
      }
    }
  };

  // Hit-test world coordinates against nodes (reverse priority so top/selected nodes win)
  const hitTestNode = useCallback((screenX: number, screenY: number): MapNode | null => {
    const cam = cameraRef.current;
    const wx = (screenX - cam.x) / cam.zoom;
    const wy = (screenY - cam.y) / cam.zoom;
    const minHitRadius = 10 / cam.zoom;
    const allNodes = nodesRef.current;

    let best: MapNode | null = null;
    let bestDistSq = Infinity;
    for (let i = allNodes.length - 1; i >= 0; i -= 1) {
      const node = allNodes[i];
      const hitR = Math.max(node.radius + 3 / cam.zoom, minHitRadius);
      const dx = wx - node.x;
      const dy = wy - node.y;
      const dSq = dx * dx + dy * dy;
      if (dSq <= hitR * hitR) {
        if (node.selected) return node;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = node;
        }
      }
    }
    return best;
  }, []);

  // ResizeObserver & pointer/wheel listeners
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      if (
        sizeRef.current.width === w &&
        sizeRef.current.height === h &&
        sizeRef.current.dpr === dpr
      ) {
        return;
      }
      sizeRef.current = { width: w, height: h, dpr };
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      scheduleDraw();
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      animRef.current = null;
      inertiaRef.current.vx = 0;
      inertiaRef.current.vy = 0;

      const rect = canvas.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const aiFocusIds = aiFocusNodeIdsRef.current;
      const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
      const prefersReducedMotion = prefersReducedMotionRef.current;
      if (hasAiPulse && !prefersReducedMotion) {
        scheduleDraw();
      }

      const cam = cameraRef.current;

      // Normalize mouse wheel vs trackpad pinch/scroll and glide smoothly into target zoom
      const delta = event.deltaMode === 1 ? event.deltaY * 22 : event.deltaY;
      const sensitivity = event.ctrlKey ? 0.006 : 0.0018;
      const factor = Math.exp(-delta * sensitivity);
      const baseZoom = wheelTargetRef.current?.zoom ?? cam.zoom;
      const targetZoom = clamp(baseZoom * factor, MIN_ZOOM, MAX_ZOOM);

      const worldX = (mx - cam.x) / cam.zoom;
      const worldY = (my - cam.y) / cam.zoom;
      wheelTargetRef.current = {
        zoom: targetZoom,
        anchorX: mx,
        anchorY: my,
        worldX,
        worldY,
      };
      scheduleDraw();
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.button !== 1) return;
      if (event.button === 1) event.preventDefault();
      animRef.current = null;
      wheelTargetRef.current = null;
      inertiaRef.current.vx = 0;
      inertiaRef.current.vy = 0;
      canvas.setPointerCapture(event.pointerId);

      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      activePointersRef.current.set(event.pointerId, { x: px, y: py });

      if (activePointersRef.current.size === 2) {
        const pts = [...activePointersRef.current.values()];
        pinchRef.current = {
          dist: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
          midX: (pts[0].x + pts[1].x) * 0.5,
          midY: (pts[0].y + pts[1].y) * 0.5,
        };
        dragRef.current.active = false;
        dragRef.current.moved = true;
        if (hoveredIdRef.current !== null) hoveredIdRef.current = null;
        return;
      }

      const now = performance.now();
      dragRef.current = {
        active: true,
        moved: false,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastTime: now,
        camStartX: cameraRef.current.x,
        camStartY: cameraRef.current.y,
      };
      canvas.style.cursor = 'grabbing';
    };

    const onPointerMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;

      if (activePointersRef.current.has(event.pointerId)) {
        activePointersRef.current.set(event.pointerId, { x: mx, y: my });
      }

      if (activePointersRef.current.size >= 2 && pinchRef.current) {
        const pts = [...activePointersRef.current.values()];
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const midX = (pts[0].x + pts[1].x) * 0.5;
        const midY = (pts[0].y + pts[1].y) * 0.5;
        const prev = pinchRef.current;

        const aiFocusIds = aiFocusNodeIdsRef.current;
        const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
        const prefersReducedMotion = prefersReducedMotionRef.current;
        if (hasAiPulse && !prefersReducedMotion) {
          scheduleDraw();
        }

        const cam = cameraRef.current;
        const scaleFactor = dist / prev.dist;
        const nextZoom = clamp(cam.zoom * scaleFactor, MIN_ZOOM, MAX_ZOOM);
        const worldX = (prev.midX - cam.x) / cam.zoom;
        const worldY = (prev.midY - cam.y) / cam.zoom;

        cameraRef.current = {
          x: midX - worldX * nextZoom,
          y: midY - worldY * nextZoom,
          zoom: nextZoom,
        };
        pinchRef.current = { dist, midX, midY };
        scheduleDraw();
        return;
      }

      if (dragRef.current.active) {
        const dx = event.clientX - dragRef.current.startX;
        const dy = event.clientY - dragRef.current.startY;
        if (!dragRef.current.moved && dx * dx + dy * dy > 16) {
          dragRef.current.moved = true;
          if (hoveredIdRef.current !== null) hoveredIdRef.current = null;
        }
        if (dragRef.current.moved) {
          const now = performance.now();
          const dt = Math.max(1, now - dragRef.current.lastTime);
          const stepX = event.clientX - dragRef.current.lastX;
          const stepY = event.clientY - dragRef.current.lastY;
          // Exponentially smoothed velocity (px/ms) for natural throw inertia
          const instVx = clamp(stepX / dt, -3.5, 3.5);
          const instVy = clamp(stepY / dt, -3.5, 3.5);
          inertiaRef.current.vx = inertiaRef.current.vx * 0.55 + instVx * 0.45;
          inertiaRef.current.vy = inertiaRef.current.vy * 0.55 + instVy * 0.45;
          inertiaRef.current.lastTime = now;

          dragRef.current.lastX = event.clientX;
          dragRef.current.lastY = event.clientY;
          dragRef.current.lastTime = now;

          cameraRef.current = {
            ...cameraRef.current,
            x: dragRef.current.camStartX + dx,
            y: dragRef.current.camStartY + dy,
          };
          scheduleDraw();
        }
        return;
      }

      // Skip hit-testing while coasting at speed for locked 60/120fps
      if (Math.hypot(inertiaRef.current.vx, inertiaRef.current.vy) > 0.35) return;

      const hit = hitTestNode(mx, my);
      const nextHoveredId = hit?.id ?? null;
      if (hoveredIdRef.current !== nextHoveredId) {
        hoveredIdRef.current = nextHoveredId;
        canvas.style.cursor = nextHoveredId ? 'pointer' : 'grab';
        scheduleDraw();
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      activePointersRef.current.delete(event.pointerId);
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }

      if (pinchRef.current) {
        if (activePointersRef.current.size < 2) {
          pinchRef.current = null;
        }
        return;
      }

      if (!dragRef.current.active) return;
      const wasMoved = dragRef.current.moved;
      dragRef.current.active = false;

      // Drop stale inertia if the user paused before releasing
      if (!wasMoved || performance.now() - inertiaRef.current.lastTime > 65) {
        inertiaRef.current.vx = 0;
        inertiaRef.current.vy = 0;
      } else if (Math.hypot(inertiaRef.current.vx, inertiaRef.current.vy) > 0.08) {
        lastFrameTimeRef.current = performance.now();
        scheduleDraw();
      }

      const rect = canvas.getBoundingClientRect();
      const hit = hitTestNode(event.clientX - rect.left, event.clientY - rect.top);
      canvas.style.cursor = hit ? 'pointer' : 'grab';

      if (!wasMoved && event.button === 0) {
        if (hit) {
          callbacksRef.current.onNodeClick(hit);
        } else {
          callbacksRef.current.onPaneClick();
        }
      }
    };

    const onPointerLeave = () => {
      if (!dragRef.current.active && hoveredIdRef.current !== null) {
        hoveredIdRef.current = null;
        canvas.style.cursor = 'grab';
        scheduleDraw();
      }
    };

    const onDoubleClick = (event: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const hit = hitTestNode(event.clientX - rect.left, event.clientY - rect.top);
      if (hit) {
        callbacksRef.current.onNodeDoubleClick(hit);
      } else {
        const vp = computeFitViewport(undefined, 0.14, 1.6);
        if (vp) animateCameraToRef.current(vp, 260);
      }
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('dblclick', onDoubleClick);

    return () => {
      observer.disconnect();
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('dblclick', onDoubleClick);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [hitTestNode]);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden">
      <canvas
        ref={canvasRef}
        className="block h-full w-full cursor-grab touch-none"
        aria-label="Interactive file dependency graph"
      />
      <div
        className="absolute bottom-3 left-3 z-10 flex flex-col overflow-hidden rounded-md border border-border bg-card/90 shadow-md backdrop-blur-sm"
        aria-label="Map zoom controls"
      >
        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => {
            const { width, height } = sizeRef.current;
            const aiFocusIds = aiFocusNodeIdsRef.current;
            const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
            const prefersReducedMotion = prefersReducedMotionRef.current;
            if (hasAiPulse && !prefersReducedMotion) {
              scheduleDraw();
            }

            const cam = cameraRef.current;
            const nextZoom = clamp(cam.zoom * 1.35, MIN_ZOOM, MAX_ZOOM);
            const cx = width / 2;
            const cy = height / 2;
            const worldX = (cx - cam.x) / cam.zoom;
            const worldY = (cy - cam.y) / cam.zoom;
            animateCameraTo(
              { x: cx - worldX * nextZoom, y: cy - worldY * nextZoom, zoom: nextZoom },
              150,
            );
          }}
          className="flex h-9 w-9 items-center justify-center border-b border-border text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground sm:h-7 sm:w-7"
        >
          +
        </button>
        <button
          type="button"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => {
            const { width, height } = sizeRef.current;
            const aiFocusIds = aiFocusNodeIdsRef.current;
            const hasAiPulse = Boolean(aiFocusIds && aiFocusIds.size > 0);
            const prefersReducedMotion = prefersReducedMotionRef.current;
            if (hasAiPulse && !prefersReducedMotion) {
              scheduleDraw();
            }

            const cam = cameraRef.current;
            const nextZoom = clamp(cam.zoom / 1.35, MIN_ZOOM, MAX_ZOOM);
            const cx = width / 2;
            const cy = height / 2;
            const worldX = (cx - cam.x) / cam.zoom;
            const worldY = (cy - cam.y) / cam.zoom;
            animateCameraTo(
              { x: cx - worldX * nextZoom, y: cy - worldY * nextZoom, zoom: nextZoom },
              150,
            );
          }}
          className="flex h-9 w-9 items-center justify-center border-b border-border text-sm text-muted-foreground transition-colors hover:bg-background hover:text-foreground sm:h-7 sm:w-7"
        >
          −
        </button>
        <button
          type="button"
          title="Fit graph to view"
          aria-label="Fit graph to view"
          onClick={() => {
            const vp = computeFitViewport(undefined, 0.14, 1.6);
            if (vp) animateCameraTo(vp, 220);
          }}
          className="flex h-9 w-9 items-center justify-center text-xs font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground sm:h-7 sm:w-7 sm:text-[11px]"
        >
          ⊡
        </button>
      </div>
    </div>
  );
});
