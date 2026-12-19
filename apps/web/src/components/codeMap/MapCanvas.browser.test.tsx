import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { MapCanvas } from "./MapCanvas";
import { codeMapMetrics } from "./codeMapProjection";

it("renders a worker layout and keeps the selected node accessible while zooming", async () => {
  const file = {
    id: "main.ts",
    path: "main.ts",
    name: "main.ts",
    kind: "module",
    line: 1,
    endLine: 1,
  } as const;
  const handler = {
    ...file,
    id: "handler",
    name: "handler",
    kind: "function",
    endLine: 12,
  } as const;
  const view = {
    nodes: [file, handler],
    edges: [{ source: file.id, target: handler.id, kind: "contains" as const }],
    truncated: false,
  };
  const select = vi.fn();
  await using _screen = await render(
    <div style={{ width: 420, height: 460, display: "flex", flexDirection: "column" }}>
      <MapCanvas
        view={view}
        metrics={codeMapMetrics(view)}
        changes={new Map()}
        selectedId={file.id}
        onSelect={select}
        onOpen={vi.fn()}
      />
    </div>,
  );
  const target = page.getByRole("button", { name: /handler/ });
  await expect.element(target).toBeInTheDocument();
  await page.getByRole("button", { name: "Fit to view" }).click();
  await expect
    .element(page.getByRole("button", { name: "Reset zoom" }))
    .not.toHaveTextContent("100%");
  await target.click();
  expect(select).toHaveBeenCalledWith(handler);
  await page.getByRole("button", { name: "Reset zoom" }).click();
  await expect.element(page.getByRole("button", { name: "Reset zoom" })).toHaveTextContent("100%");
});
