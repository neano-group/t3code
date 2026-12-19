import {
  CheckpointRef,
  CheckpointScopeId,
  RunId,
  ThreadId,
  type CodeMapNode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  codeMapChanges,
  codeMapMetrics,
  visibleCodeMap,
  codeMapNodeChange,
  codeMapRelationships,
  latestCodeMapChangeTurn,
} from "./codeMapProjection";

const handler: CodeMapNode = {
  id: "handler",
  path: "src/server.ts",
  name: "handler",
  kind: "function",
  line: 9,
  endLine: 11,
};

describe("code map details", () => {
  it("focuses on direct links in either direction and counts nested symbols by file", () => {
    const file = { ...handler, id: handler.path, kind: "module" as const };
    const other = { ...file, id: "app.ts", path: "app.ts" };
    const unrelated = { ...other, id: "other.ts", path: "other.ts" };
    const graph = {
      nodes: [file, handler, other, unrelated],
      edges: [
        { source: other.id, target: file.id, kind: "imports" as const },
        { source: file.id, target: handler.id, kind: "contains" as const },
        { source: unrelated.id, target: other.id, kind: "imports" as const },
      ],
      truncated: false,
    };
    const focused = visibleCodeMap(graph, new Map(), "", null, file.id);
    expect(focused.nodes.map((node) => node.id)).toEqual([file.id, handler.id, other.id]);
    expect(focused.edges).toHaveLength(2);
    expect(codeMapMetrics(graph).get(file.id)).toEqual({
      incoming: 1,
      outgoing: 0,
      functions: 1,
      types: 0,
    });
    expect([...codeMapRelationships(graph, file).importedBy.keys()]).toEqual([other.id]);
    expect(visibleCodeMap(graph, new Map(), "", null, null, true).nodes).toEqual([]);
  });

  it("uses direct relationships from the full index and deduplicates targets by node", () => {
    const caller = { ...handler, id: "caller", name: "caller" };
    const helper = { ...handler, id: "helper", name: "helper", path: "src/helper.ts" };
    const relationships = codeMapRelationships(
      {
        nodes: [handler, caller, helper],
        edges: [
          { source: caller.id, target: handler.id, kind: "calls" },
          { source: handler.id, target: helper.id, kind: "calls" },
          { source: handler.id, target: helper.id, kind: "calls" },
          { source: handler.id, target: handler.id, kind: "calls" },
          { source: handler.id, target: "outside-index", kind: "calls" },
        ],
        truncated: true,
      },
      handler,
    );
    expect([...relationships.callers.values()]).toEqual([caller]);
    expect([...relationships.dependencies.values()]).toEqual([helper]);
  });

  it("does not mark unchanged context lines as symbol changes", () => {
    const changes = codeMapChanges({
      threadId: ThreadId.make("thread"),
      fromTurnCount: 0,
      toTurnCount: 1,
      diff: [
        "diff --git a/src/server.ts b/src/server.ts",
        "--- a/src/server.ts",
        "+++ b/src/server.ts",
        "@@ -8,3 +8,3 @@",
        " context",
        "-before",
        "+after",
        " context",
        "",
      ].join("\n"),
    });
    expect(codeMapNodeChange(handler, changes)?.type).toBe("change");
    expect(codeMapNodeChange({ ...handler, line: 10, endLine: 11 }, changes)).toBeUndefined();
  });

  it("opens the latest turn that changed the selected path in a tracked repository", () => {
    const runId = RunId.make("tracked-change");
    const file = { path: handler.path, kind: "modified", additions: 1, deletions: 1 };
    const summary = {
      checkpointTurnCount: 1,
      checkpointRef: CheckpointRef.make("refs/t3/checkpoint"),
      status: "missing" as const,
      files: [],
      assistantMessageId: null,
      completedAt: "2026-12-19T00:00:00.000Z",
    };
    const repository = {
      scopeId: CheckpointScopeId.make("backend-scope"),
      name: "backend",
      repositoryPath: "backend",
      relativePath: "backend",
      cwd: "/workspace/backend",
      files: [file],
      baselineMissing: false,
    };
    const summaries = [
      { ...summary, runId, repositories: [repository] },
      {
        ...summary,
        checkpointTurnCount: 2,
        runId: RunId.make("other-change"),
        repositories: [{ ...repository, relativePath: "frontend" }],
      },
    ];
    expect(latestCodeMapChangeTurn(summaries, "backend/src/server.ts")).toBe(runId);
    expect(latestCodeMapChangeTurn(summaries, "src/server.ts")).toBeUndefined();
  });
});
