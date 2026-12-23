// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGrid, type GridApi, type RowAction } from "@bmesh/core";
import { ActionsCell } from "../components/actions-cell";
import { makeCountingAdapter, testGetRowId, type TestRow } from "../hooks/test-adapters";
import { attachLongPress } from "./long-press";
import stylesCss from "../styles.css?raw";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// happy-dom resolves CSS `?raw` imports to an empty string; read the file off disk.
const css =
  stylesCss || readFileSync(resolve(process.cwd(), "packages/react/src/styles.css"), "utf8");
const themeCss = readFileSync(resolve(process.cwd(), "packages/themes/src/tokens.css"), "utf8");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  document.body.innerHTML = "";
});

const press = (target: Element, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", ...init }),
  );

describe("coarse pointer long-press (R-NFR-09, T-CP-10)", () => {
  const setup = () => {
    document.body.innerHTML = `<div id="grid"><div id="cell" data-bmesh-column-id="a">x</div></div>`;
    const grid = document.getElementById("grid")!;
    const cell = document.getElementById("cell")!;
    const menus: MouseEvent[] = [];
    grid.addEventListener("contextmenu", (e) => menus.push(e as MouseEvent));
    const detach = attachLongPress(grid);
    return { grid, cell, menus, detach };
  };

  it("T-CP-10 a touch held for 500 ms dispatches a synthetic contextmenu on the target", () => {
    const { cell, menus, detach } = setup();
    press(cell, "pointerdown", { clientX: 10, clientY: 20 });
    vi.advanceTimersByTime(499);
    expect(menus).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(menus).toHaveLength(1);
    expect(menus[0]?.target).toBe(cell);
    expect(menus[0]?.clientX).toBe(10);
    // The click that ends the press is swallowed (it would otherwise select / open the row).
    const clicks: Event[] = [];
    cell.parentElement!.addEventListener("click", (e) => clicks.push(e));
    cell.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clicks).toHaveLength(0);
    detach();
  });

  it("an early lift, a move or a mouse press does nothing", () => {
    const { cell, menus, detach } = setup();
    press(cell, "pointerdown");
    vi.advanceTimersByTime(300);
    press(cell, "pointerup");
    vi.advanceTimersByTime(1_000);

    press(cell, "pointerdown", { clientX: 0, clientY: 0 });
    vi.advanceTimersByTime(200);
    press(cell, "pointermove", { clientX: 40, clientY: 0 });
    vi.advanceTimersByTime(1_000);

    press(cell, "pointerdown", { pointerType: "mouse" });
    vi.advanceTimersByTime(1_000);
    expect(menus).toHaveLength(0);
    detach();
  });

  it("dispose clears the timer (INV-13)", () => {
    const { cell, menus, detach } = setup();
    press(cell, "pointerdown");
    detach();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1_000);
    expect(menus).toHaveLength(0);
  });
});

describe("row actions reveal (R-PRO-14, T-CP-10)", () => {
  it("T-CP-10 actions are always in the DOM, never display:none or visibility:hidden", () => {
    const api = createGrid<TestRow>({
      adapter: makeCountingAdapter().adapter,
      getRowId: testGetRowId,
      enabled: false,
    }) as GridApi<TestRow>;
    const actions: RowAction<TestRow>[] = [
      { id: "approve", label: "Approve", scope: "row", onClick: () => undefined },
      { id: "reject", label: "Reject", scope: "row", onClick: () => undefined },
    ];
    const { container } = render(
      <div className="bmesh-row">
        <ActionsCell
          api={api}
          row={{ id: "1", amount: 1 }}
          rowId="1"
          actions={actions}
          displayMax={2}
        />
      </div>,
    );
    expect(container.querySelectorAll(".bmesh-action-button")).toHaveLength(2);
    api.destroy();
  });

  it("T-CP-10 the theme hides actions unless the row is hovered, focus-within or has an open menu", () => {
    const rule =
      /:where\(\s*\.bmesh-row:not\(:hover\):not\(:focus-within\)\s*\.bmesh-actions-cell:not\([^{]*\)\s*\{([^}]*)\}/.exec(
        themeCss,
      );
    expect(rule).not.toBeNull();
    expect(rule?.[0]).toContain('[aria-expanded="true"]');
    expect(rule?.[0]).toContain("[data-popup-open]");
    // Hidden by opacity only: never display:none / visibility:hidden (focusable, in the a11y tree).
    expect(rule?.[1]).toContain("opacity: 0");
    expect(rule?.[1]).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/);
  });

  it("T-CP-10 coarse pointers always reveal the actions", () => {
    const media =
      /@media \(pointer: coarse\)\s*\{\s*:where\(\.bmesh-row \.bmesh-actions-cell\)\s*\{([^}]*)\}/.exec(
        themeCss,
      );
    expect(media?.[1]).toContain("opacity: 1");
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{[^]*?min-block-size: 24px/);
  });
});
