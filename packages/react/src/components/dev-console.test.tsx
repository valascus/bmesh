// @vitest-environment happy-dom

// What the console says in development of a grid that cannot work: an adapter made on each render, and
// a grid that has no size.
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  makeCountingAdapter,
  settleReal,
  testGetRowId,
  type TestRow,
} from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let viewport: ViewportStub;
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  viewport = stubViewportSize(400, 600);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  viewport.restore();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const said = (code: string): number =>
  warn.mock.calls.filter(([text]) => String(text).includes(code)).length;

const grid = (adapter = makeCountingAdapter().adapter) => (
  <BMesh<TestRow> adapter={adapter} getRowId={testGetRowId} aria-label="Rows" />
);

describe("an adapter that is new on every render", () => {
  it("is named once", async () => {
    const view = render(grid());
    for (let i = 0; i < 4; i += 1) {
      await act(async () => settleReal());
      view.rerender(grid());
    }
    expect(said("adapter-churn")).toBe(1);
  });

  it("one adapter, and one swap for another, say nothing", async () => {
    const { adapter } = makeCountingAdapter();
    const view = render(<StrictMode>{grid(adapter)}</StrictMode>);
    await act(async () => settleReal());
    view.rerender(<StrictMode>{grid(adapter)}</StrictMode>);
    view.rerender(<StrictMode>{grid()}</StrictMode>);
    await act(async () => settleReal());
    expect(said("adapter-churn")).toBe(0);
  });
});

describe("a grid without a size", () => {
  /** As in a browser: the document has a width, and a shown element has a box, a hidden one none. */
  const shown = (isShown = true) => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1024);
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({
      length: isShown ? 1 : 0,
    } as DOMRectList);
  };

  const after = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

  const mount = async (height: number, width: number, isShown = true) => {
    vi.useFakeTimers();
    viewport.size.height = height;
    viewport.size.width = width;
    shown(isShown);
    const view = render(grid());
    await after(100);
    return view;
  };

  it.each([
    ["no height", 0, 600],
    ["no width", 400, 0],
    ["no size", 0, 0],
  ])("with %s is named once, after about a second", async (_name, height, width) => {
    await mount(height, width);
    expect(said("no-size")).toBe(0);
    await after(1500);
    await after(5000);
    expect(said("no-size")).toBe(1);
  });

  it("says nothing when it has one, when it is not shown, or when it is unmounted before", async () => {
    await mount(400, 600);
    await after(2000);
    cleanup();
    await mount(0, 0, false);
    await after(2000);
    cleanup();
    const view = await mount(0, 600);
    view.unmount();
    await after(2000);
    expect(said("no-size")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says nothing where nothing is laid out, as in a DOM for tests", async () => {
    vi.useFakeTimers();
    viewport.size.height = 0;
    render(grid());
    await after(2000);
    expect(said("no-size")).toBe(0);
  });

  it("says nothing of a grid without rows, which has no height to give them", async () => {
    vi.useFakeTimers();
    viewport.size.height = 0;
    shown();
    const { adapter } = makeCountingAdapter({ hang: true });
    render(grid(adapter));
    await after(2000);
    expect(said("no-size")).toBe(0);
  });
});
