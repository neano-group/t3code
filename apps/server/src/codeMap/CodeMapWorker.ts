// @effect-diagnostics nodeBuiltinImport:off - Node workers own the parser and filesystem snapshot.
import type { CodeMapEdge, CodeMapNode, CodeMapResult } from "@t3tools/contracts";
import type { Node } from "web-tree-sitter";

export interface CodeMapJob {
  readonly cwd: string;
  readonly head: string;
  readonly files: ReadonlyArray<string>;
  readonly truncated: boolean;
}

export type CodeMapReply = { readonly graph: CodeMapResult } | { readonly error: string };

// The entry point is self-contained so it also runs inside Electron and the single executable.
export async function runCodeMapWorker(load: NodeJS.Require, manifestPath: string) {
  const { parentPort } = load("node:worker_threads") as typeof import("node:worker_threads");
  if (!parentPort) throw new Error("Code map worker has no parent port.");
  const { constants } = load("node:fs") as typeof import("node:fs");
  const fs = load("node:fs/promises") as typeof import("node:fs/promises");
  const path = load("node:path") as typeof import("node:path");
  const { createHash } = load("node:crypto") as typeof import("node:crypto");
  const { createRequire } = load("node:module") as typeof import("node:module");
  const runtimeRequire = createRequire(manifestPath);
  const { Parser, Language } = runtimeRequire(
    "web-tree-sitter",
  ) as typeof import("web-tree-sitter");
  await Parser.init();

  type LanguageName = "javascript" | "tsx" | "typescript" | "kotlin" | "swift" | "rust" | "python";
  const extensions = new Map<string, LanguageName>([
    [".js", "javascript"],
    [".mjs", "javascript"],
    [".cjs", "javascript"],
    [".jsx", "javascript"],
    [".ts", "typescript"],
    [".mts", "typescript"],
    [".cts", "typescript"],
    [".tsx", "tsx"],
    [".kt", "kotlin"],
    [".kts", "kotlin"],
    [".swift", "swift"],
    [".rs", "rust"],
    [".py", "python"],
  ]);
  const languages = new Map<LanguageName, import("web-tree-sitter").Language>();
  const parser = new Parser();
  const typeKinds = new Set([
    "class_declaration",
    "abstract_class_declaration",
    "interface_declaration",
    "type_alias_declaration",
    "enum_declaration",
    "object_declaration",
    "class_definition",
    "struct_item",
    "enum_item",
    "union_item",
    "trait_item",
    "type_item",
    "protocol_declaration",
  ]);
  const functionKinds = new Set([
    "function_declaration",
    "generator_function_declaration",
    "method_definition",
    "function_definition",
    "function_item",
  ]);
  const callKinds = new Set(["call_expression", "call"]);
  const maxSourceBytes = 512 * 1024;
  const maxFiles = 2500;
  const maxNodes = 12_000;
  const maxEdges = 30_000;
  const maxReadBytes = 96 * 1024 * 1024;
  const maxSymbolsPerFile = 300;
  const maxCallsPerFile = 600;
  const maxImportsPerFile = 300;

  interface FileMap {
    readonly hash: string;
    readonly nodes: ReadonlyArray<CodeMapNode>;
    readonly edges: ReadonlyArray<CodeMapEdge>;
    readonly calls: ReadonlyArray<{ source: string; name: string }>;
    readonly imports: ReadonlyArray<{
      specifier: string;
      bindings: ReadonlyArray<{ local: string; imported: string }>;
    }>;
    readonly exports: ReadonlyMap<string, string>;
    readonly truncated: boolean;
  }

  let previous: { cwd: string; head: string; files: Map<string, FileMap> } | undefined;

  function parse(file: string, source: string, hash: string): FileMap {
    const moduleId = file;
    const nodes: CodeMapNode[] = [
      { id: moduleId, path: file, name: file, kind: "module", line: 1, endLine: 1 },
    ];
    const edges: CodeMapEdge[] = [];
    const calls: Array<{ source: string; name: string }> = [];
    const imports: Array<FileMap["imports"][number]> = [];
    const exports = new Map<string, string>();
    const tree = parser.parse(source);
    if (!tree) throw new Error("Parser returned no syntax tree.");
    let truncated = false;
    const pending: Array<{ node: Node; parent: string }> = [
      { node: tree.rootNode, parent: moduleId },
    ];
    try {
      for (let item = pending.pop(); item; item = pending.pop()) {
        const { node, parent } = item;
        let descendantParent = parent;
        const value = node.type === "variable_declarator" ? node.childForFieldName("value") : null;
        const kind = typeKinds.has(node.type)
          ? "type"
          : functionKinds.has(node.type) ||
              value?.type === "arrow_function" ||
              value?.type === "function_expression"
            ? "function"
            : undefined;
        const name = kind
          ? (node.childForFieldName("name") ??
            node.namedChildren.find(
              (child) => child.type === "simple_identifier" || child.type === "type_identifier",
            ))
          : undefined;
        if (kind && name) {
          if (nodes.length >= maxSymbolsPerFile || name.endIndex - name.startIndex > 256) {
            truncated = true;
            continue;
          }
          const id = JSON.stringify([file, node.startIndex]);
          nodes.push({
            id,
            path: file,
            name: name.text,
            kind,
            line: node.startPosition.row + 1,
            endLine: node.endPosition.row + 1,
          });
          edges.push({ source: parent, target: id, kind: "contains" });
          descendantParent = id;
          const declaration = node.type === "variable_declarator" ? node.parent : node;
          const exportStatement = declaration?.parent;
          if (exportStatement?.type === "export_statement") {
            const exportedName = exportStatement.children.some((child) => child.type === "default")
              ? "default"
              : name.text;
            exports.set(exportedName, id);
          }
        }
        if (callKinds.has(node.type)) {
          const callee = node.childForFieldName("function") ?? node.namedChild(0);
          if (callee?.type === "identifier" || callee?.type === "simple_identifier") {
            if (calls.length < maxCallsPerFile) calls.push({ source: parent, name: callee.text });
            else truncated = true;
          }
        }
        if (node.type === "import_statement") {
          const specifier = node.childForFieldName("source");
          const clause = node.namedChildren.find((child) => child.type === "import_clause");
          if (specifier) {
            const relative = specifier.text.slice(1, -1);
            if (relative.startsWith("./") || relative.startsWith("../")) {
              if (imports.length >= maxImportsPerFile) {
                truncated = true;
                continue;
              }
              const bindings: Array<{ local: string; imported: string }> = [];
              for (const child of clause?.namedChildren ?? []) {
                if (child.type === "identifier") {
                  bindings.push({ local: child.text, imported: "default" });
                }
                if (child.type !== "named_imports") continue;
                for (const entry of child.namedChildren) {
                  const imported = entry.childForFieldName("name")?.text;
                  if (imported) {
                    bindings.push({
                      imported,
                      local: entry.childForFieldName("alias")?.text ?? imported,
                    });
                  }
                }
              }
              imports.push({ specifier: relative, bindings });
            }
          }
        }
        for (let index = node.namedChildCount - 1; index >= 0; index--) {
          const child = node.namedChild(index);
          if (child) pending.push({ node: child, parent: descendantParent });
        }
      }
    } finally {
      tree.delete();
    }
    return { hash, nodes, edges, calls, imports, exports, truncated };
  }

  async function index(job: CodeMapJob): Promise<CodeMapResult> {
    const root = await fs.realpath(job.cwd);
    const supported = job.files.filter((file) => extensions.has(path.extname(file).toLowerCase()));
    const files = new Map<string, FileMap>();
    let truncated = job.truncated || supported.length > maxFiles;
    const cached =
      previous?.cwd === root && previous.head === job.head ? previous.files : undefined;
    let nodeCount = 0;
    let readBytes = 0;
    for (const file of supported.slice(0, maxFiles)) {
      if (nodeCount >= maxNodes || readBytes >= maxReadBytes) {
        truncated = true;
        break;
      }
      const language = extensions.get(path.extname(file).toLowerCase());
      if (!language) continue;
      let source: Buffer;
      try {
        const absolute = await fs.realpath(path.join(root, file));
        const relative = path.relative(root, absolute);
        if (
          relative !== file.split("/").join(path.sep) ||
          relative.split(path.sep).includes(".git")
        )
          continue;
        const handle = await fs.open(
          absolute,
          constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
        );
        try {
          const stat = await handle.stat();
          if (!stat.isFile()) continue;
          if (stat.size > maxSourceBytes) {
            truncated = true;
            continue;
          }
          const buffer = Buffer.allocUnsafe(stat.size + 1);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          if (bytesRead !== stat.size) {
            truncated = true;
            continue;
          }
          source = buffer.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (
          ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        ) {
          truncated = true;
          continue;
        }
        throw error;
      }
      readBytes += source.byteLength;
      const hash = createHash("sha256").update(source).digest("hex");
      const prior = cached?.get(file);
      if (prior?.hash === hash) {
        files.set(file, prior);
        nodeCount += prior.nodes.length;
        continue;
      }
      let grammar = languages.get(language);
      if (!grammar) {
        grammar = await Language.load(
          runtimeRequire.resolve(
            "@unit-mesh/treesitter-artifacts/wasm/tree-sitter-" + language + ".wasm",
          ),
        );
        languages.set(language, grammar);
      }
      parser.setLanguage(grammar);
      const parsed = parse(file, source.toString("utf8"), hash);
      files.set(file, parsed);
      nodeCount += parsed.nodes.length;
    }
    previous = { cwd: root, head: job.head, files };

    const nodes: CodeMapNode[] = [];
    const edges = new Map<string, CodeMapEdge>();
    function addEdge(edge: CodeMapEdge) {
      if (edges.size >= maxEdges) {
        truncated = true;
        return;
      }
      edges.set(JSON.stringify([edge.source, edge.target, edge.kind]), edge);
    }
    for (const parsed of files.values()) {
      nodes.push(...parsed.nodes);
      for (const edge of parsed.edges) addEdge(edge);
      truncated ||= parsed.truncated;
    }
    for (const [file, parsed] of files) {
      const owners = new Map(parsed.edges.map((edge) => [edge.target, edge.source]));
      const candidates = new Map<string, Set<string>>();
      function addCandidate(owner: string, name: string, target: string) {
        const key = JSON.stringify([owner, name]);
        const targets = candidates.get(key) ?? new Set<string>();
        targets.add(target);
        candidates.set(key, targets);
      }
      for (const node of parsed.nodes) {
        if (node.kind === "function") addCandidate(owners.get(node.id) ?? file, node.name, node.id);
      }
      for (const imported of parsed.imports) {
        const base = path.posix.join(path.posix.dirname(file), imported.specifier);
        const stem = base.replace(/\.(?:[cm]?js|jsx)$/, "");
        const target = [
          base,
          stem + ".ts",
          stem + ".tsx",
          stem + ".js",
          stem + ".jsx",
          base + "/index.ts",
          base + "/index.tsx",
          base + "/index.js",
          base + "/index.jsx",
        ].find((candidate) => files.has(candidate));
        if (!target || target === file) continue;
        addEdge({ source: file, target, kind: "imports" });
        for (const binding of imported.bindings) {
          const symbol = files.get(target)?.exports.get(binding.imported);
          if (symbol) addCandidate(file, binding.local, symbol);
        }
      }
      for (const call of parsed.calls) {
        let targets: Set<string> | undefined;
        for (
          let owner: string | undefined = call.source;
          owner !== undefined;
          owner = owners.get(owner)
        ) {
          targets = candidates.get(JSON.stringify([owner, call.name]));
          if (targets) break;
        }
        if (targets?.size !== 1) continue;
        const target = targets.values().next().value;
        if (target) addEdge({ source: call.source, target, kind: "calls" });
      }
    }
    return { nodes, edges: [...edges.values()], truncated };
  }

  parentPort.on("message", (job: CodeMapJob) => {
    void index(job).then(
      (graph) => parentPort.postMessage({ graph } satisfies CodeMapReply, []),
      (error: unknown) =>
        parentPort.postMessage({ error: String(error) } satisfies CodeMapReply, []),
    );
  });
}
