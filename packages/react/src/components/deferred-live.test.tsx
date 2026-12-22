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

  it("T-LV-23 a change of the count renders neither the body nor a row", async () => {
    const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
    const renders = { banner: 0, commits: 0 };
    let api!: GridApi<Row>;
    const Example = ({ banner }: { banner: boolean }) => {
      api = useGridApi<Row>({ adapter, getRowId, live: deferredLive() });
      return (
        <Profiler id="grid" onRender={() => (renders.commits += 1)}>
          <BMesh
            api={api}
            {...(banner
              ? {
                  renderBanner: ({ live }: GridBannerRenderContext) => {
                    renders.banner += 1;
                    return live.stale ? <i>{live.pendingCount}</i> : null;
                  },
                }
              : {})}
          />
        </Profiler>
      );
    };
    const view = render(<Example banner={false} />);
    await act(frame);
    const push = (n: number) =>
      act(async () => {
        adapter.setData(rows.map((row, i) => (i < n ? { ...row, n: 100 + n } : row)));
        await frame();
      });
    const before = renders.commits;
    await push(1);
    await push(2);
    expect(api.getSnapshot().live!.pendingCount).toBe(2);
    expect(renders.commits).toBe(before);
    view.rerender(<Example banner />);
    await act(frame);
    const row = view.container.querySelector('[data-bmesh-row-id="r0"]');
    const shown = renders.banner;
    await push(3);
    expect(view.container.querySelector(".bmesh-banner-row")!.textContent).toBe("3");
    expect(renders.banner).toBe(shown + 1);
    expect(view.container.querySelector('[data-bmesh-row-id="r0"]')).toBe(row);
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
