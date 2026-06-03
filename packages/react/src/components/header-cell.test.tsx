import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NormalizedColumn } from "@hbfs-grid/core";
import { HeaderCell } from "./header-cell";

interface Row {
  id: string;
  amount: number;
}

afterEach(() => cleanup());

const column: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number", header: "Amount" },
};

describe("<HeaderCell>", () => {
  it("renders structural column header attributes", () => {
    render(
      <HeaderCell<Row>
        column={column}
        ariaColIndex={2}
        label="Amount"
        sortDirection="desc"
        sortIndex={1}
        width={160}
        onWidthChange={() => undefined}
      />,
    );

    const header = screen.getByRole("columnheader");
    expect(header.getAttribute("aria-colindex")).toBe("2");
    expect(header.getAttribute("aria-sort")).toBe("descending");
    expect(header.getAttribute("data-hbfs-grid-column-id")).toBe("amount");
    expect(header.getAttribute("data-hbfs-grid-column-type")).toBe("number");
    expect(header.getAttribute("data-hbfs-grid-sort-direction")).toBe("desc");
    expect((header as HTMLElement).style.width).toBe("160px");
    expect(screen.getByLabelText("Sort priority 2").textContent).toBe("2");
    const resize = screen.getByRole("separator", { name: "Resize Amount" });
    expect(resize.getAttribute("aria-valuemin")).toBe("40");
    expect(resize.getAttribute("aria-valuemax")).toBe("1000");
    expect(resize.getAttribute("aria-valuenow")).toBe("160");
  });

  it("marks currency headers with their schema column type", () => {
    const currencyColumn: NormalizedColumn<Row> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "currency", currency: "USD" },
    };

    render(<HeaderCell<Row> column={currencyColumn} ariaColIndex={1} label="Amount" width={120} />);

    expect(screen.getByRole("columnheader").getAttribute("data-hbfs-grid-column-type")).toBe(
      "currency",
    );
  });

  it("cycles sort on header click and uses shift for multi-sort", () => {
    const onSortCycle = vi.fn();
    render(
      <HeaderCell<Row>
        column={column}
        ariaColIndex={1}
        label="Amount"
        width={120}
        onSortCycle={onSortCycle}
      />,
    );

    fireEvent.click(screen.getByRole("columnheader"));
    fireEvent.click(screen.getByRole("columnheader"), { shiftKey: true });

    expect(onSortCycle).toHaveBeenNthCalledWith(1, false);
    expect(onSortCycle).toHaveBeenNthCalledWith(2, true);
  });

  it("does not cycle sort when header controls handle the click", () => {
    const onSortCycle = vi.fn();
    render(
      <HeaderCell<Row>
        column={column}
        ariaColIndex={1}
        label="Amount"
        width={120}
        controls={<button type="button">Menu</button>}
        onSortCycle={onSortCycle}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));

    expect(onSortCycle).not.toHaveBeenCalled();
  });
});
