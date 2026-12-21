// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { createScrollXController, ScrollXProvider } from "./horizontal-window";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NormalizedColumn } from "@bmesh/core";
import { GroupRow } from "./group-row";

afterEach(() => cleanup());

interface Row {
  status: string;
  amount: number;
  actions: string;
}

const statusColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "status",
  copyable: true,
  column: { id: "status", field: "status", type: "string" },
};

const amountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number" },
};

const actionsColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "actions",
  copyable: true,
  column: { id: "actions", field: "actions", type: "string" },
};

describe("<GroupRow>", () => {
  it("renders a group row with treegrid expansion attributes", () => {
    render(
      <GroupRow
        rowId='group:status:string:"break"'
        level={0}
        expanded={false}
        label="break"
        rowCount={2}
        aggregations={{ amount: 30 }}
        ariaRowIndex={2}
        offset={0}
        height={32}
        columns={{
          start: [],
          main: [statusColumn, amountColumn],
          end: [],
          totalMainCount: 2,
        }}
        widths={{ status: 120, amount: 80 }}
        horizontalOffsets={{ status: 0, amount: 120 }}
        horizontalTotalWidth={200}
        scrollLeft={0}
        mainFirstIndex={0}
        onToggle={vi.fn()}
      />,
    );

    expect(screen.getByRole("row").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("row").getAttribute("aria-level")).toBe("1");
    expect(screen.getByRole("button", { name: "Expand group break" })).toBeTruthy();
    expect(screen.getByText("30")).toBeTruthy();
  });

  it("maps group content and aggregation values into the column layout", () => {
    const scrollX = createScrollXController();
    scrollX.set(8);
    render(
      <ScrollXProvider value={scrollX}>
        <GroupRow<Row>
          rowId='group:status:string:"break"'
          level={0}
          expanded={true}
          label="break"
          rowCount={2}
          aggregations={{ amount: 30, stray: 10 }}
          ariaRowIndex={2}
          offset={0}
          height={32}
          columns={{
            start: [statusColumn],
            main: [amountColumn],
            end: [actionsColumn],
            totalMainCount: 1,
          }}
          widths={{ status: 80, amount: 120, actions: 64 }}
          horizontalOffsets={{ amount: 0 }}
          horizontalTotalWidth={120}
          scrollLeft={8}
          mainFirstIndex={0}
          onToggle={vi.fn()}
        />
      </ScrollXProvider>,
    );

    expect(screen.getByRole("button", { name: "Collapse group break" })).toBeTruthy();
    expect(
      screen
        .getByText("30")
        .closest("[data-bmesh-column-id]")
        ?.getAttribute("data-bmesh-column-id"),
    ).toBe("amount");
    expect(screen.queryByText("10")).toBeNull();
    // The strip follows the body pane container's one --bmesh-scroll-x write (D-P2-1): no
    // per-strip transform.
    const strip = document.querySelector<HTMLElement>(".bmesh-group-row-main .bmesh-row-inner");
    expect(strip?.classList.contains("bmesh-row-strip")).toBe(true);
    expect(strip?.style.transform).toBe("");
  });

  it("renders geometry on a positioner host, not the public group box", () => {
    render(
      <GroupRow
        rowId="group:a"
        level={0}
        expanded
        label="A"
        rowCount={3}
        aggregations={{}}
        ariaRowIndex={2}
        offset={64}
        height={32}
        columns={{ start: [], main: [], end: [], totalMainCount: 0 }}
        widths={{}}
        horizontalOffsets={{}}
        horizontalTotalWidth={0}
        scrollLeft={0}
        mainFirstIndex={0}
        onToggle={() => {}}
      />,
    );
    const host = document.querySelector(".bmesh-row-positioner") as HTMLElement;
    expect(host.style.transform).toBe("translateY(64px)");
    const box = screen.getByRole("row");
    expect(box.classList.contains("bmesh-group-row")).toBe(true);
    expect(box.style.transform).toBe("");
  });
});
