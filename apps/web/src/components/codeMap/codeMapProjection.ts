import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  repositoryFilePath,
  turnDiffSections,
} from "@t3tools/client-runtime/state/thread-repositories";
import type {
  CodeMapEdge,
  CodeMapNode,
  CodeMapResult,
  OrchestrationGetFullThreadDiffResult,
  RunId,
} from "@t3tools/contracts";
import { getRenderablePatchSections, resolveFileDiffPath } from "../../lib/diffRendering";

const MAX_VISIBLE_NODES = 120;

export function codeMapChanges(diff: OrchestrationGetFullThreadDiffResult | null) {
  const result = getRenderablePatchSections(diff ? turnDiffSections(diff, "") : [], "code-map");
  return new Map(
    result?.kind === "files" ? result.files.map((file) => [resolveFileDiffPath(file), file]) : [],
  );
}

export function codeMapNodeChange(node: CodeMapNode, changes: ReturnType<typeof codeMapChanges>) {
  const change = changes.get(node.path);
  if (!change || node.kind === "module") return change;
  return change.hunks.some((hunk) => {
    let line = hunk.additionStart;
    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        line += block.lines;
        continue;
      }
      if (line <= node.endLine && line + Math.max(1, block.additions) > node.line) return true;
      line += block.additions;
    }
    return false;
  })
    ? change
    : undefined;
}

export function codeMapRelationships(graph: CodeMapResult, node: CodeMapNode) {
  const nodes = new Map(graph.nodes.map((entry) => [entry.id, entry]));
  const contains = new Map<string, CodeMapNode>();
  const importedBy = new Map<string, CodeMapNode>();
  const callers = new Map<string, CodeMapNode>();
  const dependencies = new Map<string, CodeMapNode>();
  for (const edge of graph.edges) {
    if (edge.source === node.id) {
      const target = nodes.get(edge.target);
      if (target && target.id !== node.id) {
        const group = edge.kind === "contains" ? contains : dependencies;
        group.set(target.id, target);
      }
    } else if (edge.target === node.id && edge.kind !== "contains") {
      const source = nodes.get(edge.source);
      if (source) {
        const group = edge.kind === "imports" ? importedBy : callers;
        group.set(source.id, source);
      }
    }
  }
  return { contains, callers, importedBy, dependencies };
}

export function latestCodeMapChangeTurn(
  summaries: ReadonlyArray<ThreadCheckpointSummary>,
  path: string,
): RunId | undefined {
  return summaries.findLast(
    (summary) =>
      (summary.status === "ready" && summary.files.some((file) => file.path === path)) ||
      summary.repositories?.some((repository) => {
        const folder = repository.relativePath;
        return (
          folder !== undefined &&
          !repository.baselineMissing &&
          repository.files.some((file) => repositoryFilePath(folder, file.path) === path)
        );
      }),
  )?.runId;
}

export function codeMapMetrics(graph: CodeMapResult) {
  const metrics = new Map(
    graph.nodes.map((node) => [node.id, { incoming: 0, outgoing: 0, functions: 0, types: 0 }]),
  );
  for (const node of graph.nodes) {
    const file = metrics.get(node.path);
    if (file && node.kind === "function") file.functions++;
    if (file && node.kind === "type") file.types++;
  }
  for (const edge of graph.edges) {
    if (edge.kind === "contains" || edge.source === edge.target) continue;
    const source = metrics.get(edge.source);
    const target = metrics.get(edge.target);
    if (source && target) {
      source.outgoing++;
      target.incoming++;
    }
  }
  return metrics;
}

export function visibleCodeMap(
  graph: CodeMapResult,
  changes: ReturnType<typeof codeMapChanges>,
  filter: string,
  selectedFile: string | null,
  focusId: string | null = null,
  changedOnly = false,
): { readonly nodes: CodeMapNode[]; readonly edges: CodeMapEdge[]; readonly truncated: boolean } {
  const query = filter.trim().toLowerCase();
  const modulePaths = new Set<string>();
  const localIds = new Set<string>();
  for (const node of graph.nodes) {
    if (node.kind === "module") modulePaths.add(node.path);
    if (node.path === selectedFile) localIds.add(node.id);
  }
  const neighbors = new Set<string>();
  if (focusId !== null) {
    neighbors.add(focusId);
    for (const edge of graph.edges) {
      if (edge.source === focusId) neighbors.add(edge.target);
      if (edge.target === focusId) neighbors.add(edge.source);
    }
  } else if (selectedFile !== null) {
    for (const edge of graph.edges) {
      if (edge.kind === "contains") continue;
      if (localIds.has(edge.source)) neighbors.add(edge.target);
      if (localIds.has(edge.target)) neighbors.add(edge.source);
    }
  }
  const visible = graph.nodes.filter((node) =>
    focusId !== null
      ? neighbors.has(node.id)
      : selectedFile
        ? localIds.has(node.id) || neighbors.has(node.id)
        : node.kind === "module"
          ? (!changedOnly || changes.has(node.path)) && node.path.toLowerCase().includes(query)
          : query !== "" &&
            node.name.toLowerCase().includes(query) &&
            (!changedOnly || codeMapNodeChange(node, changes)),
  );
  if (selectedFile === null && focusId === null) {
    for (const path of changes.keys()) {
      if (
        !modulePaths.has(path) &&
        /\.(?:[cm]?[jt]s|[jt]sx|kts?|swift|rs|py)$/i.test(path) &&
        path.toLowerCase().includes(query)
      ) {
        visible.push({ id: path, path, name: path, kind: "module", line: 1, endLine: 1 });
      }
    }
  }
  const linked = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.kind === "imports") {
      linked.add(edge.source);
      linked.add(edge.target);
    }
  }
  const priority = (node: CodeMapNode) =>
    Number(node.id === focusId) * 16 +
    Number(node.id === selectedFile) * 8 +
    Number(node.path === selectedFile) * 4 +
    Number(changes.has(node.path)) * 2 +
    Number(!focusId && !selectedFile && linked.has(node.id));
  const nodes = visible
    .toSorted((left, right) => priority(right) - priority(left))
    .slice(0, MAX_VISIBLE_NODES);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { nodes, edges, truncated: graph.truncated || visible.length > nodes.length };
}
