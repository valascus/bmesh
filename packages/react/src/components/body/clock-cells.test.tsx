// @vitest-environment happy-dom
import { memo } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGridApi } from "../../hooks/use-grid-api";
import { stubViewportSize, type ViewportStub } from "../../hooks/test-viewport";
import type { ReactColumnOverlay } from "../../types/react-column-overlay";
import { BMesh } from "../bmesh";

interface Row {
  id: string;
  due: string;
}
const clock = { now: () => Date.now(), timeZone: "Europe/London" };
const dayAt = (now: number): string =>
  new Intl.DateTimeFormat("sv", { timeZone: clock.timeZone }).format(now);
const say = (due: string, now: number): string => (due < dayAt(now) ? `Overdue ${due}` : due);

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(320, 900);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  viewport.restore();
});

/** Keeps its result by its props, as the React Compiler does. */
const Due = memo(({ due }: { due: string }) => <b>{say(due, clock.now())}</b>);

const setup = async (at: string, { declared = true, first = "2026-12-21" } = {}) => {
  vi.useFakeTimers({ now: Date.parse(at) });
  const due: ColumnDef<Row> = { id: "due", field: "due", type: "string", usesClock: declared };
  const adapter = new InMemoryAdapter<Row>({
    rows: [
      { id: "a", due: first },
      { id: "b", due: "2026-12-30" },
    ],
    columns: [
      { id: "id", field: "id", type: "string" },
      due,
      { ...due, id: "drawn" },
      { id: "plain", field: "due", type: "string" },
    ],
    getRowId: (row) => row.id,
  });
  const getRows = vi.spyOn(adapter, "getRows");
  const drawnPlain = vi.fn(({ row }: { row: Row }) => <i>{row.id}</i>);
  const columns: readonly ReactColumnOverlay<Row>[] = [
    { id: "due", formatValue: (_, row, _column, context) => say(row.due, context.now()) },
    { id: "drawn", renderCell: ({ row }) => <Due due={row.due} /> },
    { id: "plain", renderCell: drawnPlain },
  ];
  const seen = { api: undefined as unknown as GridApi<Row>, renders: 0, publications: 0 };
  const Page = () => {
    const api = useGridApi<Row>({ adapter, getRowId: (row) => row.id, columns, clock });
    seen.api = api;
    seen.renders += 1;
    return <BMesh api={api} aria-label="Items" />;
  };
  const view = render(<Page />);
  await act(() => vi.advanceTimersByTimeAsync(200));
  seen.api.subscribe(() => (seen.publications += 1));
  const cells = (column: string) =>
    [
      ...view.container.querySelectorAll(`[data-bmesh-row-id] [data-bmesh-column-id="${column}"]`),
    ].map((cell) => cell.textContent);
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  return { ...view, seen, getRows, cells, pass, drawnPlain };
};
const MINUTE = 60_000;

describe("T-SUM-08 a page that is left open past midnight", () => {
  it("writes the cells of `usesClock` columns again, without a request or a publication", async () => {
    const { seen, getRows, cells, pass } = await setup("2026-12-21T23:50:00Z");
    expect(cells("due")).toEqual(["2026-12-21", "2026-12-30"]);
    const before = { renders: seen.renders, requests: getRows.mock.calls.length };
    await pass(9 * MINUTE);
    expect(cells("due")).toEqual(["2026-12-21", "2026-12-30"]);
    await pass(MINUTE);
    expect(cells("due")).toEqual(["Overdue 2026-12-21", "2026-12-30"]);
    expect(cells("drawn")).toEqual(["Overdue 2026-12-21", "2026-12-30"]);
    expect({ renders: seen.renders, requests: getRows.mock.calls.length }).toEqual(before);
    expect(seen.publications).toBe(0);
  });

  it("takes the day of the business time zone, also when the clocks change", async () => {
    // Midnight in London is 23:00 UTC in summer.
    const { cells, pass } = await setup("2026-06-30T22:55:00Z", { first: "2026-06-30" });
    expect(cells("due")[0]).toBe("2026-06-30");
    await pass(5 * MINUTE);
    expect(cells("due")[0]).toBe("Overdue 2026-06-30");
  });

  it("is right soon after the computer slept through midnight", async () => {
    const { cells, pass } = await setup("2026-12-21T20:00:00Z");
    vi.setSystemTime(Date.parse("2026-12-22T08:00:00Z"));
    await pass(15 * MINUTE);
    expect(cells("due")[0]).toBe("Overdue 2026-12-21");
  });

  it("keeps the element of a drawn cell on every other change", async () => {
    const { container, seen, pass } = await setup("2026-12-21T12:00:00Z");
    const drawn = () => container.querySelector('[data-bmesh-column-id="drawn"] b');
    const before = drawn();
    act(() => void seen.api.focusCell("a", "drawn"));
    await pass(30 * MINUTE);
    expect(drawn()).toBe(before);
  });

  it("has no timer without such a column, while it is hidden, or once the grid is gone", async () => {
    const without = await setup("2026-12-21T12:00:00Z", { declared: false });
    const idle = vi.getTimerCount();
    without.unmount();
    vi.useRealTimers();
    const { seen, pass, unmount } = await setup("2026-12-21T12:00:00Z");
    expect(vi.getTimerCount()).toBe(idle + 1);
    act(() => void seen.api.applyColumnState({ hidden: ["due", "drawn"] }));
    await pass(200);
    expect(vi.getTimerCount()).toBe(idle);
    act(() => void seen.api.applyColumnState({ hidden: [] }));
    await pass(200);
    expect(vi.getTimerCount()).toBe(idle + 1);
    unmount();
    await pass(200);
    expect(vi.getTimerCount()).toBe(0);
  });
});
