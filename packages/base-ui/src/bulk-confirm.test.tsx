// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryAdapter,
  Sel,
  type BMeshMessages,
  type BulkAction,
  type GridApi,
  type GridWarningEvent,
} from "@bmesh/core";
import {
  BMeshToolbar,
  createActionRunner,
  runBulkActionWithConfirm,
  useConfirmDialogState,
  useGridApi,
  type BMeshToolbarProps,
} from "@bmesh/react";
import { BMeshBulkToolbar } from "./bulk-toolbar";
import { BMeshConfirmDialog } from "./confirm-dialog";

interface Row {
  id: string;
  amount: number;
}

afterEach(() => cleanup());

const getRowId = (row: Row): string => row.id;

const mount = async (
  options: {
    messages?: BMeshMessages;
    requestConfirm?: BMeshToolbarProps<Row>["requestConfirm"];
    disabled?: BulkAction<Row>["disabled"];
    noConfirm?: boolean;
  } = {},
) => {
  const onClick = vi.fn();
  const onAnnounce = vi.fn();
  const warnings: GridWarningEvent[] = [];
  const action: BulkAction<Row> = {
    id: "delete",
    label: "Delete",
    scope: "bulk",
    tone: "danger",
    requiresConfirm: true,
    onClick,
    ...(options.disabled ? { disabled: options.disabled } : {}),
  };
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 1200 }, (_, index) => ({ id: `r${index}`, amount: index })),
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });
  let api!: GridApi<Row>;
  const Page = () => {
    api = useGridApi<Row>({
      adapter,
      getRowId,
      ...(options.messages ? { messages: options.messages } : {}),
    });
    const confirm = useConfirmDialogState(api);
    return (
      <>
        <BMeshToolbar
          api={api}
          bulkActions={[action]}
          onAnnounce={onAnnounce}
          {...(options.noConfirm
            ? {}
            : { requestConfirm: options.requestConfirm ?? confirm.request })}
          renderStart={(context) => <BMeshBulkToolbar context={context} />}
        />
        <BMeshConfirmDialog state={confirm} />
      </>
    );
  };
  const view = render(<Page />);
  api.events.warning.subscribe((event) => warnings.push(event));
  await act(async () => {
    api.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const press = (name: string): Promise<void> =>
    act(async () => screen.getByRole("button", { name }).click());
  return { api, onClick, onAnnounce, warnings, press, view };
};

const dialog = (): HTMLElement | null => document.querySelector("[data-bmesh-confirm-dialog]");

describe("a bulk action with requiresConfirm", () => {
  it("asks first, says for how many rows, and runs after the yes", async () => {
    const { api, onClick, onAnnounce, press } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1", "r2"])));
    await press("Delete");
    expect(onClick).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Delete");
    expect(dialog()?.textContent).toContain("2 rows selected");
    await press("Confirm");
    expect(onClick).toHaveBeenCalledTimes(1);
    expect([...onClick.mock.calls[0]![0].include.keys()]).toEqual(["r1", "r2"]);
    expect(onAnnounce).toHaveBeenCalledWith("Delete applied to 2 rows");
    expect(dialog()).toBeNull();
  });

  it("does not run after a no, and can be asked again", async () => {
    const { api, onClick, onAnnounce, press } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    await press("Cancel");
    expect(onClick).not.toHaveBeenCalled();
    expect(onAnnounce).not.toHaveBeenCalled();
    await press("Delete");
    expect(dialog()?.textContent).toContain("1 row selected");
  });

  it("does not run without requestConfirm, and names the prop", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { api, onClick, onAnnounce, press } = await mount({ noConfirm: true });
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    expect(onClick).not.toHaveBeenCalled();
    expect(onAnnounce).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("<BMeshToolbar>"));
    error.mockRestore();
  });

  it("takes a dialog that throws for a no, and can be asked again", async () => {
    let fails = true;
    const { api, onClick, press } = await mount({
      requestConfirm: () => {
        if (fails) throw new Error("no dialog");
        return Promise.resolve(true);
      },
    });
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    expect(onClick).not.toHaveBeenCalled();
    fails = false;
    await press("Delete");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("INV-7 says a number only as certain as it is", async () => {
    const { api, press } = await mount();
    act(() => void api.selectAllMatching());
    const count = vi.spyOn(api, "getSelectionCount");
    await press("Delete");
    expect(dialog()?.textContent).toContain("1200 rows selected");
    await press("Cancel");
    count.mockReturnValue({ value: 1200, precision: "approximate" });
    await press("Delete");
    expect(dialog()?.textContent).toContain("About 1200 rows selected");
    await press("Cancel");
    count.mockReturnValue({ value: 0, precision: "unknown" });
    await press("Delete");
    expect(dialog()?.textContent).toContain("All matching rows selected");
    expect(dialog()?.textContent).not.toMatch(/\d/);
  });

  it("keeps the number true while it asks, and runs on the rows that it named last", async () => {
    const { api, onClick, press } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1", "r2", "r3"])));
    await press("Delete");
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    expect(dialog()?.textContent).toContain("1 row selected");
    await press("Confirm");
    expect(onClick).toHaveBeenCalledTimes(1);
    expect([...onClick.mock.calls[0]![0].include.keys()]).toEqual(["r1"]);
  });

  it("closes without running when nothing is selected any more", async () => {
    const { api, onClick, warnings, press } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    await act(async () => api.clearSelection());
    expect(dialog()).toBeNull();
    expect(onClick).not.toHaveBeenCalled();
    expect(warnings).toContainEqual(
      expect.objectContaining({ kind: "action-confirm-dismissed", actionId: "delete" }),
    );
  });

  it("asks a dialog of the app again when the rows changed while it was open", async () => {
    const answers: ((yes: boolean) => void)[] = [];
    const said: (number | undefined)[] = [];
    const { api, onClick, press } = await mount({
      requestConfirm: (request) => {
        said.push(request.selection?.().count);
        return new Promise((resolve) => answers.push(resolve));
      },
    });
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    // A second press while it is open opens no second one.
    await press("Delete");
    act(() => void api.setSelection(Sel.fromIds(["r1", "r2"])));
    await act(async () => answers[0]!(true));
    expect(onClick).not.toHaveBeenCalled();
    expect(said).toEqual([1, 2]);
    await act(async () => answers[1]!(true));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]![0].include.size).toBe(2);
  });

  it("speaks the language of the grid", async () => {
    const { api, press } = await mount({
      messages: {
        "bmesh.confirm.title": "Aktion bestätigen",
        "grid.selectedRows": { one: "{rowCount} Zeile", other: "{rowCount} Zeilen" },
      },
    });
    act(() => void api.setSelection(Sel.fromIds(["r1", "r2"])));
    await press("Delete");
    expect(dialog()?.textContent).toContain("Aktion bestätigen");
    expect(dialog()?.textContent).toContain("2 Zeilen");
  });

  it("leaves nothing behind when the page goes away while it asks", async () => {
    const { api, onClick, press, view } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    view.unmount();
    const count = vi.spyOn(api, "getSelectionCount");
    await act(async () => void api.clearSelection());
    expect(count).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not run on rows for which the action is disabled by the time of the yes", async () => {
    const { api, onClick, press } = await mount({
      disabled: (selection) => selection.include.has("r9"),
    });
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    act(() => void api.setSelection(Sel.fromIds(["r1", "r9"])));
    if (dialog()) await press("Confirm");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("takes a dialog that rejects for a no, and can be asked again", async () => {
    const { api } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    const onClick = vi.fn();
    const confirming = new Set<string>();
    const ask = (requestConfirm: () => Promise<boolean>) =>
      runBulkActionWithConfirm<Row>({
        api,
        runner: createActionRunner<Row>({ api, onPendingChange: () => {} }),
        action: { id: "delete", label: "Delete", scope: "bulk", requiresConfirm: true, onClick },
        requestConfirm,
        confirming,
      }).catch(() => "rejected");
    const first = await ask(() => Promise.reject(new Error("the dialog could not be loaded")));
    expect(onClick).not.toHaveBeenCalled();
    expect(await ask(() => Promise.resolve(true))).toBe(true);
    // The toolbar has no `catch`: this would be an unhandled rejection of the page.
    expect(first).toBe(false);
  });

  it("names every row but those that were unticked, and runs on just those", async () => {
    const { api, onClick, press } = await mount();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r3", "r4"]);
    });
    await press("Delete");
    expect(dialog()?.textContent).toContain("1198 rows selected");
    act(() => void api.deselectRows(["r5"]));
    expect(dialog()?.textContent).toContain("1197 rows selected");
    await press("Confirm");
    expect([...onClick.mock.calls[0]![0].exclude.keys()].sort()).toEqual(["r3", "r4", "r5"]);
  });

  it("never runs with a selection of before a filter that came while it asked", async () => {
    const { api, onClick, press } = await mount();
    act(() => void api.selectAllMatching());
    await press("Delete");
    await act(async () => {
      api.setFilter({ kind: "predicate", predicate: { field: "amount", op: "lt", value: 10 } });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    if (dialog()) {
      expect(dialog()!.textContent).toContain("10 rows selected");
      await press("Confirm");
      expect(onClick.mock.calls[0]![0]).toBe(api.getSnapshot().selection);
    } else {
      expect(onClick).not.toHaveBeenCalled();
    }
  });

  it("runs once for a yes that is pressed twice", async () => {
    const { api, onClick, press } = await mount();
    act(() => void api.setSelection(Sel.fromIds(["r1"])));
    await press("Delete");
    const yes = screen.getByRole("button", { name: "Confirm" });
    await act(async () => {
      yes.click();
      yes.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
