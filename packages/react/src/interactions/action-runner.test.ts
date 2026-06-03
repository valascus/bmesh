import { describe, expect, it, vi } from "vitest";
import type { GridApi, GridWarningEvent, RowAction } from "@hbfs-grid/core";
import { createActionRunner } from "./action-runner";

interface Row {
  id: string;
}

const makeApi = (warn: (e: GridWarningEvent) => void) =>
  ({
    refetch: vi.fn(),
    events: { warning: { subscribe: () => () => {} } },
    _emitWarning: warn,
  }) as unknown as GridApi<Row>;

describe("createActionRunner", () => {
  it("marks an action pending while a promise is in flight and clears it on resolve", async () => {
    let resolve!: () => void;
    const action: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: () => new Promise<void>((r) => (resolve = r)),
    };
    const changes: boolean[] = [];
    const runner = createActionRunner<Row>({
      api: makeApi(() => {}),
      onPendingChange: (id, pending) => {
        if (id === "open") changes.push(pending);
      },
    });
    const done = runner.runRow(action, { id: "a" }, () => {});
    expect(runner.isPending("open")).toBe(true);
    resolve();
    await done;
    expect(runner.isPending("open")).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("is a no-op when the same action is clicked while pending", async () => {
    const onClick = vi.fn(() => new Promise<void>(() => {}));
    const action: RowAction<Row> = { id: "open", label: "Open", scope: "row", onClick };
    const runner = createActionRunner<Row>({ api: makeApi(() => {}), onPendingChange: () => {} });
    void runner.runRow(action, { id: "a" }, () => {});
    void runner.runRow(action, { id: "a" }, () => {});
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("clears pending and emits a warning when onClick rejects", async () => {
    const warnings: GridWarningEvent[] = [];
    const action: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: () => Promise.reject(new Error("boom")),
    };
    const runner = createActionRunner<Row>({
      api: makeApi((e) => warnings.push(e)),
      onPendingChange: () => {},
    });
    await runner.runRow(action, { id: "a" }, () => {});
    expect(runner.isPending("open")).toBe(false);
    expect(warnings[0]).toMatchObject({ kind: "action-failed", actionId: "open", scope: "row" });
  });
});
