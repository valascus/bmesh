/** @vitest-environment happy-dom */
/** Deferred live mode in React (P8 stream c, D-21): the option, the banner row and the highlight. */
import { Profiler, StrictMode, useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { deferredLive, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { useGridApi } from "../hooks/use-grid-api";
import type { GridBannerRenderContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";
import { stubLayout } from "./soak.harness";

interface Row {
  id: string;
  n: number;
}
const rows: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, n: i }));
const columns = [
  { id: "id", field: "id", type: "string" },
  { id: "n", field: "n", type: "number" },
] as const;
const getRowId = (row: Row): string => row.id;
const frame = (): Promise<void> => new Promise((r) => setTimeout(r, 40));
let restoreLayout: () => void;
beforeAll(() => void (restoreLayout = stubLayout()));
afterAll(() => restoreLayout());
afterEach(cleanup);

const mount = async (first: "apply" | "defer" = "defer") => {
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  let api!: GridApi<Row>;
  let setMode!: (mode: "apply" | "defer") => void;
  const Example = () => {
    const [mode, set] = useState(first);
    setMode = set;
    api = useGridApi<Row>({ adapter, getRowId, live: deferredLive({ mode }) });
    return (
      <BMesh
        api={api}
        renderBanner={({ live, applyPending }) =>
          live.stale ? (
            <button type="button" onClick={applyPending}>
              {live.pendingCount} updates
            </button>
          ) : null
        }
      />
    );
  };
  const view = render(
    <StrictMode>
      <Example />
    </StrictMode>,
  );
  await act(frame);
  const cell = (id: string) =>
    view.container.querySelector(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="n"]`)!
      .textContent;
  const banner = () => view.container.querySelector(".bmesh-banner-row");
  const push = async (next: Row[]): Promise<void> => {
    await act(async () => {
      adapter.setData(next);
      await frame();
    });
  };
  return { ...view, api: () => api, setMode, cell, banner, push };
};
const changed = rows.map((row) => (row.id === "r1" ? { ...row, n: 77 } : row));

describe("deferred live mode in React", () => {
  it("T-LV-01 the banner row shows the count and the rows stay; its button shows the changes", async () => {
    const v = await mount();
    expect(v.banner()).toBeNull();
    await v.push(changed);
    expect(v.cell("r1")).toBe("1");
    expect(v.banner()!.textContent).toBe("1 updates");
    await act(async () => {
      fireEvent.click(v.banner()!.querySelector("button")!);
      await frame();
    });
    expect(v.cell("r1")).toBe("77");
    expect(v.banner()).toBeNull();
    const row = v.container.querySelector('[data-bmesh-row-id="r1"]')!;
    expect(row.closest(".bmesh-row-changed") ?? row.querySelector(".bmesh-row-changed")).not.toBe(
      null,
    );
  });

  it("T-LV-23 a change of the count renders the banner row alone, or nothing", async () => {
    const count = async (banner: boolean) => {
      let next = rows;
      const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
      const renders = { app: 0, commits: 0 };
      const Example = () => {
        renders.app += 1;
        const api = useGridApi<Row>({ adapter, getRowId, live: deferredLive() });
        return (
          <Profiler id="grid" onRender={() => (renders.commits += 1)}>
            <BMesh
              api={api}
              {...(banner
                ? { renderBanner: ({ live }: GridBannerRenderContext) => live.pendingCount }
                : {})}
            />
          </Profiler>
        );
      };
      const view = render(<Example />);
      const push = (k: number) =>
        act(async () => {
          next = next.map((row, i) => (i === k ? { ...row, n: 1_000 + k } : row));
          adapter.setData(next);
          await frame();
        });
      await act(frame);
      await push(0); // makes the list stale; only the count changes after it
      await act(() => new Promise((r) => setTimeout(r, 300))); // the columns are filled in by then
      renders.app = renders.commits = 0;
      for (let k = 1; k < rows.length; k += 1) await push(k);
      const shown = view.container.querySelector(".bmesh-banner-row")?.textContent;
      view.unmount();
      return { ...renders, shown };
    };
    expect(await count(false)).toEqual({ app: 0, commits: 0, shown: undefined });
    expect(await count(true)).toEqual({ app: 0, commits: 4, shown: "5" });
  });

  it("T-LV-11 the prop controls the mode: a new object is no change, another mode applies", async () => {
    const v = await mount();
    const { api } = v;
    const before = api();
    expect(api().setLiveMode("apply")).toMatchObject({ error: { code: "controlled-option" } });
    await v.push(changed);
    expect(v.cell("r1")).toBe("1");
    await act(async () => {
      v.setMode("apply");
      await frame();
    });
    expect(api()).toBe(before);
    expect(v.cell("r1")).toBe("77");
    expect(api().getSnapshot().live).toMatchObject({ mode: "apply", stale: false });
    await v.push(rows);
    expect(v.cell("r1")).toBe("1");
  });
});
