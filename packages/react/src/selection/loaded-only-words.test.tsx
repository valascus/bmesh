// @vitest-environment happy-dom
/** During a search of the server "select all" takes the loaded rows only, and says so in words (INV-4). */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { InMemoryAdapter, querySurface, type Adapter, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { selectionColumn } from "./selection-column";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  name: string;
}
const NOTE = "Rows that are not loaded cannot be selected during this search";

let viewport: ViewportStub;
beforeAll(() => (viewport = stubViewportSize()));
afterAll(() => viewport.restore());
afterEach(cleanup);

const settle = (ms = 500) => act(async () => settleReal(ms));

const open = async (count: number) => {
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: count }, (_, i) => ({ id: `r${i}`, name: `Item ${i}` })),
    columns: [{ id: "name", field: "name", type: "string" }],
    getRowId: (row) => row.id,
  });
  // A search that the server runs: it has no description that "all matching" could send back.
  const adapter: Adapter<Row> = {
    capabilities: { ...inner.capabilities, search: { fields: "any" } },
    columns: inner.columns,
    getRows: ({ search: _, ...query }, ctx) => inner.getRows(query, ctx),
  };
  const said: string[] = [];
  let api!: GridApi<Row>;
  const App = () => {
    api = useGridApi<Row>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface(),
      columns: [selectionColumn<Row>()],
      announcer: (message) => said.push(message),
    });
    return <BMesh api={api} aria-label="Items" />;
  };
  const { container } = render(<App />);
  await settle(100);
  const header = () =>
    container.querySelector<HTMLInputElement>('[role="columnheader"] input[type="checkbox"]')!;
  return {
    api: () => api,
    said,
    header,
    search: async () => {
      await act(async () => void api.setSearch("Item"));
      await settle();
    },
    selectAllByKey: async () => {
      const cell = container.querySelector<HTMLElement>(
        '[data-bmesh-row-id="r0"] [data-bmesh-column-id="name"]',
      )!;
      await act(async () => {
        cell.focus();
        cell.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "a",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await settle();
    },
    selectAllByBox: async () => {
      await act(async () => header().click());
      await settle();
    },
  };
};

describe("select all during a search of the server", () => {
  it.each(["selectAllByKey", "selectAllByBox"] as const)(
    "%s says that only the loaded rows can be selected",
    async (how) => {
      const page = await open(500);
      await page.search();
      await page[how]();
      const taken = page.api().getLoadedRowIds().length;
      expect(taken).toBeLessThan(500);
      expect(page.said.at(-1)).toBe(`${taken} rows selected. ${NOTE}`);
    },
  );

  it("the header box says why to the eye too", async () => {
    const page = await open(500);
    await page.search();
    expect(page.header().title).toBe(NOTE);
  });

  it("says nothing of it where every row is loaded, and without a search", async () => {
    const few = await open(5);
    await few.search();
    await few.selectAllByKey();
    expect(few.said.at(-1)).toBe("5 rows selected");
    cleanup();
    const plain = await open(500);
    await plain.selectAllByKey();
    expect(plain.said.at(-1)).toBe("500 rows selected");
    expect(plain.header().title).toBe("");
  });

  it("does not repeat it for each row that is ticked", async () => {
    const page = await open(500);
    await page.search();
    await act(async () => void page.api().selectRows(["r1"]));
    await settle();
    expect(page.said.at(-1)).toBe("1 row selected");
  });
});
