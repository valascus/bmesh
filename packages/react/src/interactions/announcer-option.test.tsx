import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { BMeshParts } from "../components/parts";
import { initGridOptions } from "../hooks/grid-options";
import { settleReal, testGetRowId, type TestRow } from "../hooks/test-adapters";

afterEach(() => cleanup());

const grid = (): GridApi<TestRow> =>
  createGrid<TestRow>({
    adapter: new InMemoryAdapter<TestRow>({
      rows: [
        { id: "1", amount: 1 },
        { id: "2", amount: 2 },
      ] as TestRow[],
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId: testGetRowId,
    }),
    getRowId: testGetRowId,
    enabled: false,
  });

const mount = async (api: GridApi<TestRow>) => {
  const view = render(
    <BMeshParts.Root api={api}>
      <BMeshParts.Grid aria-label="Items">
        <BMeshParts.Header />
        <BMeshParts.Body />
      </BMeshParts.Grid>
    </BMeshParts.Root>,
  );
  await act(async () => {
    api.start();
    await settleReal();
  });
  return view;
};

const statusText = (container: HTMLElement): string =>
  Array.from(container.querySelectorAll('[role="status"].bmesh-status'))
    .map((element) => element.textContent ?? "")
    .join("|");

describe("announcer option (D-35)", () => {
  it("undefined: the internal live region announces", async () => {
    const api = grid();
    initGridOptions(api, {});
    const { container } = await mount(api);
    expect(statusText(container)).toMatch(/2/);
    api.destroy();
  });

  it("false: silent", async () => {
    const api = grid();
    initGridOptions(api, { announcer: false });
    const { container } = await mount(api);
    expect(statusText(container)).toBe("");
    api.destroy();
  });

  it("a function: the app announces and the internal region stays empty", async () => {
    const api = grid();
    const announcer = vi.fn();
    initGridOptions(api, { announcer });
    const { container } = await mount(api);
    expect(announcer).toHaveBeenCalledWith(expect.stringMatching(/2/), "loaded");
    expect(statusText(container)).toBe("");
    api.destroy();
  });
});
