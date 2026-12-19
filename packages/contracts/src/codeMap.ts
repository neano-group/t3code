import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CodeMapInput = Schema.Struct({ cwd: TrimmedNonEmptyString });
export type CodeMapInput = typeof CodeMapInput.Type;

const CodeMapNode = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["module", "type", "function"]),
  line: Schema.Number,
  endLine: Schema.Number,
});
export type CodeMapNode = typeof CodeMapNode.Type;

const CodeMapEdge = Schema.Struct({
  source: Schema.String,
  target: Schema.String,
  kind: Schema.Literals(["contains", "imports", "calls"]),
});
export type CodeMapEdge = typeof CodeMapEdge.Type;

export const CodeMapResult = Schema.Struct({
  nodes: Schema.Array(CodeMapNode),
  edges: Schema.Array(CodeMapEdge),
  truncated: Schema.Boolean,
});
export type CodeMapResult = typeof CodeMapResult.Type;

export class CodeMapError extends Schema.TaggedError<CodeMapError>()("CodeMapError", {
  message: Schema.String,
}) {}
