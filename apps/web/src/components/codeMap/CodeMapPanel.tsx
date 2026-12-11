import type { CodeMapNode, ScopedThreadRef } from "@t3tools/contracts";
import ELK, { type ElkNode } from "elkjs/lib/elk-api.js";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import { useGT } from "gt-react";
import { useEffect, useId, useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useThreadCheckpointSummaries } from "../../state/entities";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectCodeMap } from "../../state/projects";
import { useCheckpointDiff, useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { codeMapChanges, visibleCodeMap } from "./codeMapProjection";

type MapView = ReturnType<typeof visibleCodeMap>;
type MapChanges = ReturnType<typeof codeMapChanges>;

const NODE_WIDTH = 216;
const NODE_HEIGHT = 42;
const EDGE_STYLE = {
  contains: { stroke: "var(--muted-foreground)", strokeDasharray: "3 4" },
  imports: { stroke: "var(--muted-foreground)" },
  calls: { stroke: "var(--foreground)" },
} as const;

function MapCanvas({
  view,
  changes,
  onSelect,
  onOpen,
}: {
  readonly view: MapView;
  readonly changes: MapChanges;
  readonly onSelect: (node: CodeMapNode) => void;
  readonly onOpen: (node: CodeMapNode) => void;
}) {
  const gt = useGT();
  const arrow = useId();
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
          "elk.spacing.nodeNode": "18",
          "elk.layered.spacing.nodeNodeBetweenLayers": "42",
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

  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const kindLabels = { module: gt("Module"), type: gt("Type"), function: gt("Function") };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg
          className="pointer-events-none absolute inset-0"
          width={layout.width}
          height={layout.height}
          aria-hidden
        >
          <defs>
            <marker id={arrow} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0 0 L6 3 L0 6 Z" fill="context-stroke" />
            </marker>
          </defs>
          {layout.edges?.flatMap((edge) => {
            const kind = view.edges[Number(edge.id)]?.kind;
            return (edge.sections ?? []).map((section) => (
              <polyline
                key={section.id}
                points={[section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
                  .map(({ x, y }) => x + "," + y)
                  .join(" ")}
                fill="none"
                markerEnd={`url(#${arrow})`}
                {...(kind ? EDGE_STYLE[kind] : {})}
              />
            ));
          })}
        </svg>
        {layout.children?.map((position) => {
          const node = nodes.get(position.id);
          if (!node) return null;
          const change = changes.get(node.path);
          const changed =
            change &&
            (node.kind === "module" ||
              change.hunks.some(
                (hunk) =>
                  hunk.additionStart <= node.endLine &&
                  hunk.additionStart + Math.max(1, hunk.additionCount) > node.line,
              ));
          return (
            <button
              key={node.id}
              type="button"
              aria-description={node.kind === "module" ? node.path : `${node.path}:${node.line}`}
              className={`absolute flex cursor-pointer flex-col justify-center rounded-md border bg-card px-2 text-start text-card-foreground hover:bg-accent ${changed ? "border-primary bg-primary/10" : "border-border"} ${change?.type === "deleted" ? "line-through" : ""}`}
              style={{
                left: position.x,
                top: position.y,
                width: position.width,
                height: position.height,
              }}
              onClick={() => onSelect(node)}
              onDoubleClick={() => onOpen(node)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onOpen(node);
                }
              }}
            >
              <span className="w-full truncate font-mono text-xs">
                {node.kind === "module" ? node.path.split("/").at(-1) : node.name}
              </span>
              <span className="text-3xs text-muted-foreground">
                {kindLabels[node.kind]}
                {changed ? (
                  <> · {change.type === "deleted" ? gt("Deleted") : gt("Changed in thread")}</>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function CodeMapPanel({
  cwd,
  threadRef,
  workspaceMutationId,
}: {
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const debouncedFilter = useDebouncedValue(filter, 120);
  const access = useFilesystemReadAccess(threadRef.environmentId);
  const graph = useEnvironmentQuery(
    access.canReadFiles
      ? projectCodeMap({
          environmentId: threadRef.environmentId,
          input: { cwd },
        })
      : null,
  );
  const { refresh } = graph;
  const indexRevision = useDebouncedValue(workspaceMutationId, 600);
  const latest = useThreadCheckpointSummaries(threadRef).at(-1);
  const diff = useCheckpointDiff(
    {
      environmentId: threadRef.environmentId,
      threadId: threadRef.threadId,
      fromTurnCount: 0,
      toTurnCount: latest?.checkpointTurnCount ?? null,
      ignoreWhitespace: false,
      cacheScope: null,
    },
    { enabled: access.canReadFiles },
  );
  const changes = codeMapChanges(diff.data);
  const view = graph.data
    ? visibleCodeMap(graph.data, changes, debouncedFilter, selectedFile)
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- workspace changes invalidate the server snapshot
  useEffect(() => {
    if (indexRevision !== null && access.canReadFiles) refresh();
  }, [indexRevision, access.canReadFiles, refresh]);

  const focusedHasSymbols = graph.data?.nodes.some(
    (node) => node.path === focusedFile && node.kind !== "module",
  );
  const onOpen = (node: CodeMapNode) => {
    if (changes.get(node.path)?.type === "deleted") return;
    useRightPanelStore.getState().openFile(threadRef, node.path, node.line);
  };

  return (
    <section aria-label={gt("Code map")} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b p-2">
        {selectedFile ? (
          <>
            <Button variant="outline" size="sm" onClick={() => setSelectedFile(null)}>
              {gt("All modules")}
            </Button>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{selectedFile}</span>
          </>
        ) : (
          <Input
            type="search"
            aria-label={gt("Filter modules or symbols")}
            placeholder={gt("Filter modules or symbols")}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {focusedFile && selectedFile === null && focusedHasSymbols ? (
          <Button variant="outline" size="sm" onClick={() => setSelectedFile(focusedFile)}>
            {gt("Show symbols")}
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          disabled={!access.canReadFiles || graph.isPending}
          onClick={refresh}
        >
          {gt("Refresh")}
        </Button>
      </div>
      {!access.isPending && !access.canReadFiles && access.error === null ? (
        <p role="alert" className="p-3 text-sm">
          {gt("This connection cannot read host files.")}
        </p>
      ) : null}
      {access.error || graph.error ? (
        <p role="alert" className="p-3 text-sm">
          {access.error ?? graph.error}
        </p>
      ) : null}
      {(access.isPending || graph.isPending) && view === null ? (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {gt("Indexing workspace code…")}
        </p>
      ) : null}
      {diff.error ? <p className="px-3 py-1 text-xs text-muted-foreground">{diff.error}</p> : null}
      {view?.truncated ? (
        <p className="px-3 py-1 text-xs text-muted-foreground">
          {gt("Only part of the code map is shown.")}
        </p>
      ) : null}
      {view ? (
        <MapCanvas
          view={view}
          changes={changes}
          onSelect={(node) => setFocusedFile(node.path)}
          onOpen={onOpen}
        />
      ) : null}
    </section>
  );
}
