/** Reproduction of the review of stream (c): the guard of the toolbar is only in `resolveBulkAction`. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Sel, type GridApi } from "@bmesh/core";
import { BMeshToolbar } from "./grid-toolbar";

afterEach(() => cleanup());

it("a custom toolbar cannot run a bulk action on the rows from before a range that is being read", () => {
  const snapshot = { selection: Sel.fromIds(["r3"]), rangeResolving: true, columnFilters: {} };
  const api = {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    getCapabilities: () => ({ totalCount: "exact" }),
    getSelectionCount: () => ({ value: 1, precision: "exact" }),
  } as unknown as GridApi<{ id: string }>;
  const onClick = vi.fn();
  render(
    <BMeshToolbar
      api={api}
      bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick }]}
      renderEnd={(context) => (
        <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
          Go
        </button>
      )}
    />,
  );
  screen.getByRole("button", { name: "Go" }).click();
  expect(onClick).not.toHaveBeenCalled();
});
