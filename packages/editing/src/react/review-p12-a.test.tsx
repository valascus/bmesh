// @vitest-environment happy-dom
/** The editor host on a real `<BMesh>`; what needs a layout is in `bmesh-editing.spec.ts`. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler, StrictMode, type ReactElement } from "react";
import { childRows, createGrid, editSeamsOf, getChildRowId, interactionOf } from "@bmesh/core";
import { BMesh, type ReactColumnOverlay } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createEditSession } from "../cell/cell-session";
import { createEditChannel } from "../cell/edit-channel";
import {
  itemAdapter,
  itemColumns,
  makeItems,
  mountCells,
  type CellHarness,
  type HarnessOptions,
  type Item,
} from "../cell/cell.harness";
import { CellEditing } from "./cell-editing";

afterEach(cleanup);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  // happy-dom keeps the callback of a MutationObserver in a WeakRef and nowhere else: after a garbage
  // collection no observer hears anything. A browser keeps it as long as the observed element.
  vi.stubGlobal(
    "WeakRef",
    class<T> {
      constructor(private readonly value: T) {}
      deref(): T {
        return this.value;
      }
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

const cell = (rowId: string, columnId: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const input = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input")!;
const frame = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });

/** The grid draws rows over several frames; how many depends on the machine. */
const eventually = (check: () => void): Promise<void> =>
  vi.waitFor(
    async () => {
      await frame();
      check();
    },
    { timeout: 10_000 },
  );

const mount = async (
  options: HarnessOptions = {},
  wrap: (grid: ReactElement) => ReactElement = (grid) => grid,
): Promise<CellHarness & { settled(): Promise<void> }> => {
  const h = await mountCells({ ...options, attach: false });
  render(
    wrap(
      <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
    ),
  );
  const settled = async (): Promise<void> => {
    await act(() => h.settle());
    await frame();
  };
  await settled();
  return Object.assign(h, { settled });
};
const open = (rowId: string, columnId: string, key = "F2"): void => {
  act(() => cell(rowId, columnId).focus());
  fireEvent.keyDown(cell(rowId, columnId), { key });
};

describe("review of P12 stream (a)", () => {
  it("two options with one label: the option that was picked is saved", async () => {
    const h = await mount({
      editors: {
        name: {
          kind: "select",
          options: [
            { value: "ACME-UK", label: "Acme" },
            { value: "ACME-US", label: "Acme" },
          ],
        },
      },
    });
    open("r0", "name");
    const select = document.querySelector<HTMLSelectElement>(".bmesh-edit-host select")!;
    const last = select.options[select.options.length - 1]!;
    fireEvent.change(select, { target: { value: last.value } });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(h.saves[0]?.request.value).toBe("ACME-US");
  });
});
