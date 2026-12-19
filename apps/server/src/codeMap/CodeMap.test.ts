import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as CodeMap from "./CodeMap.ts";

const workspace = WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer));
const layerTest = CodeMap.layer.pipe(
  Layer.provide(workspace),
  Layer.provide(WorkspacePaths.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-code-map-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layerTest, { excludeTestServices: true })("CodeMap", (it) => {
  it.effect(
    "maps supported languages and refreshes dirty files without indexing ignored paths",
    () =>
      Effect.gen(function* () {
        const indexer = yield* CodeMap.CodeMap;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcs = yield* VcsProcess.VcsProcess;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-code-map-" });
        yield* vcs.run({ operation: "CodeMap.test.init", command: "git", args: ["init"], cwd });
        const write = (file: string, text: string) =>
          fs.writeFileString(path.join(cwd, file), text);
        yield* Effect.all([
          write(".gitignore", "ignored.ts\n"),
          write("ignored.ts", "function hidden() {}"),
          write(
            "main.ts",
            'import { helper as invoke } from "./lib.js";\nexport const run = () => invoke();',
          ),
          write("lib.ts", "export function helper() {}\nexport interface Shape {}"),
          write("view.jsx", "export function View() { return <div />; }"),
          write("view.tsx", "export function View() { return <div />; }"),
          write("lib.kt", "class Model\nfun helper() = 1\nfun run() = helper()\n"),
          write("lib.swift", "struct Model {}\nfunc helper() {}\nfunc run() { helper() }\n"),
          write("lib.rs", "struct Model;\nfn helper() {}\nfn run() { helper(); }\n"),
          write(
            "lib.py",
            "class Model:\n    pass\ndef helper():\n    pass\ndef run():\n    helper()\n",
          ),
        ]);
        const graph = yield* indexer.index({ cwd });
        const node = (file: string, name: string) =>
          graph.nodes.find((entry) => entry.path === file && entry.name === name);
        expect(graph.truncated).toBe(false);
        expect(graph.nodes.map((entry) => entry.path)).not.toContain("ignored.ts");
        expect(node("lib.ts", "Shape")?.kind).toBe("type");
        expect(node("view.jsx", "View")?.kind).toBe("function");
        expect(node("view.tsx", "View")?.kind).toBe("function");
        expect(graph.edges).toContainEqual({
          kind: "imports",
          source: "main.ts",
          target: "lib.ts",
        });
        expect(graph.edges).toContainEqual({
          kind: "calls",
          source: node("main.ts", "run")?.id,
          target: node("lib.ts", "helper")?.id,
        });
        for (const file of ["lib.kt", "lib.swift", "lib.rs", "lib.py"]) {
          expect(node(file, "Model")?.kind).toBe("type");
          expect(graph.edges).toContainEqual({
            kind: "calls",
            source: node(file, "run")?.id,
            target: node(file, "helper")?.id,
          });
        }
        expect(yield* indexer.index({ cwd })).toEqual(graph);
        yield* write("lib.ts", "export function renamed() {}");
        const edited = yield* indexer.index({ cwd });
        expect(edited.nodes.some((entry) => entry.name === "renamed")).toBe(true);
        expect(edited.edges).not.toContainEqual({
          kind: "calls",
          source: node("main.ts", "run")?.id,
          target: node("lib.ts", "helper")?.id,
        });
      }),
  );
});
