import { describe, expect, it, vi } from "vitest";
import type { RowAction } from "@bmesh/core";
import type { ActionRunner } from "./action-runner";
import { runRowActionWithConfirm } from "./run-row-action";

interface Row {
  id: string;
}

const makeRunner = (pending = false): ActionRunner<Row> & { runRow: ReturnType<typeof vi.fn> } => ({
  runRow: vi.fn(() => Promise.resolve(true)),
  runBulk: vi.fn(() => Promise.resolve(true)),
  isPending: () => pending,
});

const action = (over: Partial<RowAction<Row>> = {}): RowAction<Row> => ({
  id: "delete",
  label: "Delete",
  scope: "row",
  onClick: vi.fn(),
  ...over,
});

describe("runRowActionWithConfirm", () => {
  it("runs immediately when the action does not require confirmation", () => {
    const runner = makeRunner();
    const closeMenu = vi.fn();
    runRowActionWithConfirm({
      runner,
      action: action(),
      row: { id: "a" },
      rowId: "a",
      closeMenu,
    });
    expect(runner.runRow).toHaveBeenCalledTimes(1);
    expect(runner.runRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: "delete" }),
      { id: "a" },
      closeMenu,
    );
  });

  it("does not run when requiresConfirm is set and there is no requestConfirm, and says so", async () => {
    const runner = makeRunner();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await runRowActionWithConfirm({
      runner,
      action: action({ requiresConfirm: true }),
      row: { id: "a" },
      rowId: "a",
      closeMenu: () => {},
    });
    expect(runner.runRow).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("requestConfirm"));
    error.mockRestore();
  });

  it("takes a dialog that rejects for a no, and can be asked again", async () => {
    const runner = makeRunner();
    const confirming = new Set<string>();
    const ask = (requestConfirm: () => Promise<boolean>) =>
      runRowActionWithConfirm({
        runner,
        action: action({ requiresConfirm: true }),
        row: { id: "a" },
        rowId: "a",
        closeMenu: () => {},
        requestConfirm,
        confirming,
      });
    // The buttons have no `catch`: a rejection would be one that nobody handles.
    await expect(ask(() => Promise.reject(new Error("not loaded")))).resolves.toBeUndefined();
    expect(runner.runRow).not.toHaveBeenCalled();
    await ask(() => Promise.resolve(true));
    expect(runner.runRow).toHaveBeenCalledTimes(1);
  });

  it("defers to requestConfirm and only runs when confirmed", async () => {
    const runner = makeRunner();
    const requestConfirm = vi.fn(() => Promise.resolve(true));
    runRowActionWithConfirm({
      runner,
      action: action({ requiresConfirm: true, tone: "danger" }),
      row: { id: "a" },
      rowId: "a",
      closeMenu: () => {},
      requestConfirm,
    });
    expect(requestConfirm).toHaveBeenCalledWith({
      actionId: "delete",
      label: "Delete",
      rowId: "a",
      tone: "danger",
    });
    expect(runner.runRow).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(runner.runRow).toHaveBeenCalledTimes(1);
  });

  it("does not run when the confirm resolves false", async () => {
    const runner = makeRunner();
    runRowActionWithConfirm({
      runner,
      action: action({ requiresConfirm: true }),
      row: { id: "a" },
      rowId: "a",
      closeMenu: () => {},
      requestConfirm: () => Promise.resolve(false),
    });
    await Promise.resolve();
    expect(runner.runRow).not.toHaveBeenCalled();
  });

  it("does not open a second confirm while one is in flight (shared confirming set)", () => {
    const runner = makeRunner();
    const confirming = new Set<string>();
    const requestConfirm = vi.fn(() => new Promise<boolean>(() => {}));
    const opts = {
      runner,
      action: action({ requiresConfirm: true }),
      row: { id: "a" },
      rowId: "a",
      closeMenu: () => {},
      requestConfirm,
      confirming,
    };
    runRowActionWithConfirm(opts);
    runRowActionWithConfirm(opts);
    expect(requestConfirm).toHaveBeenCalledTimes(1);
  });
});
