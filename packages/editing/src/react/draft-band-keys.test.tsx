// @vitest-environment happy-dom
/** The draft rows on screen: Escape, where the focus goes, and what is pasted into a longer text. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode, type ReactElement, type Ref } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { BMesh } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mountDrafts, type ThingHarness, type ThingOptions } from "../draft/draft.harness";
import { DraftBand } from "./draft-band";

afterEach(cleanup);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterAll(() => vi.unstubAllGlobals());

const frame = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[data-bmesh-draft-id]"),
];
const field = (row: number, column: string): HTMLInputElement =>
  rows()[row]!.querySelector<HTMLInputElement>(`[data-bmesh-draft-field="${column}"]`)!;
const type = (row: number, column: string, value: string): void => {
  fireEvent.change(field(row, column), { target: { value } });
};
const said = (): string => document.querySelector(".bmesh-edit-status")!.textContent ?? "";
const focusedAt = (): string => {
  const { activeElement } = document;
  const row = activeElement?.closest<HTMLElement>("[data-bmesh-draft-id]");
  if (row) return `${rows().indexOf(row)}.${activeElement!.getAttribute("data-bmesh-draft-field")}`;
  const cell = activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
  return cell ? `grid ${cell}` : (activeElement?.tagName ?? "none");
};

const mount = async (
  options: ThingOptions = {},
  wrap: (grid: ReactElement) => ReactElement = (grid) => grid,
): Promise<ThingHarness & { settled(): Promise<void>; unmount(): void; again(): void }> => {
  const t = await mountDrafts({ ...options, attach: false });
  const ui = (): ReactElement =>
    wrap(<BMesh api={t.api} aria-label="Things" overlay={<DraftBand session={t.session} />} />);
  const { unmount, rerender } = render(ui());
  const settled = async (): Promise<void> => {
    await act(() => t.settle());
    await frame();
  };
  await settled();
  return { ...t, settled, unmount, again: () => rerender(ui()) };
};
const add = (t: ThingHarness, count = 1): void => {
  for (let i = 0; i < count; i += 1) act(() => void t.session.addDraft());
};
const paste = (row: number, column: string, text: string, type = ""): boolean =>
  fireEvent.paste(field(row, column), {
    clipboardData: { getData: (kind: string) => (kind === "text/plain" ? text : type && "1") },
  });

describe("the keyboard in the draft rows", () => {
  it("T-CR-24 Escape goes back to what the field had when it got the focus, also after a click on nothing", async () => {
    const t = await mount();
    add(t);
    await t.settled();
    act(() => field(0, "note").focus());
    type(0, "note", "first");
    act(() => field(0, "note").blur()); // a click beside the fields: nothing gets the focus
    act(() => field(0, "note").focus());
    type(0, "note", "first and second");
    fireEvent.keyDown(field(0, "note"), { key: "Escape" });
    expect(field(0, "note").value).toBe("first");
  });

  it("T-CR-24 a removed item gives the focus back to the active cell, not to an item of an earlier create", async () => {
    const t = await mount();
    add(t);
    type(0, "name", "One");
    act(() => void t.session.create());
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    act(() => void t.api.focusCell("t4", "name"));
    await t.settled();
    expect(focusedAt()).toBe("grid t4");
    add(t);
    await t.settled();
    expect(focusedAt()).toBe("0.name");
    act(() => void t.session.removeDraft(t.source.getRowIds()[0]!));
    await t.settled();
    expect(focusedAt()).toBe("grid t4");
  });

  it("T-CR-24 Enter and Escape of an input method do nothing", async () => {
    const t = await mount();
    add(t, 2);
    await t.settled();
    act(() => field(0, "note").focus());
    type(0, "note", "\u306b");
    for (const key of ["Enter", "Escape"]) {
      fireEvent.keyDown(field(0, "note"), { key, isComposing: true });
    }
    expect([focusedAt(), field(0, "note").value]).toEqual(["0.note", "\u306b"]);
  });

  it("T-CR-24 StrictMode and a remount in the middle of a create: sent once, shown once", async () => {
    const t = await mount({}, (grid) => <StrictMode>{grid}</StrictMode>);
    add(t);
    type(0, "name", "One");
    act(() => void t.session.create());
    t.unmount();
    render(<BMesh api={t.api} aria-label="Things" overlay={<DraftBand session={t.session} />} />);
    await t.settled();
    expect(field(0, "name").readOnly).toBe(true);
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    expect([t.creates.length, rows().length]).toEqual([1, 0]);
    expect(t.shown().filter((id) => id === "new1")).toEqual(["new1"]);
    expect(said()).toBe("1 item created");
  });
});

describe("a custom editor that is a plain element", () => {
  const KEYS = [
    "Enter",
    " ",
    "Home",
    "End",
    "PageDown",
    "ArrowDown",
    "ArrowUp",
    "ArrowLeft",
    "ArrowRight",
    "F2",
    "ContextMenu",
  ].map((key) => ({ key }));
  const CHORDS = [
    ...["a", "c", "Home"].map((key) => ({ key, ctrlKey: true })),
    ...["ArrowDown", "Enter", " ", "F10"].map((key) => ({ key, shiftKey: true })),
  ];

  it.each([
    ["that takes `ref`", true],
    ["that does not take `ref`", false],
  ])("T-CR-24 has its keys for itself: one %s", async (_, hasRef) => {
    const t = await mount();
    const heard: string[] = [];
    act(() => {
      t.api.setColumnOverlays([
        {
          id: "name",
          renderEditor: ({ ref, fieldProps }: { ref: Ref<HTMLDivElement>; fieldProps: object }) => (
            <div
              {...fieldProps}
              {...(hasRef ? { ref } : {})}
              tabIndex={0}
              className="own"
              onKeyDown={({ key }) => void heard.push(key)}
            />
          ),
        },
      ] as never);
    });
    act(() => void t.api.focusCell("t4", "name"));
    await t.settled();
    add(t);
    await t.settled();
    const own = document.querySelector<HTMLElement>(".own")!;
    act(() => own.focus());
    const before = t.api.getSnapshot();
    for (const chord of [...KEYS, ...CHORDS]) {
      // True: nobody has prevented what the browser does.
      expect(fireEvent.keyDown(own, chord), JSON.stringify(chord)).toBe(true);
      expect(document.activeElement, JSON.stringify(chord)).toBe(own);
    }
    await t.settled();
    const after = t.api.getSnapshot();
    expect(heard).toEqual([...KEYS, ...CHORDS].map(({ key }) => key));
    expect([after.focusedCell, after.cellRanges]).toEqual([before.focusedCell, before.cellRanges]);
    expect(t.api.isRowSelected("t4")).toBe(false);
    // Escape stays the way out.
    expect(fireEvent.keyDown(own, { key: "Escape" })).toBe(false);
    expect(focusedAt()).toBe("grid t4");
  });
});

describe("a field that waits for the focus", () => {
  /** Rows come near when the test says so. */
  const watched = new Set<() => void>();
  const near = async (): Promise<void> => {
    act(() => {
      for (const come of Array.from(watched)) come();
    });
    await frame();
  };
  beforeEach(() => {
    watched.clear();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          readonly callback: (entries: { target: Element; isIntersecting: boolean }[]) => void,
        ) {}
        readonly rows = new Map<Element, () => void>();
        observe(target: Element): void {
          const come = (): void => this.callback([{ target, isIntersecting: true }]);
          this.rows.set(target, come);
          watched.add(come);
        }
        unobserve(target: Element): void {
          watched.delete(this.rows.get(target)!);
        }
        disconnect(): void {}
      },
    );
  });
  afterEach(() => vi.stubGlobal("IntersectionObserver", undefined));

  const far = async () => {
    const t = await mount();
    const lines = Array.from({ length: 40 }, (_, i) => `Item ${i}\t${i}`);
    add(t);
    paste(0, "name", lines.join("\n"));
    await t.settled();
    expect(field(35, "amount")).toBeNull();
    t.session.setText(t.source.getRowIds()[35]!, "amount", "many");
    act(() => field(0, "name").focus());
    act(() => void t.session.create()); // the first error is in a row that is not drawn
    expect(focusedAt()).toBe("0.name");
    return t;
  };

  it("T-CR-24 gets it once its row is drawn", async () => {
    await far();
    await near();
    expect(focusedAt()).toBe("35.amount");
  });

  it("T-CR-24 not after the user has clicked elsewhere, or has gone on", async () => {
    const t = await far();
    act(() => {
      fireEvent.pointerDown(field(2, "note"));
      field(2, "note").focus();
    });
    await near();
    expect(focusedAt()).toBe("2.note");
    act(() => void t.session.create()); // drawn now, so at once
    expect(focusedAt()).toBe("35.amount");
  });

  it("T-CR-24 not after a click on nothing", async () => {
    await far();
    act(() => {
      fireEvent.pointerDown(document.body);
      (document.activeElement as HTMLElement).blur();
    });
    await frame();
    await near();
    expect(document.activeElement).toBe(document.body);
  });

  it("T-CR-24 nor after the focus went to another field by itself", async () => {
    await far();
    act(() => field(3, "note").focus());
    await near();
    expect(focusedAt()).toBe("3.note");
  });
});

describe("paste into a field of several lines", () => {
  const editors = { note: { multiline: true } };

  it("T-CR-25 text with tabs, and the copy of a grid, still go over fields and items", async () => {
    const t = await mount({ editors });
    add(t);
    expect(paste(0, "note", "a letter\nof two lines\n")).toBe(true); // the browser puts it in
    expect(rows()).toHaveLength(1);
    expect(paste(0, "note", "one\ntwo", "application/x-bmesh-cells")).toBe(false);
    expect([field(0, "note").value, field(1, "note").value]).toEqual(["one", "two"]);
    t.api.setColumnOrder(["note", "name", "id", "side", "amount", "due", "status", "urgent"]);
    await t.settled();
    expect(paste(0, "note", "a\tRent\nb\tGas")).toBe(false);
    expect([field(0, "name").value, field(1, "name").value]).toEqual(["Rent", "Gas"]);
  });

  it("T-CR-24 Escape after a paste takes back what was typed after it, not the paste", async () => {
    const t = await mount();
    add(t);
    act(() => field(0, "name").focus());
    paste(0, "name", "Rent\t5");
    type(0, "name", "Rent, May");
    fireEvent.keyDown(field(0, "name"), { key: "Escape" });
    expect([field(0, "name").value, focusedAt()]).toEqual(["Rent", "0.name"]);
  });

  it("T-CR-25 does not write over the items below", async () => {
    const t = await mount({ editors: { note: { multiline: true } } });
    add(t, 2);
    type(1, "note", "typed by hand");
    paste(0, "note", "a letter\nof two lines");
    await t.settled();
    expect(field(1, "note").value).toBe("typed by hand");
  });
});

describe("Enter in each kind of field", () => {
  it("T-PX-15 goes to the next item from a text; a list and a custom editor keep it", async () => {
    const t = await mount({ editors: { note: { multiline: true } } });
    act(() => {
      t.api.setColumnOverlays([
        {
          id: "due",
          renderEditor: ({
            ref,
            fieldProps,
          }: {
            ref: Ref<HTMLButtonElement>;
            fieldProps: object;
          }) => <button ref={ref} type="button" {...fieldProps} />,
        },
      ] as never);
    });
    add(t, 2);
    await t.settled();
    const keys = { Enter: {}, Shift: { shiftKey: true }, Alt: { altKey: true } };
    const moved = ["name", "amount", "note", "status", "due"].map((column) => {
      const by = Object.entries(keys).filter(([, held]) => {
        act(() => field(0, column).focus());
        const isLeft = fireEvent.keyDown(field(0, column), { key: "Enter", ...held });
        expect(focusedAt()).toBe(`${isLeft ? 0 : 1}.${column}`);
        return !isLeft;
      });
      return [column, by.map(([key]) => key).join(" ")];
    });
    expect(moved).toEqual([
      ["name", "Enter Shift"],
      ["amount", "Enter Shift"],
      ["note", "Enter"], // Shift+Enter is a new line there
      ["status", ""],
      ["due", ""],
    ]);
  });
});

describe("the life of the band", () => {
  it("T-CR-14 a page from a server: nothing is drawn there, and the items come after it has mounted", async () => {
    const t = await mountDrafts({ attach: false });
    t.add({ name: "Rent" });
    const ui = (
      <BMesh api={t.api} aria-label="Things" overlay={<DraftBand session={t.session} />} />
    );
    const page = document.createElement("div");
    page.innerHTML = renderToString(ui);
    document.body.append(page);
    expect(page.querySelector(".bmesh-edit-anchor")).not.toBeNull();
    expect(rows()).toHaveLength(0);
    const problems: unknown[] = [];
    const root = await act(() =>
      hydrateRoot(page, ui, { onRecoverableError: (error) => problems.push(error) }),
    );
    expect(field(0, "name").value).toBe("Rent");
    expect(problems.map(String).filter((each) => /snapshot/i.test(each))).toEqual([]);
    act(() => root.unmount());
    page.remove();
  });

  it("INV-13 no listener is left on the page after the band has gone", async () => {
    const live = new Set<string>();
    const names = new Map<unknown, number>();
    const spies = [document, window].map((target) => {
      const nameOf = (type: string, listener: unknown): string => {
        if (!names.has(listener)) names.set(listener, names.size);
        return `${type} ${names.get(listener)}`;
      };
      const [add, remove] = [target.addEventListener, target.removeEventListener];
      return [
        vi.spyOn(target, "addEventListener").mockImplementation((...args: unknown[]) => {
          const [type, listener, options] = args as [string, never, AddEventListenerOptions];
          live.add(nameOf(type, listener));
          options?.signal?.addEventListener("abort", () => live.delete(nameOf(type, listener)));
          add.call(target, type, listener, options);
        }),
        vi.spyOn(target, "removeEventListener").mockImplementation((...args: unknown[]) => {
          const [type, listener, options] = args as [string, never, boolean];
          live.delete(nameOf(type, listener));
          remove.call(target, type, listener, options);
        }),
      ];
    });
    const t = await mountDrafts({ attach: false });
    const grid = (band: ReactElement | null): ReactElement => (
      <BMesh api={t.api} aria-label="Things" overlay={band} />
    );
    const { rerender, unmount } = render(grid(null));
    const before = [...live].sort();
    rerender(grid(<DraftBand session={t.session} />));
    act(() => void t.session.addDraft());
    expect(live.size).toBeGreaterThan(before.length + 2);
    rerender(grid(null));
    expect([...live].sort()).toEqual(before);
    unmount();
    for (const spy of spies.flat()) spy.mockRestore();
  });
});
