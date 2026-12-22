/** @vitest-environment happy-dom */
/** Review of the deferred live mode in React: what a change of `pendingCount` renders. */
import { Profiler } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { deferredLive, InMemoryAdapter } from "@bmesh/core";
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
const frame = (): Promise<void> => new Promise((r) => setTimeout(r, 40));
let restoreLayout: () => void;
beforeAll(() => void (restoreLayout = stubLayout()));
afterAll(() => restoreLayout());
afterEach(cleanup);

const count = async (banner: boolean): Promise<{ commits: number; app: number }> => {
  let rows: Row[] = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, n: i }));
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  let commits = 0;
  let app = 0;
  const Example = () => {
    app += 1;
    const api = useGridApi<Row>({ adapter, getRowId, live: deferredLive() });
    return (
      <Profiler id="grid" onRender={() => (commits += 1)}>
        <BMesh api={api} {...(banner ? { renderBanner: ({ live }) => live.pendingCount } : {})} />
      </Profiler>
    );
  };
  render(<Example />);
  await act(frame);
  await act(frame);
  // The first patch also makes the list stale; only the count changes after it.
  for (let k = 0; k < 11; k += 1) {
    if (k === 1) commits = app = 0;
    rows = rows.map((row, i) => (i === k ? { ...row, n: 1000 + k } : row));
    await act(async () => {
      adapter.setData(rows);
      await frame();
    });
  }
  return { commits, app };
};

describe("review: renders while the count of waiting changes grows", () => {
  it("V1 a grid without a banner does not render", async () => {
    expect(await count(false)).toEqual({ commits: 0, app: 0 });
  });
  it("V2 a grid with a banner renders once per change", async () => {
    expect(await count(true)).toEqual({ commits: 10, app: 0 });
  });
});
