// @vitest-environment happy-dom
/** Row actions that a lock concerns: `unlessRowLocked`, and the buttons that say why. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  InMemoryAdapter,
  resolveRowActionState,
  type ColumnDef,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import { StrictMode, useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useGridApi } from "../hooks/use-grid-api";
import { createLiveRegion } from "../interactions/announcer";
import { isRowLocked, unlessRowLocked } from "../interactions/row-lock";
import { sayRefusal } from "../interactions/say-refusal";
import type { RequestConfirm } from "../interactions/run-row-action";
import { BMesh } from "./bmesh";
import { renderRowActions } from "./render-row-actions";

interface Row {
  id: string;
  locked: boolean;
}

afterEach(cleanup);

const settle = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
  });
const REASON = "A closed item cannot be split";
const columns: readonly ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "Id" },
  { id: "locked", field: "locked", type: "boolean", header: "Locked" },
];

const mount = async ({
  displayMax = 2,
  split = {},
  requestConfirm,
  announcer,
}: {
  announcer?: false | ((message: string) => void);
  displayMax?: number;
  split?: Partial<RowAction<Row>>;
  requestConfirm?: RequestConfirm<Row>;
} = {}) => {
  const onSplit = vi.fn();
  const onOpen = vi.fn();
  const getRowId = (row: Row) => row.id;
  const rows = [
    { id: "a", locked: false },
    { id: "b", locked: true },
  ];
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  const actions: RowAction<Row>[] = [
    { id: "open", label: "Open", scope: "row", onClick: onOpen },
    unlessRowLocked<Row>(
      { id: "split", label: "Split", scope: "row", onClick: onSplit, ...split },
      REASON,
    ),
  ];
  const overlays = [
    {
      id: "actions",
      type: "actions" as const,
      header: "Actions",
      actions,
      renderCell: renderRowActions,
    },
  ];
  let api!: GridApi<Row>;
  const App = ({ lock }: { lock: (row: Row) => boolean }) => {
    api = useGridApi<Row>({
      adapter,
      getRowId,
      columns: overlays,
      deferUntilSized: false,
      announcer,
      interaction: { isRowLocked: lock, rowName: ({ id }) => `Item ${id}` },
    });
    return (
      <BMesh
        api={api}
        aria-label="Items"
        actionsDisplayMax={displayMax}
        {...(requestConfirm ? { requestConfirm } : {})}
      />
    );
  };
  const { rerender } = render(<App lock={(row) => row.locked} />);
  act(() => void api.setViewport({ containerHeight: 400, containerWidth: 900 }));
  await settle();
  return {
    api,
    adapter,
    onSplit,
    onOpen,
    again: (lock: (row: Row) => boolean) => rerender(<App lock={lock} />),
  };
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("a locked row", () => {
  it("keeps the action that reads, and says why the other is not available", async () => {
    const h = await mount();
    const split = button("Split: Item b");
    expect(split.getAttribute("aria-disabled")).toBe("true");
    expect(split.title).toBe(REASON);
    expect(split.disabled).toBe(false); // so the keyboard gets there, and it is read out
    fireEvent.click(split);
    fireEvent.click(button("Open: Item b"));
    expect(h.onSplit).not.toHaveBeenCalled();
    expect(h.onOpen).toHaveBeenCalledTimes(1);

    const other = button("Split: Item a");
    expect(other.hasAttribute("aria-disabled")).toBe(false);
    expect(other.title).toBe("");
    fireEvent.click(other);
    expect(h.onSplit).toHaveBeenCalledTimes(1);
  });

  it("does the same in the row menu, which closes with an act", async () => {
    const h = await mount({ displayMax: 0 });
    fireEvent.click(button("More actions: Item b"));
    const split = screen.getByRole("menuitem", { name: "Split" });
    expect(split.getAttribute("aria-disabled")).toBe("true");
    expect(split.title).toBe(REASON);
    fireEvent.click(split);
    expect(h.onSplit).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("is asked with the current row: a live value locks the button", async () => {
    const h = await mount();
    expect(button("Split: Item a").title).toBe("");
    act(() => void h.adapter.setData(["a", "b"].map((id) => ({ id, locked: true }))));
    await settle();
    expect(button("Split: Item a").title).toBe(REASON);
  });

  it("is asked again when the act runs: the lock came after the button, or during the question", async () => {
    let answer!: (yes: boolean) => void;
    const requestConfirm = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const h = await mount({ split: { requiresConfirm: true }, requestConfirm });
    const failed: string[] = [];
    h.api.events.warning.subscribe((event) => failed.push(event.kind));
    fireEvent.click(button("Split: Item a"));
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    h.again(() => true);
    await act(async () => answer(true));
    expect(h.onSplit).not.toHaveBeenCalled();
    expect(failed).toEqual(["action-failed"]); // not in silence
  });

  it("tells the app the reason when it refuses the act itself: no button showed it", async () => {
    const h = await mount();
    const said: string[] = [];
    h.api.events.warning.subscribe((event) => {
      if (event.kind === "action-failed") said.push(event.message);
    });
    h.again(() => true);
    await act(async () => void fireEvent.click(button("Split: Item a")));
    expect(h.onSplit).not.toHaveBeenCalled();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(REASON);
  });

  it("shows and announces the reason of an act that it refuses late, until the next key", async () => {
    const h = await mount();
    const shown = () => document.querySelector(".bmesh-root > .bmesh-refusal");
    h.again(() => true);
    await act(async () => void fireEvent.click(button("Split: Item a")));
    await vi.waitFor(() => expect(shown()?.textContent).toBe(REASON));
    expect(shown()!.role).toBe("alert");
    // A second one replaces the first.
    const first = shown();
    sayRefusal(h.api, "split", "b", REASON);
    await vi.waitFor(() => expect(shown()).not.toBe(first));
    expect(document.querySelectorAll(".bmesh-refusal")).toHaveLength(1);
    fireEvent.keyDown(button("Split: Item a"), { key: "ArrowLeft" });
    expect(shown()).toBeNull();
  });

  // The status line of the page has room for one text, and the count of the rows came after the reason.
  it("the reason is not lost when rows land at the same moment", async () => {
    const h = await mount();
    const status = document.querySelector<HTMLElement>(".bmesh-status")!;
    const page = createLiveRegion();
    page.attach(document.createElement("div"));
    h.again(() => true);
    await act(async () => void fireEvent.click(button("Split: Item a")));
    page.say("2 rows loaded");
    const alert = () => document.querySelector(".bmesh-refusal[role=alert]");
    await vi.waitFor(() => expect(alert()?.textContent).toBe(REASON));
    page.say("3 rows loaded");
    expect(status.textContent).toBe("3 rows loaded");
    expect(alert()!.textContent).toBe(REASON);
    page.dispose();
  });

  it("gives the reason to the `announcer` of the app, and says nothing with `false`", async () => {
    for (const announcer of [vi.fn(), false as const]) {
      const h = await mount({ announcer });
      h.again(() => true);
      await act(async () => void fireEvent.click(button("Split: Item a")));
      const shown = () => document.querySelector(".bmesh-refusal");
      await vi.waitFor(() => expect(shown()?.textContent).toBe(REASON));
      expect(document.querySelector("[role=alert]")).toBeNull();
      expect(document.querySelector(".bmesh-status")!.textContent).toBe("");
      if (announcer) expect(announcer).toHaveBeenCalledWith(REASON, "action");
      cleanup();
      expect(document.querySelector(".bmesh-refusal")).toBeNull();
    }
  });

  it("runs the act when the option unlocked the row: the answer of the last render does not count", async () => {
    const h = await mount();
    h.again(() => false);
    await settle();
    fireEvent.click(button("Split: Item b"));
    expect(h.onSplit).toHaveBeenCalledTimes(1);
  });

  it("is available again when a live value unlocks the row", async () => {
    const h = await mount();
    act(() => void h.adapter.setData(["a", "b"].map((id) => ({ id, locked: false }))));
    await settle();
    expect(button("Split: Item b").title).toBe("");
    expect(button("Split: Item b").hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(button("Split: Item b"));
    expect(h.onSplit).toHaveBeenCalledTimes(1);
  });
});

it("a function that throws locks the row, and the grid still stands", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const h = await mount();
  h.again(() => {
    throw new Error("of the app");
  });
  await act(async () => void fireEvent.click(button("Split: Item a")));
  await settle();
  expect(h.onSplit).not.toHaveBeenCalled();
  expect(button("Split: Item a").title).toBe(REASON);
  fireEvent.click(button("Open: Item a"));
  expect(h.onOpen).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
  error.mockRestore();
});

it("two grids with the same actions ask their own option", async () => {
  const onSplit = vi.fn();
  const split = unlessRowLocked<Row>(
    { id: "split", label: "Split", scope: "row", onClick: onSplit },
    REASON,
  );
  const overlays = [
    { id: "actions", type: "actions" as const, actions: [split], renderCell: renderRowActions },
  ];
  const getRowId = (row: Row) => row.id;
  const Grid = ({ name, locked }: { name: string; locked: boolean }) => {
    const [adapter] = useState(
      () => new InMemoryAdapter<Row>({ rows: [{ id: "a", locked }], columns, getRowId }),
    );
    const api = useGridApi<Row>({
      adapter,
      getRowId,
      columns: overlays,
      deferUntilSized: false,
      interaction: { isRowLocked: () => locked, rowName: () => name },
    });
    useLayoutEffect(
      () => void api.setViewport({ containerHeight: 400, containerWidth: 900 }),
      [api],
    );
    return <BMesh api={api} aria-label={name} />;
  };
  render(
    <StrictMode>
      <Grid name="one" locked />
      <Grid name="two" locked={false} />
    </StrictMode>,
  );
  await settle();
  expect(button("Split: one").title).toBe(REASON);
  expect(button("Split: two").title).toBe("");
  fireEvent.click(button("Split: one"));
  await act(async () => void fireEvent.click(button("Split: two")));
  expect(onSplit).toHaveBeenCalledTimes(1);
});

describe("the arrow keys on an action", () => {
  it("move the focus, and leave the shortcuts of the browser alone", async () => {
    await mount();
    const open = button("Open: Item b");
    open.focus();
    expect(fireEvent.keyDown(open, { key: "ArrowRight" })).toBe(false);
    expect(document.activeElement).toBe(button("Split: Item b"));
    open.focus();
    // Alt+Left is "back" on Windows and Linux, Cmd+Left on a Mac.
    expect(fireEvent.keyDown(open, { key: "ArrowLeft", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(open, { key: "ArrowLeft", metaKey: true })).toBe(true);
    expect(document.activeElement).toBe(open);
  });
});

describe("what the action says of itself", () => {
  it("holds as before: without a reason the button is `disabled`", async () => {
    await mount({ split: { disabled: ({ id }) => id === "a" } });
    expect(button("Split: Item a").disabled).toBe(true);
    expect(button("Split: Item b").title).toBe(REASON);
  });

  it("has its own reason, and one for an available action is not said", async () => {
    const own = { disabledReason: () => "Split already" };
    await mount({ split: { ...own, disabled: ({ id }) => id === "a" } });
    expect(button("Split: Item a").title).toBe("Split already");
    cleanup();
    await mount({ split: own });
    expect(button("Split: Item a").title).toBe("");
  });

  it("is disabled in the default buttons too, which say no reason", () => {
    const action = unlessRowLocked<Row>(
      { id: "x", label: "X", scope: "row", disabled: () => true, onClick: () => {} },
      REASON,
    );
    const ctx = { gridApi: {} as GridApi<Row>, refresh: () => {}, closeMenu: () => {} };
    // A grid without the option: nothing is locked.
    expect(isRowLocked(ctx.gridApi, { id: "a", locked: true })).toBe(false);
    expect(resolveRowActionState(action, { id: "a", locked: true }, ctx)).toEqual({
      visible: true,
      disabled: true,
    });
  });
});
