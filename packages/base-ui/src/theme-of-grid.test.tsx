// @vitest-environment happy-dom
/** What opens in a portal takes over the theme of its grid (`themeOfGrid`). */
import { geometryOf, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { useGridApi } from "@bmesh/react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DataGrid } from "./data-grid";
import { BMeshExportMenu } from "./exports/export-menu";
import { BMeshToolbarPopover } from "./toolbar-popover";
import { themeOfGrid } from "./use-header-menu";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

/** An api whose Root is this element. */
const apiAt = (selector: string): GridApi<unknown> => {
  const api = {} as GridApi<unknown>;
  geometryOf<unknown, Element>(api).attach({
    measure: () => {
      throw new Error("not asked");
    },
    rootElement: () => document.querySelector(selector),
    rowElement: () => null,
    cellElement: () => null,
    setScrollLeft: () => {},
    scrollLeft: () => 0,
  });
  return api;
};

describe("themeOfGrid", () => {
  it("reads the nearest theme of each of two nested grids, and the density apart from it", () => {
    document.body.innerHTML = `
      <div data-bmesh-theme="light" data-bmesh-density="compact"><div id="outer">
        <div data-bmesh-theme="dark"><div id="inner"></div></div>
      </div></div>`;
    const density = { "data-bmesh-density": "compact" };
    expect(themeOfGrid(apiAt("#outer"), undefined)).toEqual({
      "data-bmesh-theme": "light",
      ...density,
    });
    expect(themeOfGrid(apiAt("#inner"), undefined)).toEqual({
      "data-bmesh-theme": "dark",
      ...density,
    });
  });

  it("says nothing where the popup stands in the same themed element", () => {
    document.body.innerHTML = `
      <div data-bmesh-theme="dark" class="brand"><div id="grid"></div><div id="popups"></div></div>
      <div data-bmesh-theme="light" id="elsewhere"></div>`;
    const at = (id: string) => document.querySelector<HTMLElement>(id);
    expect(themeOfGrid(apiAt("#grid"), at("#popups"))).toEqual({});
    expect(themeOfGrid(apiAt("#grid"), at("#elsewhere"))).toEqual({ "data-bmesh-theme": "dark" });
  });

  it("says nothing with the theme above the page, or with none", () => {
    document.body.innerHTML = `<div id="grid"></div>`;
    expect(themeOfGrid(apiAt("#grid"), undefined)).toEqual({});
    document.documentElement.setAttribute("data-bmesh-theme", "dark");
    expect(themeOfGrid(apiAt("#grid"), undefined)).toEqual({});
    document.documentElement.removeAttribute("data-bmesh-theme");
  });

  it("asks the button where the grid is not mounted", () => {
    document.body.innerHTML = `<div data-bmesh-theme="dark"><button></button></div>`;
    expect(themeOfGrid(apiAt("#none"), null, document.querySelector("button"))).toEqual({
      "data-bmesh-theme": "dark",
    });
  });
});

interface Row {
  id: string;
}
const adapter = new InMemoryAdapter<Row>({
  rows: [{ id: "a" }],
  columns: [{ id: "id", field: "id", type: "string", header: "Name" }],
  getRowId: (row) => row.id,
});
const App = ({ container }: { container?: HTMLElement }) => {
  const api = useGridApi<Row>({
    adapter,
    getRowId: (row) => row.id,
    ...(container ? { portalContainer: container } : {}),
  });
  return (
    <>
      {/* Outside of the themed element: the theme is that of the grid. */}
      <div dir="rtl" style={{ direction: "rtl" }}>
        <BMeshExportMenu api={api} />
        <BMeshToolbarPopover api={api} label="Mine" title="Mine">
          <p>Content</p>
        </BMeshToolbarPopover>
      </div>
      <div data-bmesh-theme="dark" data-bmesh-density="compact">
        <DataGrid api={api} aria-label="Rows" />
      </div>
    </>
  );
};

describe("the popups of base-ui", () => {
  for (const [name, popup] of [
    ["Export", "[data-bmesh-export-menu]"],
    ["Mine", "[data-bmesh-toolbar-popover]"],
    ["Column menu: Name", "[data-bmesh-column-menu]"],
    ["Filter: Name", "[data-bmesh-column-filter-popover]"],
  ] as const) {
    it(`${name}: has the theme and the density of the grid`, async () => {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name }));
      await expect.poll(() => document.querySelector(popup)).toBeTruthy();
      const themed = document.querySelector(popup)!.closest("[data-bmesh-theme]");
      expect(themed?.getAttribute("data-bmesh-theme")).toBe("dark");
      expect(themed?.getAttribute("data-bmesh-density")).toBe("compact");
      expect(themed?.parentElement).toBe(document.body);
    });
  }

  it("the export menu opens in the `portalContainer`, in the direction of its button", async () => {
    const container = document.body.appendChild(document.createElement("section"));
    render(<App container={container} />);
    fireEvent.click(await screen.findByRole("button", { name: "Export" }));
    await expect.poll(() => container.querySelector("[data-bmesh-export-menu]")).toBeTruthy();
    expect(container.querySelector("[data-bmesh-export-menu]")!.getAttribute("dir")).toBe("rtl");
  });
});
