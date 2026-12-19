import type { CodeMapNode } from "@t3tools/contracts";
import ELK, { type ElkNode } from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import { useGT } from "gt-react";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  BoxesIcon,
  FileCode2Icon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  SquareFunctionIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../ui/button";
import {
  type codeMapChanges,
  type codeMapMetrics,
  codeMapNodeChange,
  type visibleCodeMap,
} from "./codeMapProjection";

type MapView = ReturnType<typeof visibleCodeMap>;
type MapChanges = ReturnType<typeof codeMapChanges>;

const NODE_WIDTH = 240;
const NODE_HEIGHT = 104;
const EDGE_COLOR = { contains: "var(--guest)", imports: "var(--info)", calls: "var(--success)" };
const NODE_STYLE = {
  module: {
    icon: FileCode2Icon,
    color: "text-info-foreground",
    border: "border-info/45",
    tint: "bg-info/10",
  },
  type: {
    icon: BoxesIcon,
    color: "text-guest-foreground",
    border: "border-guest/50",
    tint: "bg-guest/10",
  },
  function: {
    icon: SquareFunctionIcon,
    color: "text-success-foreground",
    border: "border-success/50",
    tint: "bg-success/10",
  },
};

export function MapCanvas({
  view,
  metrics,
  changes,
  selectedId,
  onSelect,
  onOpen,
}: {
  readonly view: MapView;
  readonly metrics: ReturnType<typeof codeMapMetrics>;
  readonly changes: MapChanges;
  readonly selectedId: string | null;
  readonly onSelect: (node: CodeMapNode) => void;
  readonly onOpen: (node: CodeMapNode) => void;
}) {
  const gt = useGT();

  const [answer, setAnswer] = useState<{ view: MapView; graph: ElkNode | null } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- layout worker belongs to the visible graph and is cancelled when that graph changes
  useEffect(() => {
    if (view.nodes.length === 0) return;
    const worker = new ElkWorker();
    const elk = new ELK({ workerFactory: () => worker });
    let disposed = false;
    const apply = (graph: ElkNode | null) => {
      if (!disposed) setAnswer({ view, graph });
    };
    worker.onerror = () => apply(null);
    void elk
      .layout({
        id: "root",
        layoutOptions: {
          "elk.algorithm": "layered",
          "elk.direction": "RIGHT",
          "elk.spacing.nodeNode": "24",
          "elk.layered.spacing.nodeNodeBetweenLayers": "64",
          "elk.randomSeed": "1",
        },
        children: view.nodes.map((node) => ({
          id: node.id,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        })),
        edges: view.edges.map((edge, index) => ({
          id: String(index),
          sources: [edge.source],
          targets: [edge.target],
        })),
      })
      .then(apply, () => apply(null));
    return () => {
      disposed = true;
      elk.terminateWorker();
    };
  }, [view]);

  if (view.nodes.length === 0)
    return <p className="p-3 text-sm text-muted-foreground">{gt("No matching code.")}</p>;
  if (answer?.view !== view)
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        {gt("Laying out code map…")}
      </p>
    );
  const layout = answer.graph;
  if (!layout)
    return (
      <p role="alert" className="p-3 text-sm text-muted-foreground">
        {gt("Could not lay out the code map.")}
      </p>
    );

  return <MapViewport {...{ layout, view, selectedId, metrics, changes, onSelect, onOpen }} />;
}

function MapViewport({
  layout,
  view,
  selectedId,
  metrics,
  changes,
  onSelect,
  onOpen,
}: Parameters<typeof MapCanvas>[0] & { readonly layout: ElkNode }) {
  const gt = useGT();
  const arrow = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hovered, setHovered] = useState<string | null>(null);
  const active = hovered ?? selectedId;
  const connected = new Set<string>();
  for (const edge of view.edges) {
    if (edge.source === active) connected.add(edge.target);
    if (edge.target === active) connected.add(edge.source);
  }
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const kindLabels = { module: gt("Module"), type: gt("Type"), function: gt("Function") };
  const edgeLabels = { contains: gt("Contains"), imports: gt("Imports"), calls: gt("Calls") };
  const width = layout.width ?? 0;
  const height = layout.height ?? 0;
  const resize = (next: number, anchorX?: number, anchorY?: number) => {
    const element = viewport.current;
    if (!element) return;
    const x = anchorX ?? element.clientWidth / 2;
    const y = anchorY ?? element.clientHeight / 2;
    const scale = Math.min(2, Math.max(0.02, next));
    const left = ((element.scrollLeft + x) * scale) / zoom - x;
    const top = ((element.scrollTop + y) * scale) / zoom - y;
    setZoom(scale);
    requestAnimationFrame(() => {
      if (viewport.current === element) element.scrollTo(left, top);
    });
  };
  const fit = () => {
    const element = viewport.current;
    if (element) resize(Math.min(element.clientWidth / width, element.clientHeight / height, 1));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a non-passive wheel listener keeps trackpad pinch zoom inside the canvas
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      resize(
        zoom * Math.exp(-event.deltaY * 0.01),
        event.clientX - bounds.left,
        event.clientY - bounds.top,
      );
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [resize, zoom]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/20 px-2 py-1 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {(["module", "type", "function"] as const).map((kind) => {
            const count = view.nodes.filter((node) => node.kind === kind).length;
            if (!count) return null;
            const style = NODE_STYLE[kind];
            return (
              <span key={kind} className={`inline-flex items-center gap-1 ${style.color}`}>
                <style.icon className="size-3.5" />
                {kindLabels[kind]} <b className="tabular-nums">{count}</b>
              </span>
            );
          })}
        </div>
        <div className="ml-auto flex items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("Zoom out")}
            disabled={zoom <= 0.02}
            onClick={() => resize(zoom / 1.25)}
          >
            <MinusIcon />
          </Button>
          <Button variant="ghost" size="sm" aria-label={gt("Reset zoom")} onClick={() => resize(1)}>
            {Math.round(zoom * 100)}%
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("Zoom in")}
            disabled={zoom >= 2}
            onClick={() => resize(zoom * 1.25)}
          >
            <PlusIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("Fit to view")}
            title={gt("Fit to view")}
            onClick={fit}
          >
            <MaximizeIcon />
          </Button>
        </div>
      </div>
      <div
        ref={viewport}
        className="scrollbar-gutter-both min-h-0 flex-1 cursor-grab overflow-auto overscroll-contain bg-muted/15 active:cursor-grabbing"
        style={{
          backgroundImage:
            "radial-gradient(circle, color-mix(in srgb, var(--muted-foreground) 22%, transparent) 1px, transparent 1px)",
          backgroundSize: "18px 18px",
        }}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            event.pointerType === "touch" ||
            (event.target as Element).closest("button")
          )
            return;
          const element = event.currentTarget;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: element.scrollLeft,
            top: element.scrollTop,
          };
          element.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start)
            event.currentTarget.scrollTo(
              start.left + start.x - event.clientX,
              start.top + start.y - event.clientY,
            );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div
          className="relative mx-auto overflow-hidden"
          style={{ width: width * zoom, height: height * zoom }}
        >
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{ width, height, transform: `scale(${zoom})` }}
          >
            <svg
              className="pointer-events-none absolute inset-0"
              width={width}
              height={height}
              aria-hidden="true"
            >
              <defs>
                {Object.entries(EDGE_COLOR).map(([kind, color]) => (
                  <marker
                    key={kind}
                    id={`${arrow}-${kind}`}
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0 0 L6 3 L0 6 Z" fill={color} />
                  </marker>
                ))}
              </defs>
              {layout.edges?.map((route) => {
                const edge = view.edges[Number(route.id)];
                if (!edge) return null;
                const highlighted = edge.source === active || edge.target === active;
                return route.sections?.map((section) => (
                  <polyline
                    key={section.id}
                    points={[section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
                      .map((point) => `${point.x},${point.y}`)
                      .join(" ")}
                    fill="none"
                    stroke={EDGE_COLOR[edge.kind]}
                    strokeLinejoin="round"
                    opacity={highlighted ? 1 : active ? 0.12 : 0.72}
                    strokeWidth={highlighted ? 2.8 : 1.5}
                    strokeDasharray={edge.kind === "contains" ? "4 4" : undefined}
                    markerEnd={`url(#${arrow}-${edge.kind})`}
                  />
                ));
              })}
            </svg>
            {layout.children?.map((position) => {
              const node = nodes.get(position.id);
              if (!node) return null;
              const change = codeMapNodeChange(node, changes);
              const style = NODE_STYLE[node.kind];
              const stats = metrics.get(node.id);
              const path = node.path.split("/");
              const name = node.kind === "module" ? path.at(-1) : node.name;
              const detail =
                node.kind === "module"
                  ? path.slice(0, -1).join("/") || "./"
                  : `${path.at(-1)}:${node.line}–${node.endLine}`;
              return (
                <button
                  key={node.id}
                  type="button"
                  aria-pressed={selectedId === node.id}
                  aria-description={`${node.path}:${node.line} · ${node.name}`}
                  className={`absolute flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card text-left text-card-foreground shadow-sm hover:border-foreground/60 aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-ring ${style.border} ${active && active !== node.id && !connected.has(node.id) ? "opacity-55" : ""}`}
                  style={{
                    left: position.x,
                    top: position.y,
                    width: position.width,
                    height: position.height,
                  }}
                  onPointerEnter={() => setHovered(node.id)}
                  onPointerLeave={() => setHovered(null)}
                  onFocus={() => setHovered(node.id)}
                  onBlur={() => setHovered(null)}
                  onClick={() => onSelect(node)}
                  onDoubleClick={() => onOpen(node)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onOpen(node);
                    }
                  }}
                >
                  <span
                    className={`flex w-full items-center gap-1.5 px-3 py-1.5 text-xs font-medium ${style.tint} ${style.color}`}
                  >
                    <style.icon className="size-3.5" />
                    {kindLabels[node.kind]}
                    {change ? (
                      <span className="ml-auto truncate text-3xs text-warning-foreground">
                        {change.type === "deleted" ? gt("Deleted") : gt("Changed in thread")}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={`w-full truncate px-3 pt-1.5 font-mono text-xs font-semibold ${change?.type === "deleted" ? "line-through" : ""}`}
                  >
                    {name}
                  </span>
                  <span className="w-full truncate px-3 font-mono text-2xs text-muted-foreground">
                    {detail}
                  </span>
                  {stats ? (
                    <span className="mt-auto flex w-full items-center gap-3 px-3 pb-1.5 text-2xs tabular-nums text-muted-foreground">
                      {stats.functions > 0 && (
                        <span className="inline-flex items-center gap-1 text-success-foreground">
                          <SquareFunctionIcon className="size-3" />
                          <span className="sr-only">{kindLabels.function}</span>
                          {stats.functions}
                        </span>
                      )}
                      {stats.types > 0 && (
                        <span className="inline-flex items-center gap-1 text-guest-foreground">
                          <BoxesIcon className="size-3" />
                          <span className="sr-only">{kindLabels.type}</span>
                          {stats.types}
                        </span>
                      )}
                      <span className="ml-auto inline-flex items-center gap-1">
                        <ArrowDownLeftIcon className="size-3" />
                        <span className="sr-only">
                          {node.kind === "module" ? gt("Imported by") : gt("Callers")}
                        </span>
                        {stats.incoming}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <ArrowUpRightIcon className="size-3" />
                        <span className="sr-only">{gt("Dependencies")}</span>
                        {stats.outgoing}
                      </span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-3 py-1.5 text-2xs text-muted-foreground">
        {(["contains", "imports", "calls"] as const).map((kind) => {
          const count = view.edges.filter((edge) => edge.kind === kind).length;
          return count ? (
            <span key={kind} className="inline-flex items-center gap-1.5">
              <span
                className={`w-5 border-t-2 ${kind === "contains" ? "border-dashed" : ""}`}
                style={{ borderColor: EDGE_COLOR[kind] }}
              />
              {edgeLabels[kind]} {count}
            </span>
          ) : null;
        })}
      </div>
    </div>
  );
}
