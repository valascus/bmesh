// @vitest-environment happy-dom
/** Review of P12 (b): the draft rows on screen. A test that fails is a finding of the review. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { BMesh } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
  it("Escape goes back to what the field had when it got the focus, also after a click on nothing", async () => {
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

  it("a removed item gives the focus back to the active cell, not to an item of an earlier create", async () => {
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

  it("holds: Enter and Escape of an input method do nothing", async () => {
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

  it("holds: StrictMode and a remount in the middle of a create: sent once, shown once", async () => {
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

describe("paste into a field of several lines", () => {
  it("does not write over the items below", async () => {
    const t = await mount({ editors: { note: { multiline: true } } });
    add(t, 2);
    type(1, "note", "typed by hand");
    paste(0, "note", "a letter\nof two lines");
    await t.settled();
    expect(field(1, "note").value).toBe("typed by hand");
  });
});
