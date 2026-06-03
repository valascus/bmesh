// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@hbfs-grid/core";
import { DetailRow } from "./detail-row";

interface Row {
  id: string;
}

afterEach(() => cleanup());

const makeApi = () =>
  ({
    setRenderRowHeight: vi.fn(() => ({ ok: true, value: undefined })),
  }) as unknown as GridApi<Row>;

describe("<DetailRow>", () => {
  it("renders detail content in a full-width grid row", () => {
    render(
      <DetailRow
        api={makeApi()}
        row={{ id: "a" }}
        rowId="detail:a"
        parentRowId="a"
        ariaRowIndex={3}
        offset={32}
        height={96}
        minHeight={48}
        maxHeight={240}
        renderDetail={() => <div>Audit trail</div>}
      />,
    );

    const row = screen.getByRole("row");
    expect(row.getAttribute("data-hbfs-grid-row-id")).toBe("detail:a");
    expect(row.getAttribute("aria-rowindex")).toBe("3");
    // Geometry now lives on the positioner host (ADR-0014), not the public detail box.
    const host = document.querySelector(".hbfs-grid-row-positioner") as HTMLElement;
    expect(host.style.transform).toBe("translateY(32px)");
    expect(row.style.transform).toBe("");
    expect(screen.getByRole("gridcell").textContent).toBe("Audit trail");
  });

  it("stops detail pointer and click events from reaching row handlers", () => {
    const onOuterClick = vi.fn();
    const onOuterPointerDown = vi.fn();

    render(
      <div onClick={onOuterClick} onPointerDown={onOuterPointerDown}>
        <DetailRow
          api={makeApi()}
          row={{ id: "a" }}
          rowId="detail:a"
          parentRowId="a"
          ariaRowIndex={3}
          offset={0}
          height={96}
          minHeight={48}
          maxHeight={240}
          renderDetail={() => <button type="button">Open audit</button>}
        />
      </div>,
    );

    const button = screen.getByRole("button", { name: "Open audit" });
    fireEvent.pointerDown(button);
    fireEvent.click(button);

    expect(onOuterPointerDown).not.toHaveBeenCalled();
    expect(onOuterClick).not.toHaveBeenCalled();
  });

  it("stops detail keyboard events from reaching viewport navigation", () => {
    const onOuterKeyDown = vi.fn();

    render(
      <div onKeyDown={onOuterKeyDown}>
        <DetailRow
          api={makeApi()}
          row={{ id: "a" }}
          rowId="detail:a"
          parentRowId="a"
          ariaRowIndex={3}
          offset={0}
          height={96}
          minHeight={48}
          maxHeight={240}
          renderDetail={() => <div tabIndex={0}>Audit notes</div>}
        />
      </div>,
    );

    fireEvent.keyDown(screen.getByText("Audit notes"), { key: "ArrowDown" });

    expect(onOuterKeyDown).not.toHaveBeenCalled();
  });
});
