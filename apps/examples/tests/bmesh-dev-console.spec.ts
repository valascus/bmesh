import { expect, test } from "@playwright/test";

// The dev server of Vite puts the value in place of `process.env.NODE_ENV` and defines no `process`:
// only a real browser shows whether a warning of development arrives there.
test("the console names a grid without a height, in the dev server too", async ({ page }) => {
  const said: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("no-size")) said.push(message.text());
  });
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = ".bmesh-viewport { block-size: 0 !important; flex: none !important; }";
      document.head.append(style);
    });
  });
  await page.goto("/?example=basic");
  await expect.poll(() => said.length).toBe(1);
});

test("a warning of core and one of react arrive in the dev server", async ({ page }) => {
  const said: string[] = [];
  page.on("console", (message) => said.push(message.text()));
  const times = (part: string): number => said.filter((text) => text.includes(part)).length;
  await page.goto("/?example=basic");
  await page.evaluate(async () => {
    // The modules as the dev server gives them to an app.
    const load = (id: string): Promise<unknown> => import(id);
    const core = (await load("/@id/@bmesh/core")) as typeof import("@bmesh/core");
    const { BMesh } = (await load("/@id/@bmesh/react")) as typeof import("@bmesh/react");
    const { createElement } = ((await load("/@id/react")) as { default: typeof import("react") })
      .default;
    const { createRoot } = (
      (await load("/@id/react-dom/client")) as { default: typeof import("react-dom/client") }
    ).default;
    type Row = { a: string };
    const getRowId = (row: Row): string => row.a;
    const adapter = new core.InMemoryAdapter<Row>({
      rows: [{ a: "1" }],
      columns: [{ id: "a", field: "a", type: "string" }],
      getRowId,
    });
    // Core: an overlay says what the grid ignores. React: a grid without a name.
    const api = core.createGrid<Row>({
      adapter,
      getRowId,
      columns: [{ id: "a", valueGetter: getRowId }],
    });
    const box = document.body.appendChild(document.createElement("div"));
    createRoot(box).render(createElement(BMesh<Row>, { api }));
  });
  await expect.poll(() => times('"valueGetter" of column "a" is ignored')).toBe(1);
  await expect.poll(() => times("missing-accessible-name")).toBe(1);
});
