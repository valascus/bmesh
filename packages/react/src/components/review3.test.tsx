/** @vitest-environment happy-dom */
/** Third review of the deferred live mode: what React renders at an apply. */
import { Profiler } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { deferredLive, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { useGridApi } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";
import { stubLayout } from "./soak.harness";

interface Row {
  id: string;
  n: number;
}
const columns = [
  { id: "id", field: "id", type: "string" },
  { id: "n", field: "n", type: "number" },
] as const;
const getRowId = (row: Row): string => row.id;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let restoreLayout: () => void;
beforeAll(() => void (restoreLayout = stubLayout()));
afterAll(() => restoreLayout());
afterEach(cleanup);

const run = async (deferred: boolean, change: (rows: Row[]) => Row[]) => {
  const rows: Row[] = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, n: i }));
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  let commits = 0;
  let api!: GridApi<Row>;
  const Example = () => {
    api = useGridApi<Row>({
      adapter,
      getRowId,
      ...(deferred && {
        live: deferredLive({ changedHighlight: { className: "changed", ttlMs: 150 } }),
      }),
    });
    return (
      <Profiler id="grid" onRender={() => void (commits += 1)}>
        <BMesh api={api} />
      </Profiler>
    );
  };
  const view = render(<Example />);
  await act(() => sleep(400));
  const text = () =>
    [...view.container.querySelectorAll("[data-bmesh-row-id]")].map(
      (row) =>
        `${row.getAttribute("data-bmesh-row-id")}=${row.querySelector('[data-bmesh-column-id="n"]')?.textContent}`,
    );
  const before = text();
  commits = 0;
  const next = change(rows);
  await act(async () => {
    adapter.setData(next);
    await sleep(60);
  });
  const waiting = { commits, same: text().join() === before.join() };
  commits = 0;
  if (deferred) {
    await act(async () => {
      await api.applyPending();
      await sleep(60);
    });
  }
  const marked = view.container.querySelectorAll(".changed").length;
  const applied = commits;
  await act(() => sleep(300));
  return {
    waiting,
    applied,
    marked,
    after: view.container.querySelectorAll(".changed").length,
    text: [...new Set(text())].sort(),
    want: next.map((r) => `${r.id}=${r.n}`).sort(),
  };
};

describe("what renders while a change waits, and at the apply", () => {
  it("a value: no commit in either", async () => {
    const r = await run(true, (rows) => rows.map((x) => (x.id === "r2" ? { ...x, n: 99 } : x)));
    console.log("value", r.waiting, r.applied, r.marked, r.after);
    expect(r.waiting).toEqual({ commits: 0, same: true });
    expect(r.text).toEqual(r.want);
    expect(r.marked).toBeGreaterThan(0);
    expect(r.after).toBe(0);
  });
  it("an insert and a delete: nothing while they wait", async () => {
    const change = (rows: Row[]) => [{ id: "new", n: 50 }, ...rows.filter((x) => x.id !== "r3")];
    const r = await run(true, change);
    const plain = await run(false, change);
    console.log(
      "structure",
      r.waiting,
      r.applied,
      r.marked,
      r.after,
      "plain commits",
      plain.waiting,
    );
    expect(r.waiting).toEqual({ commits: 0, same: true });
    expect(r.text).toEqual(r.want);
    expect(r.after).toBe(0);
  });
});
