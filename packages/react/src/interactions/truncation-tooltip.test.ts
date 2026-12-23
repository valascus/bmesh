// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@bmesh/core";
import { attachTruncationTooltip } from "./truncation-tooltip";

const api = {
  getFormattedCellValue: (rowId: string, columnId: string) => `${rowId}/${columnId}: full value`,
} as unknown as GridApi<unknown>;

const build = () => {
  document.body.innerHTML = `
    <div class="bmesh-root">
      <div class="bmesh" data-bmesh-part="grid" tabindex="-1">
        <div data-bmesh-row-id="r1">
          <div id="cut" class="bmesh-cell" data-bmesh-column-id="name" tabindex="-1">Short…</div>
          <div id="fits" class="bmesh-cell" data-bmesh-column-id="code" tabindex="-1">ok</div>
        </div>
      </div>
    </div>`;
  const grid = document.querySelector<HTMLElement>(".bmesh")!;
  const cut = document.getElementById("cut")!;
  const fits = document.getElementById("fits")!;
  Object.defineProperty(cut, "scrollWidth", { configurable: true, value: 200 });
  Object.defineProperty(cut, "clientWidth", { configurable: true, value: 80 });
  Object.defineProperty(fits, "scrollWidth", { configurable: true, value: 40 });
  Object.defineProperty(fits, "clientWidth", { configurable: true, value: 80 });
  return { grid, cut, fits };
};

const tooltip = () => document.querySelector<HTMLElement>(".bmesh-truncation-tooltip");
const over = (el: Element, init: PointerEventInit = {}) =>
  el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, ...init }));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("truncation tooltip (R-PRO-02)", () => {
  it("T-CP-09 opens 500 ms after rest, only when the cell is truncated, with the formatted value", () => {
    const { grid, cut, fits } = build();
    const detach = attachTruncationTooltip(api, grid);

    over(fits);
    vi.advanceTimersByTime(1_000);
    expect(tooltip()).toBeNull(); // scrollWidth <= clientWidth: never

    over(cut);
    vi.advanceTimersByTime(499);
    expect(tooltip()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(tooltip()?.textContent).toBe("r1/name: full value");
    // One element for the whole grid, inside Root so it inherits the theme.
    expect(document.querySelectorAll(".bmesh-truncation-tooltip")).toHaveLength(1);
    expect(tooltip()?.closest(".bmesh-root")).not.toBeNull();
    detach();
  });

  it("opens on focus rest as well, and focus leaving closes it", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    cut.focus();
    vi.advanceTimersByTime(500);
    expect(tooltip()).not.toBeNull();
    cut.blur();
    expect(tooltip()).toBeNull();
    detach();
  });

  it("a pointer that leaves before the rest time never opens it", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    over(cut);
    vi.advanceTimersByTime(300);
    cut.dispatchEvent(
      new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(1_000);
    expect(tooltip()).toBeNull();
    detach();
  });

  it("T-A11Y-05 is aria-hidden, stays open while hovered, and Escape closes it without reaching the grid", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    const escapes: string[] = [];
    // Stands in for the range-clearing Escape handler (stream c) on the same Grid element.
    grid.addEventListener("keydown", (e) => escapes.push((e as KeyboardEvent).key));

    over(cut);
    vi.advanceTimersByTime(500);
    const el = tooltip()!;
    expect(el.getAttribute("aria-hidden")).toBe("true");

    // Hoverable: moving onto the tooltip keeps it open.
    cut.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: el }));
    el.dispatchEvent(new PointerEvent("pointerenter"));
    vi.advanceTimersByTime(5_000);
    expect(tooltip()).toBe(el);

    // Escape: closes, is consumed (range untouched), focus stays where it was.
    cut.focus();
    const before = document.activeElement;
    cut.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(tooltip()).toBeNull();
    expect(escapes).toEqual([]);
    expect(document.activeElement).toBe(before);

    // With no tooltip open, Escape is NOT consumed (the range-clearing handler still runs).
    cut.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(escapes).toEqual(["Escape"]);
    detach();
  });

  it("Escape closes it when the focus is not in the grid (WCAG 1.4.13)", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    const escape = (): boolean =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    over(cut);
    vi.advanceTimersByTime(500);
    expect(tooltip()).not.toBeNull();
    expect(escape(), "taken").toBe(false);
    expect(tooltip()).toBeNull();
    expect(escape(), "left to the page").toBe(true);
    detach();
  });

  it("leaving the tooltip closes it after the grace period, not before", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    over(cut);
    vi.advanceTimersByTime(500);
    cut.dispatchEvent(
      new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
    );
    vi.advanceTimersByTime(100);
    expect(tooltip()).not.toBeNull();
    vi.advanceTimersByTime(60);
    expect(tooltip()).toBeNull();
    detach();
  });

  it("INV-13: dispose clears the pending timer and removes the tooltip", () => {
    const { grid, cut } = build();
    const detach = attachTruncationTooltip(api, grid);
    over(cut);
    detach();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(tooltip()).toBeNull();

    const again = attachTruncationTooltip(api, grid);
    over(cut);
    vi.advanceTimersByTime(500);
    expect(tooltip()).not.toBeNull();
    again();
    expect(tooltip()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
