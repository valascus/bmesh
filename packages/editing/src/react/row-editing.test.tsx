// @vitest-environment happy-dom
/** Row mode on a real `<BMesh>`; what needs a layout is in `bmesh-editing-rows.spec.ts`. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler, StrictMode, useEffect, useState, type ReactElement, type Ref } from "react";
import { BMesh, useGridApi, type EditorRenderContext } from "@bmesh/react";
import type { GridApi } from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createLateForm,
  emptyLine,
  type LateForm,
  type LateFormOptions,
  type Line,
} from "../row/late-form.harness";
import { lineColumns } from "../row/row-grid.harness";
import type { RowSession } from "../row/row-session";
import { connectRows } from "../row/row-source";
import { RowEditing, type RowEditingProps, type RowEditorContext } from "./row-editing";
import { useRowEditing } from "./use-row-editing";

let height = 640;
const sizes = { clientHeight: () => height, clientWidth: () => 1200 };
const before = Object.keys(sizes).map(
  (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  for (const [name, size] of Object.entries(sizes)) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("bmesh-viewport") ? size() : 0;
      },
    });
  }
});
afterAll(() => {
  for (const [name, own] of before) {
    if (own) Object.defineProperty(HTMLElement.prototype, name, own);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
  vi.unstubAllGlobals();
});
afterEach(() => {
  cleanup();
  height = 640;
});

const wait = (): Promise<void> =>
  act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });

interface Mounted {
  readonly api: GridApi<Line>;
  readonly session: RowSession<Line>;
  readonly form: LateForm;
  /** Commits of the whole tree. */
  readonly commits: ReturnType<typeof vi.fn>;
  unmount(): void;
}
const mount = async (
  lines: LateFormOptions["lines"],
  options: Partial<LateFormOptions> & {
    readonly editor?: RowEditingProps<Line>["renderRowEditor"];
    readonly isStrict?: boolean;
    readonly isRowLocked?: (row: Line) => boolean;
  } = {},
): Promise<Mounted> => {
  const { editor, isStrict, isRowLocked, ...more } = options;
  const form = createLateForm({ lines, next: () => "at once", ...more });
  const commits = vi.fn();
  let out!: Pick<Mounted, "api" | "session">;
  const App = (): ReactElement => {
    const [rows] = useState(() => connectRows({ source: form, columns: lineColumns }));
    const api = useGridApi({
      adapter: rows.adapter,
      getRowId: rows.getRowId,
      locale: "en-GB",
      ...(isRowLocked && { interaction: { isRowLocked } }),
    });
    const session = useRowEditing({ api, rows, newRow: () => ({ ...emptyLine }) });
    out = { api, session };
    return (
      <Profiler id="app" onRender={commits}>
        <BMesh
          api={api}
          aria-label="Lines"
          overlay={<RowEditing session={session} {...(editor && { renderRowEditor: editor })} />}
        />
      </Profiler>
    );
  };
  const { unmount } = render(isStrict ? <StrictMode children={<App />} /> : <App />);
  await wait();
  return { ...out, form, commits, unmount };
};
const named = (count: number): Partial<Line>[] =>
  Array.from({ length: count }, (_, at) => ({ name: `Line ${at}`, amount: null }));

const cell = (rowId: string, columnId: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const field = (rowId: string, columnId: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-draft-field="${columnId}"]`,
  )!;
const type = (rowId: string, columnId: string, value: string): boolean =>
  fireEvent.change(field(rowId, columnId), { target: { value } });
const key = async (rowId: string, columnId: string, init: KeyboardEventInit): Promise<boolean> => {
  const isNative = fireEvent.keyDown(field(rowId, columnId), init);
  await wait();
  return isNative;
};
const status = (): string => document.querySelector(".bmesh-edit-status")!.textContent ?? "";
const alertText = (): string => document.querySelector('[role="alert"]')!.textContent ?? "";

describe("T-ED-20 commit and cancel with the keyboard", () => {
  it("F2 opens a row on the cell that was used; Enter commits it and the focus is on the cell", async () => {
    const { session, form } = await mount(named(3));
    act(() => cell("r1", "amount").focus());
    fireEvent.keyDown(cell("r1", "amount"), { key: "F2" });
    await wait();
    expect(session.isOpen("r1")).toBe(true);
    expect(document.activeElement).toBe(field("r1", "amount"));
    type("r1", "amount", "12.5");
    expect(form.getRow("r1").amount).toBe("12.5"); // each key goes to the form
    type("r1", "amount", "12");
    await key("r1", "amount", { key: "Enter" });
    expect(session.isOpen("r1")).toBe(false);
    expect(field("r1", "amount")).toBeNull();
    expect(cell("r1", "amount").textContent).toBe("12");
    expect(document.activeElement).toBe(cell("r1", "amount"));
  });

  it("Enter while composing does nothing; with an error the row stays open and says it", async () => {
    const { session } = await mount(named(2));
    act(() => void session.openRow("r0"));
    await wait();
    expect(document.activeElement).toBe(field("r0", "name"));
    type("r0", "name", "bad");
    await key("r0", "name", { key: "Enter", isComposing: true });
    expect(session.getCell("r0", "name").error).toBeUndefined();
    act(() => field("r0", "amount").focus());
    await key("r0", "amount", { key: "Enter" });
    const input = field("r0", "name");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(error!.textContent).toBe("Not this one");
    expect(input.getAttribute("aria-label")).toBe("Name, row 1");
    expect(status()).toBe("1 row needs fixing");
  });

  it("Escape puts the row back and does not reach a dialog around the grid", async () => {
    const { session, form } = await mount(named(2));
    const onKey = vi.fn();
    act(() => void session.openRow("r0"));
    await wait();
    type("r0", "name", "Else");
    document.body.addEventListener("keydown", onKey);
    // React listens on the container, which is inside of the body.
    await key("r0", "name", { key: "Escape" });
    document.body.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
    expect(form.getRow("r0").name).toBe("Line 0");
    expect(cell("r0", "name").textContent).toBe("Line 0");
    expect(document.activeElement).toBe(cell("r0", "name"));
  });

  it("Tab goes to the next field, then to the next open row, and at the end out of the grid", async () => {
    const { session } = await mount(named(3));
    act(() => {
      session.openRow("r0");
      session.openRow("r2", { focus: false });
    });
    await wait();
    expect(await key("r0", "name", { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(field("r0", "amount"));
    act(() => field("r0", "note").focus());
    await key("r0", "note", { key: "Tab" });
    expect(document.activeElement).toBe(field("r2", "name"));
    await key("r2", "name", { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(field("r0", "note"));
    act(() => field("r2", "note").focus());
    expect(await key("r2", "note", { key: "Tab" })).toBe(true); // the browser moves it
  });
});

describe("T-ED-21, T-ED-24 rows that come and go", () => {
  it("a new row is drawn open with the focus in it, and Escape takes it out", async () => {
    const { session, form } = await mount(named(2));
    act(() => void session.addRow());
    await wait();
    expect(document.activeElement).toBe(field("n1", "name"));
    await key("n1", "name", { key: "Escape" });
    expect(form.getRowIds()).toEqual(["r0", "r1"]);
    expect(document.activeElement).toBe(cell("r1", "name"));
  });

  it("the focus of a row that the form takes away stays in the grid", async () => {
    const { session, form } = await mount(named(3));
    act(() => void session.openRow("r1"));
    await wait();
    act(() => form.remove!("r1"));
    await wait();
    expect(document.activeElement!.closest('[role="grid"]')).not.toBeNull();
  });

  it("the paste of a sheet fills rows and adds some, in one commit of the fields", async () => {
    const { session, form } = await mount(named(2));
    act(() => void session.openRow("r1"));
    await wait();
    const data = { getData: (kind: string) => (kind === "text/plain" ? "a\t1\nb\tzz" : "") };
    fireEvent.paste(field("r1", "name"), { clipboardData: { ...data, types: ["text/plain"] } });
    await wait();
    expect(form.getRowIds()).toEqual(["r0", "r1", "n1"]);
    expect(field("n1", "amount").value).toBe("zz");
    expect(status()).toBe("2 rows pasted. 1 cell needs fixing");
    const notice = (): Element | null => document.querySelector(".bmesh-edit-paste[data-visible]");
    expect(notice()!.textContent).toBe("2 rows pasted. 1 cell needs fixing"); // seen as well
    fireEvent.keyDown(field("r1", "name"), { key: "x" });
    expect(notice()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(notice()).toBeNull();
    // One value goes where the caret is.
    const one = { getData: () => "one", types: ["text/plain"] };
    expect(fireEvent.paste(field("r1", "name"), { clipboardData: one })).toBe(true);
  });
});

describe("T-ED-22 rows that are open from the start", () => {
  it("draws a field for each cell that can be edited, with the focus in the first", async () => {
    const { session, form } = await mount(named(200));
    act(() => {
      for (const [at, id] of form.getRowIds().entries()) session.openRow(id, { focus: at === 0 });
    });
    await wait();
    expect(document.activeElement).toBe(field("r0", "name"));
    const rows = document.querySelectorAll("[data-bmesh-row-id]");
    expect(rows.length).toBeLessThan(60);
    for (const row of rows) expect(row.querySelectorAll("[data-bmesh-draft-field]").length).toBe(3);
  });

  it("INV-9: one key renders one field, and the grid publishes nothing", async () => {
    const { session, form, api, commits } = await mount(named(200));
    const drawn: string[] = [];
    act(() => {
      api.setColumnOverlays(
        lineColumns.slice(0, 3).map(({ id }) => ({
          id,
          renderEditor: ({ rowId, value, ref, fieldProps }: EditorRenderContext<Line>) => {
            drawn.push(`${rowId}.${id}`);
            return (
              <input
                {...fieldProps}
                ref={ref as Ref<HTMLInputElement>}
                value={`${value}`}
                readOnly
              />
            );
          },
        })) as never,
      );
      for (const id of form.getRowIds()) session.openRow(id, { focus: false });
    });
    await wait();
    expect(drawn.length).toBeGreaterThan(30);
    await wait(); // the grid draws the last rows of its window when nothing else happens
    await wait();
    drawn.length = 0;
    commits.mockClear();
    const published = vi.fn();
    const off = api.subscribe(published);
    for (const text of ["7", "78"]) act(() => void session.setText("r5", "note", text));
    await wait();
    expect(drawn).toEqual(["r5.note", "r5.note"]);
    expect(commits).toHaveBeenCalledTimes(2);
    expect(published).not.toHaveBeenCalled();
    // What no field shows is written into the grid: the rest of the rows from this one on.
    act(() => void session.setText("r5", "amount", "78"));
    await wait();
    off();
    expect(drawn.slice(2)).toEqual(["r5.amount"]);
    expect(cell("r5", "rest").textContent).toBe("22");
  });

  it("INV-20: what was typed is there again when the row comes back, and the focused row stays", async () => {
    const { session, api } = await mount(named(200));
    act(() => {
      session.openRow("r3");
      session.openRow("r4", { focus: false });
    });
    await wait();
    const focused = field("r3", "name");
    type("r3", "name", "typed");
    type("r4", "amount", "12x");
    act(() => void api.scrollToRow("r150"));
    await wait();
    expect(field("r4", "name")).toBeNull();
    expect(document.activeElement).toBe(focused);
    act(() => void api.scrollToRow("r0"));
    await wait();
    expect(field("r3", "name")).toBe(focused);
    expect([focused.value, field("r4", "amount").value]).toEqual(["typed", "12x"]);
  });

  it("goes to a field of a row that is not drawn, also one whose block is not read", async () => {
    const { session } = await mount(named(400));
    act(() => void session.openRow("r350", { columnId: "amount" }));
    await wait();
    const viewport = document.querySelector(".bmesh-viewport")!;
    expect(viewport.scrollTop).toBeGreaterThan(5_000);
    fireEvent.scroll(viewport);
    await wait();
    await wait();
    expect(document.activeElement).toBe(field("r350", "amount"));
  });
});

describe("copy with open rows", () => {
  it("gives what is on screen, also of a row that is open", async () => {
    const written: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (text: string) => void written.push(text) },
    });
    const { session, form } = await mount(named(3));
    act(() => void session.openRow("r1", { focus: false }));
    await wait();
    type("r1", "name", "typed");
    act(() => cell("r0", "name").focus());
    fireEvent.pointerDown(cell("r2", "name"), { button: 0, shiftKey: true });
    fireEvent.pointerUp(cell("r2", "name"), { button: 0, shiftKey: true });
    fireEvent.click(cell("r2", "name"), { shiftKey: true });
    await wait();
    fireEvent.keyDown(document.activeElement!, { key: "c", ctrlKey: true });
    await wait();
    expect(form.getRow("r1").name).toBe("typed");
    expect(written.map((text) => text.split("\r\n"))).toEqual([["Line 0", "typed", "Line 2"]]);
  });
});

describe("T-ED-23, T-ED-25 the errors of the whole form", () => {
  it("validateAll opens the rows with errors, focuses the first and says the error of the form", async () => {
    const { session, form } = await mount([{ name: "a" }, { name: "a" }, { name: null }]);
    let isValid = true;
    await act(async () => void (isValid = await session.validateAll()));
    await wait();
    expect(isValid).toBe(false);
    expect(alertText()).toBe("Names must differ");
    expect(document.activeElement).toBe(field("r2", "name"));
    act(() => {
      form.write("r2", { name: "c" });
      form.write("r1", { name: "b" });
    });
    expect(alertText()).toBe("");
    await act(async () => void (isValid = await session.validateAll()));
    expect([isValid, document.querySelector("[data-bmesh-draft-field]")]).toEqual([true, null]);
  });

  it("an error that no field shows is on the row; a check that takes long says so", async () => {
    const { session, form } = await mount([{ name: "a", amount: "101" }], { next: () => "late" });
    act(() => void session.openRow("r0"));
    await wait();
    fireEvent.keyDown(field("r0", "name"), { key: "Enter" });
    await wait();
    const note = (): string | undefined =>
      document.querySelector('[data-bmesh-row-id="r0"] .bmesh-row-note')?.textContent ?? undefined;
    expect(note()).toBe("Checking the row");
    await act(async () => form.checks[0]!.answer());
    expect(note()).toBe("Rest: Too much");
    expect(document.querySelector(".bmesh-edit-message")!.textContent).toBe("Rest: Too much");
    act(() => form.write("r0", { amount: "5" }));
    expect(note()).toBeUndefined();
  });
});

describe("T-ED-26 fields that depend on others", () => {
  it("the grid shows what the form calculates in open and closed rows, and the fields what it fills in", async () => {
    const { session } = await mount([{ name: "a", amount: "10" }, { name: "b" }]);
    act(() => void session.openRow("r0"));
    await wait();
    type("r0", "amount", "40");
    type("r0", "name", "Rent");
    await wait();
    expect([cell("r0", "rest").textContent, cell("r1", "rest").textContent]).toEqual(["60", "60"]);
    expect(field("r0", "note").value).toBe("re Rent");
    act(() => session.cancelRow("r0"));
    await wait();
    expect([cell("r0", "rest").textContent, cell("r1", "rest").textContent]).toEqual(["90", "90"]);
  });
});

describe("T-ED-27 an editor of the whole row", () => {
  it("loads its data once, gets the focus when its field comes, and has ids and aria attributes", async () => {
    let arrive!: (names: string[]) => void;
    const loads = vi.fn(() => new Promise<string[]>((resolve) => (arrive = resolve)));
    const Editor = ({ context }: { context: RowEditorContext<Line> }): ReactElement => {
      const [names, setNames] = useState<string[]>();
      useEffect(() => void loads().then(setNames), []);
      const error = context.error("name");
      return (
        <div {...context.groupProps}>
          {names === undefined ? (
            "Loading"
          ) : (
            <select
              {...context.fieldProps("name")}
              ref={context.ref as Ref<HTMLSelectElement>}
              value={context.row.name ?? ""}
              onChange={(event) => context.setValue("name", event.target.value)}
            >
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
          <button type="button">Check</button>
          {error && <span id={context.errorId("name")}>{error}</span>}
        </div>
      );
    };
    const { session, form, api } = await mount(named(200), {
      editor: (context) => <Editor context={context} />,
    });
    act(() => void session.openRow("r0"));
    await wait();
    const group = document.querySelector('[data-bmesh-row-id="r0"] [role="group"]')!;
    expect(group.getAttribute("aria-label")).toBe("Row 1");
    await act(async () => arrive(["Line 0", "bad", "Rent"]));
    const select = group.querySelector("select")!;
    expect(document.activeElement).toBe(select);
    fireEvent.change(select, { target: { value: "bad" } });
    fireEvent.keyDown(select, { key: "Enter" });
    await wait();
    expect(select.getAttribute("aria-label")).toBe("Name, row 1");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(select.getAttribute("aria-describedby")!);
    expect(error!.textContent).toBe("Not this one");
    expect(fireEvent.keyDown(select, { key: "Tab" })).toBe(false);
    expect(document.activeElement!.textContent).toBe("Check"); // the grid took it out of the tab order
    act(() => select.blur());
    act(() => cell("r1", "name").focus());
    act(() => void api.scrollToRow("r150"));
    await wait();
    act(() => void api.scrollToRow("r0"));
    await wait();
    expect(document.querySelector('[data-bmesh-row-id="r0"] select')).toBe(select);
    expect(loads).toHaveBeenCalledTimes(1);
    fireEvent.change(select, { target: { value: "Rent" } });
    fireEvent.keyDown(select, { key: "Enter" });
    await wait();
    expect([session.isOpen("r0"), form.getRow("r0").name]).toEqual([false, "Rent"]);
  });
});

describe("locked rows, and the end", () => {
  it("a locked row does not open by hand; one that is locked while it is open is read-only", async () => {
    const { session, form } = await mount([{ name: "a", locked: true }, { name: "b" }], {
      isRowLocked: ({ name }) => name === "closed",
    });
    act(() => cell("r0", "name").focus());
    fireEvent.keyDown(cell("r0", "name"), { key: "F2" });
    expect(session.isOpen("r0")).toBe(false);
    act(() => void session.openRow("r1"));
    await wait();
    expect(field("r1", "name").readOnly).toBe(false);
    act(() => form.write("r1", { name: "closed" })); // `interaction.isRowLocked` of the grid
    expect(field("r1", "name").readOnly).toBe(true);
    expect(session.setText("r1", "name", "x")).toBe(false);
  });

  it("works in StrictMode, and leaves no listener, no field and no state behind", async () => {
    const { session, form, unmount } = await mount(named(3), { isStrict: true });
    act(() => void session.openRow("r0"));
    await wait();
    type("r0", "name", "typed");
    expect(document.activeElement).toBe(field("r0", "name"));
    unmount();
    expect(form.listenerCount()).toBe(0);
    expect(document.querySelector("[data-bmesh-editor]")).toBeNull();
    expect(session.getCell("r0", "name").text).toBe("typed"); // a grid that comes back shows it
  });
});
