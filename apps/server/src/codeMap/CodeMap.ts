import * as NodeWorkerThreads from "node:worker_threads";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";

import { CodeMapError, type CodeMapInput, type CodeMapResult } from "@t3tools/contracts";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { type CodeMapJob, type CodeMapReply, runCodeMapWorker } from "./CodeMapWorker.ts";

export class CodeMap extends Context.Service<
  CodeMap,
  { readonly index: (input: CodeMapInput) => Effect.Effect<CodeMapResult, CodeMapError> }
>()("t3/codeMap/CodeMap") {}

class CodeMapWorkerFailure extends Schema.TaggedError<CodeMapWorkerFailure>()(
  "CodeMapWorkerFailure",
  { cause: Schema.Defect() },
) {}

const make = Effect.gen(function* () {
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const lock = yield* Semaphore.make(1);
  let worker: NodeWorkerThreads.Worker | undefined;

  function discard(instance: NodeWorkerThreads.Worker) {
    if (worker === instance) worker = undefined;
    return instance.terminate();
  }

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      if (worker) await discard(worker);
    }),
  );

  const run = Effect.fn("CodeMap.runWorker")(function* (job: CodeMapJob) {
    return yield* Effect.tryPromise({
      try: (signal) =>
        new Promise<CodeMapResult>((resolve, reject) => {
          const instance = (worker ??= new NodeWorkerThreads.Worker(
            "(" +
              runCodeMapWorker.toString() +
              ")(require, require('node:worker_threads').workerData)",
            { eval: true, workerData: import.meta.filename, execArgv: [] },
          ));
          instance.ref();
          const cleanup = () => {
            instance.off("message", onMessage);
            instance.off("error", onError);
            instance.off("exit", onExit);
            signal.removeEventListener("abort", onAbort);
            instance.unref();
          };
          const onMessage = (reply: CodeMapReply) => {
            cleanup();
            if ("graph" in reply) resolve(reply.graph);
            else reject(reply.error);
          };
          const onError = (cause: unknown) => {
            cleanup();
            if (worker === instance) worker = undefined;
            reject(cause);
          };
          const onExit = (code: number) => onError("Code map worker exited (" + code + ").");
          const onAbort = () => {
            cleanup();
            void discard(instance);
            reject(signal.reason);
          };
          instance.once("message", onMessage);
          instance.once("error", onError);
          instance.once("exit", onExit);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
          else instance.postMessage(job, []);
        }),
      catch: (cause) => new CodeMapWorkerFailure({ cause }),
    }).pipe(
      Effect.tapError((cause) => Effect.logDebug("Code map indexing failed", cause)),
      Effect.mapError(() => new CodeMapError({ message: "Failed to index workspace code." })),
      Effect.timeoutOrElse({
        duration: "45 seconds",
        orElse: () => Effect.fail(new CodeMapError({ message: "Code indexing timed out." })),
      }),
    );
  });

  const index = Effect.fn("CodeMap.index")(function* (input: CodeMapInput) {
    const cwd = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd).pipe(
      Effect.tapError((cause) => Effect.logDebug("Failed to open workspace folder", cause)),
      Effect.mapError(() => new CodeMapError({ message: "Failed to open workspace folder." })),
    );
    const listing = yield* workspaceEntries.list({ cwd }).pipe(
      Effect.tapError((cause) => Effect.logDebug("Failed to list workspace files", cause)),
      Effect.mapError(() => new CodeMapError({ message: "Failed to list workspace files." })),
    );
    const head = yield* vcsProcess
      .run({
        operation: "CodeMap.index",
        command: "git",
        args: ["rev-parse", "--verify", "HEAD"],
        cwd,
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      })
      .pipe(
        Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
        Effect.orElseSucceed(() => ""),
      );
    return yield* lock.withPermit(
      run({
        cwd,
        head,
        files: listing.entries
          .filter((entry) => entry.kind === "file")
          .map((entry) => entry.path)
          .sort(),
        truncated: listing.truncated,
      }),
    );
  });

  return CodeMap.of({ index });
});

export const layer = Layer.effect(CodeMap, make);
