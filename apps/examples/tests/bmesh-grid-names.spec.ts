/** Each grid of each example has an accessible name, so that no page has the console say it (R-NFR-02). */
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const manifest = readFileSync(new URL("../src/examples/manifest.ts", import.meta.url), "utf8");
// `perf-memory` draws its grid only when its test asks, with a name.
const ids = [...manifest.matchAll(/^ {4}id: "([^"]+)"/gm)]
  .map(([, id]) => id!)
  .filter((id) => id !== "perf-memory");

test("the list of examples is read", () => {
  expect(ids.length).toBeGreaterThan(40);
});

for (const id of ids) {
  test(`the grids of ?example=${id} have a name`, async ({ page }) => {
    const said: string[] = [];
    page.on("console", (message) => {
      if (/aria-label/.test(message.text())) said.push(message.text());
    });
    await page.goto(`/?example=${id}`);
    const grids = page.locator('[role="grid"], [role="treegrid"]');
    await expect(grids.first()).toBeAttached({ timeout: 20_000 });
    const names = await grids.evaluateAll((all) =>
      all.map((grid) => grid.getAttribute("aria-label") ?? grid.getAttribute("aria-labelledby")),
    );
    expect(names.filter((name) => !name)).toEqual([]);
    expect(said).toEqual([]);
  });
}
