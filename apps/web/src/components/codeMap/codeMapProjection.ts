import { turnDiffSections } from "@t3tools/client-runtime/state/thread-repositories";
import type {
  CodeMapEdge,
  CodeMapNode,
  CodeMapResult,
  OrchestrationGetFullThreadDiffResult,
} from "@t3tools/contracts";
import { getRenderablePatchSections, resolveFileDiffPath } from "../../lib/diffRendering";

const MAX_VISIBLE_NODES = 120;

export function codeMapChanges(diff: OrchestrationGetFullThreadDiffResult | null) {
  const result = getRenderablePatchSections(diff ? turnDiffSections(diff, "") : [], "code-map");
  return new Map(
    result?.kind === "files" ? result.files.map((file) => [resolveFileDiffPath(file), file]) : [],
  );
}

export function visibleCodeMap(
  graph: CodeMapResult,
  changes: ReturnType<typeof codeMapChanges>,
  filter: string,
  selectedFile: string | null,
): { readonly nodes: CodeMapNode[]; readonly edges: CodeMapEdge[]; readonly truncated: boolean } {
  const query = filter.trim().toLowerCase();
  const modulePaths = new Set<string>();
  const localIds = new Set<string>();
  for (const node of graph.nodes) {
    if (node.kind === "module") modulePaths.add(node.path);
    if (node.path === selectedFile) localIds.add(node.id);
  }
  const neighbors = new Set<string>();
  if (selectedFile !== null) {
    for (const edge of graph.edges) {
      if (edge.kind !== "calls") continue;
      if (localIds.has(edge.source)) neighbors.add(edge.target);
      if (localIds.has(edge.target)) neighbors.add(edge.source);
    }
  }
  const visible = graph.nodes.filter((node) =>
    selectedFile
      ? localIds.has(node.id) || neighbors.has(node.id)
      : node.kind === "module"
        ? node.path.toLowerCase().includes(query)
        : query !== "" && node.name.toLowerCase().includes(query),
  );
  if (selectedFile === null) {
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
  const priority = (node: CodeMapNode) =>
    Number(node.path === selectedFile) * 2 + Number(changes.has(node.path));
  const nodes = visible
    .toSorted((left, right) => priority(right) - priority(left))
    .slice(0, MAX_VISIBLE_NODES);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { nodes, edges, truncated: graph.truncated || visible.length > nodes.length };
}
