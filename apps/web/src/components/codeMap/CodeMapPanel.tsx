import type { CodeMapNode, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { ArrowLeftIcon, RefreshCwIcon, ScanSearchIcon } from "lucide-react";
import { MapCanvas } from "./MapCanvas";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useThreadCheckpointSummaries } from "../../state/entities";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectCodeMap } from "../../state/projects";
import { useCheckpointDiff, useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { CodeMapDetails } from "./CodeMapDetails";
import {
  codeMapChanges,
  codeMapMetrics,
  codeMapNodeChange,
  latestCodeMapChangeTurn,
  visibleCodeMap,
} from "./codeMapProjection";

export default function CodeMapPanel({
  cwd,
  threadRef,
  workspaceMutationId,
  onExplain,
  onOpenDiff,
}: {
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly onExplain: ((prompt: string) => void) | undefined;
  readonly onOpenDiff: (runId: RunId, path: string) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [changedOnly, setChangedOnly] = useState(false);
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
  const checkpoints = useThreadCheckpointSummaries(threadRef);
  const latest = checkpoints.at(-1);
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
  const metrics = graph.data ? codeMapMetrics(graph.data) : null;
  const view = graph.data
    ? visibleCodeMap(graph.data, changes, debouncedFilter, selectedFile, focusId, changedOnly)
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- workspace changes invalidate the server snapshot
  useEffect(() => {
    if (indexRevision !== null && access.canReadFiles) refresh();
  }, [indexRevision, access.canReadFiles, refresh]);

  const selectedNode = view?.nodes.find((node) => node.id === selectedId);
  const focusedFile = selectedNode?.path;
  const focusedHasSymbols = graph.data?.nodes.some(
    (node) => node.path === focusedFile && node.kind !== "module",
  );
  const onOpen = (node: CodeMapNode) => {
    if (changes.get(node.path)?.type === "deleted") return;
    useRightPanelStore.getState().openFile(threadRef, node.path, node.line);
  };

  return (
    <section aria-label={gt("Code map")} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b px-2 py-2">
        {selectedFile || focusId ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (focusId) setFocusId(null);
                else setSelectedFile(null);
                setSelectedId(null);
              }}
            >
              <ArrowLeftIcon />
              {gt("Back")}
            </Button>
            <span className="min-w-0 flex-1 truncate font-mono text-xs">
              {focusId ? graph.data?.nodes.find((node) => node.id === focusId)?.name : selectedFile}
            </span>
          </>
        ) : (
          <>
            <div className="min-w-28 flex-1">
              <Input
                type="search"
                aria-label={gt("Filter modules or symbols")}
                placeholder={gt("Filter modules or symbols")}
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  setSelectedId(null);
                }}
              />
            </div>
            <Button
              variant={changedOnly ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={changedOnly}
              onClick={() => {
                setChangedOnly(!changedOnly);
                setSelectedId(null);
              }}
            >
              <span className="size-2 rounded-full bg-warning" />
              {gt("Changes")} {changes.size}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt("Refresh")}
          title={gt("Refresh")}
          disabled={!access.canReadFiles || graph.isPending}
          onClick={refresh}
        >
          <RefreshCwIcon />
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
      {view && metrics ? (
        <MapCanvas
          metrics={metrics}
          view={view}
          changes={changes}
          selectedId={selectedId}
          onSelect={(node) => setSelectedId(node.id)}
          onOpen={onOpen}
        />
      ) : null}
      {view && graph.data && selectedNode ? (
        <CodeMapDetails
          node={selectedNode}
          graph={graph.data}
          change={codeMapNodeChange(selectedNode, changes)}
          changeTurn={latestCodeMapChangeTurn(checkpoints, selectedNode.path)}
          onClose={() => setSelectedId(null)}
          actions={
            <>
              {focusedFile && focusedFile !== selectedFile && focusedHasSymbols ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSelectedFile(focusedFile);
                    setFocusId(null);
                  }}
                >
                  {gt("Show symbols")}
                </Button>
              ) : null}
              {selectedId !== focusId && graph.data.nodes.some((node) => node.id === selectedId) ? (
                <Button variant="outline" size="sm" onClick={() => setFocusId(selectedId)}>
                  <ScanSearchIcon />
                  {gt("Focus connections")}
                </Button>
              ) : null}
            </>
          }
          onOpen={onOpen}
          onOpenDiff={onOpenDiff}
          onExplain={onExplain}
        />
      ) : null}
    </section>
  );
}
