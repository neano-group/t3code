import type { CodeMapNode, CodeMapResult, RunId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { XIcon } from "lucide-react";

import { getDiffLineStat } from "../../lib/diffRendering";
import { Button } from "../ui/button";
import { codeMapNodeChange, codeMapRelationships } from "./codeMapProjection";

export function CodeMapDetails({
  node,
  graph,
  change,
  changeTurn,
  actions,
  onClose,
  onOpen,
  onOpenDiff,
  onExplain,
}: {
  readonly node: CodeMapNode;
  readonly graph: CodeMapResult;
  readonly change: ReturnType<typeof codeMapNodeChange>;
  readonly changeTurn: RunId | undefined;
  readonly actions: ReactNode;
  readonly onClose: () => void;
  readonly onOpen: (node: CodeMapNode) => void;
  readonly onOpenDiff: (runId: RunId, path: string) => void;
  readonly onExplain: ((prompt: string) => void) | undefined;
}) {
  const gt = useGT();
  const { contains, callers, importedBy, dependencies } = codeMapRelationships(graph, node);
  const groups = [
    { label: gt("Contains"), nodes: contains },
    { label: gt("Callers"), nodes: callers },
    { label: gt("Imported by"), nodes: importedBy },
    { label: gt("Dependencies"), nodes: dependencies },
  ];
  const deleted = change?.type === "deleted";
  const location = node.kind === "module" ? node.path : `${node.path}:${node.line}-${node.endLine}`;
  const stats = change && getDiffLineStat([change]);
  const explain = () => {
    const scope = JSON.stringify({ kind: node.kind, name: node.name, location, deleted });
    onExplain?.(`Explain this Code Map selection in plain language: ${scope}

Read the relevant source and available thread changes without editing files. Explain what this code is responsible for, what calls it, what it depends on, and what this thread changed in it. Say when a relationship or change cannot be verified. Cite the code using clickable Markdown links to workspace paths with line numbers, for example [handler](./src/handler.ts#L12).`);
  };

  return (
    <aside
      aria-label={gt("Code details")}
      className="max-h-[55%] min-h-0 shrink-0 overflow-auto border-t bg-background px-3 py-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-all font-mono text-sm font-medium">
            {node.kind === "module" ? node.path.split("/").at(-1) : node.name}
          </h3>
          <p className="break-all font-mono text-xs text-muted-foreground">{location}</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label={gt("Clear selection")} onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {actions}
        {!deleted ? (
          <Button variant="outline" size="sm" onClick={() => onOpen(node)}>
            {gt("Open file")}
          </Button>
        ) : null}
        {change && changeTurn !== undefined ? (
          <Button variant="outline" size="sm" onClick={() => onOpenDiff(changeTurn, node.path)}>
            {gt("View latest change")}
          </Button>
        ) : null}
        {onExplain ? (
          <Button variant="secondary" size="sm" onClick={explain}>
            {gt("Explain in chat")}
          </Button>
        ) : null}
      </div>
      {stats ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {gt("File changes in thread")}{" "}
          <span className="font-mono">
            <span className="text-diff-addition-foreground">+{stats.additions}</span>{" "}
            <span className="text-diff-deletion-foreground">−{stats.deletions}</span>
          </span>
        </p>
      ) : null}
      {groups.every((group) => group.nodes.size === 0) ? (
        <p className="mt-2 text-xs text-muted-foreground">{gt("No relationships indexed.")}</p>
      ) : null}
      {groups.map(({ label, nodes }) =>
        nodes.size > 0 ? (
          <details key={label} className="mt-2 text-xs">
            <summary className="cursor-pointer font-medium">
              {label} <span className="text-muted-foreground">{nodes.size}</span>
            </summary>
            <ul className="mt-1 max-h-36 overflow-auto">
              {[...nodes.values()].map((target) => (
                <li key={target.id}>
                  <button
                    type="button"
                    className="w-full break-all rounded px-1 py-1 text-left font-mono hover:bg-muted"
                    onClick={() => onOpen(target)}
                  >
                    {target.kind === "module"
                      ? target.path
                      : `${target.name} · ${target.path}:${target.line}`}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        ) : null,
      )}
    </aside>
  );
}
