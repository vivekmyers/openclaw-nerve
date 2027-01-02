import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { ToolButton } from '@/components/ui/ToolButton';

interface DagViewportProps {
  width: number;
  height: number;
  name: string;
  caption: ReactNode;
  panel?: ReactNode;
  panelLeft: boolean;
  children: ReactNode;
  onEscape: () => void;
}

const MAX_ZOOM = 3;
const STEP = 1.25;

/** Native scrolling keeps tabbed cards in view and lets touch and trackpad users pan directly. */
export function DagViewport({ width, height, name, caption, panel, panelLeft, children, onEscape }: DagViewportProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const anchor = useRef<{ left: number; top: number } | null>(null);
  const [fit, setFit] = useState(1);
  const minZoom = Math.min(0.25, fit);

  useLayoutEffect(() => {
    const el = viewport.current!;
    const measure = () => {
      if (el.clientWidth && el.clientHeight) setFit(Math.min(1, el.clientWidth / width, el.clientHeight / height));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [width, height]);

  // Leave half a viewport of space on each edge so even a corner card can be centered.
  useLayoutEffect(() => {
    const el = viewport.current!;
    const target = anchor.current;
    el.scrollLeft = target?.left ?? Math.min(el.clientWidth, el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = target?.top ?? Math.min(el.clientHeight, el.scrollHeight - el.clientHeight) / 2;
    anchor.current = null;
  }, [zoom, name]);

  const scale = useCallback((next: number, x = 0, y = 0) => {
    const el = viewport.current!;
    const value = Math.min(MAX_ZOOM, Math.max(minZoom, next));
    if (zoom === value) return;
    // x and y are relative to the center of the viewport, the origin of the padded canvas.
    anchor.current = { left: (el.scrollLeft + x) * value / zoom - x, top: (el.scrollTop + y) * value / zoom - y };
    setZoom(value);
  }, [minZoom, zoom]);

  useEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      scale(zoom * Math.exp(-delta / 300), event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom, scale]);

  const fitAll = () => {
    const el = viewport.current!;
    if (zoom === fit) {
      el.scrollLeft = width * fit / 2;
      el.scrollTop = height * fit / 2;
    } else {
      anchor.current = { left: width * fit / 2, top: height * fit / 2 };
      setZoom(fit);
    }
  };

  return <>
    <div className="workboard-dag-bar">
      <p className="workboard-note type-small text-muted-foreground">{caption}</p>
      <div role="group" aria-label="Graph zoom" className="workboard-dag-tools">
        <ToolButton icon={Minus} label="Zoom out" disabled={zoom <= minZoom} onClick={() => scale(zoom / STEP)} />
        <ToolButton label="Reset zoom to 100%" title="Reset zoom to 100%" word={`${Math.round(zoom * 100)}%`} onClick={() => scale(1)} />
        <ToolButton icon={Plus} label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => scale(zoom * STEP)} />
        <ToolButton icon={Maximize} label="Fit graph to view" onClick={fitAll} />
      </div>
    </div>
    <div className="workboard-dag" role="group" data-panel-left={panelLeft || undefined} aria-label={'Card graph for ' + name} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onEscape(); }
    }}>
      <div ref={viewport} className="workboard-dag-viewport" role="region" tabIndex={0}
        aria-label="Graph canvas. Drag the background or use arrow keys to pan. Control or Command and scroll to zoom."
        onPointerDown={(event) => {
          if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button')) return;
          const el = event.currentTarget;
          el.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, x: event.clientX + el.scrollLeft, y: event.clientY + el.scrollTop };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.pointer !== event.pointerId) return;
          event.currentTarget.scrollLeft = start.x - event.clientX;
          event.currentTarget.scrollTop = start.y - event.clientY;
        }}
        onLostPointerCapture={() => { drag.current = null; }}>
        <div aria-hidden="true" style={{ width: `calc(100% + ${width * zoom}px)`, height: `calc(100% + ${height * zoom}px)` }} />
        <div className="workboard-dag-stage" style={{ width: width * zoom, height: height * zoom }}>
          <div className="workboard-dag-canvas" style={{ width, height, transform: `scale(${zoom})` }}>{children}</div>
        </div>
      </div>
      {panel}
    </div>
  </>;
}
