import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isoDateInZone, msUntilNextMidnight, nextMidnight, todayIso } from "./clock";
import { DueCell } from "./progress-cells";
import { formatDueDate, isOverdue, resolveDue } from "./due";

afterEach(() => cleanup());

const clockAt = (iso: string, timeZone: string) => ({ now: () => Date.parse(iso), timeZone });

describe("T-SUM-08: Due with an injected clock", () => {
  it("renders Overdue · dd/mm/yyyy in the warning tone when due < today", () => {
    const clock = clockAt("2026-12-21T12:00:00Z", "Europe/London");
    const resolved = resolveDue({ due: "2026-12-15", clock });
    expect(resolved).toMatchObject({
      kind: "overdue",
      text: "Overdue · 15/12/2026",
      tone: "warning",
    });
    render(<DueCell due="2026-12-15" clock={clock} />);
    const cell = screen.getByText("Overdue · 15/12/2026");
    expect(cell.getAttribute("data-bmesh-cell-tone")).toBe("warning");
    expect(cell.className).toContain("bmesh-cell-finance-due-overdue");
  });

  it("is not overdue on the due day itself, and shows the plain date", () => {
    const clock = clockAt("2026-12-21T12:00:00Z", "Europe/London");
    expect(resolveDue({ due: "2026-12-21", clock })).toMatchObject({
      kind: "upcoming",
      text: "21/12/2026",
      tone: undefined,
    });
    expect(resolveDue({ due: "2027-01-02", clock }).overdue).toBe(false);
  });

  it("renders – when nothing is due", () => {
    const resolved = resolveDue({ due: null, today: "2026-12-21" });
    expect(resolved).toMatchObject({
      kind: "none",
      text: "–",
      sortValue: null,
      filterValue: null,
      exportValue: "",
      searchText: "",
    });
    render(<DueCell due={undefined} today="2026-12-21" />);
    expect(screen.getByText("–")).toBeTruthy();
  });

  it("uses the server overdue flag when present, without reading the clock", () => {
    const boom = {
      now: () => {
        throw new Error("clock read");
      },
      timeZone: "UTC",
    };
    expect(isOverdue({ due: "2030-01-01", overdue: true, clock: boom })).toBe(true);
    expect(isOverdue({ due: "2020-01-01", overdue: false, clock: boom })).toBe(false);
  });

  it("evaluates today in the business time zone, across the midnight boundary", () => {
    const justBefore = "2026-12-21T23:59:59.999Z";
    const justAfter = "2026-12-22T00:00:00.000Z";
    expect(todayIso(clockAt(justBefore, "Europe/London"))).toBe("2026-12-21");
    expect(todayIso(clockAt(justAfter, "Europe/London"))).toBe("2026-12-22");
    // Same instant, a zone nine hours ahead is already on the 22nd.
    expect(todayIso(clockAt(justBefore, "Asia/Tokyo"))).toBe("2026-12-22");
    expect(todayIso(clockAt(justBefore, "America/New_York"))).toBe("2026-12-21");
    expect(isOverdue({ due: "2026-12-21", clock: clockAt(justBefore, "Europe/London") })).toBe(
      false,
    );
    expect(isOverdue({ due: "2026-12-21", clock: clockAt(justAfter, "Europe/London") })).toBe(true);
    expect(isoDateInZone(Date.parse("2026-06-30T23:30:00Z"), "Europe/London")).toBe("2026-07-01");
  });

  it("computes the next local midnight for the refresh timer", () => {
    expect(msUntilNextMidnight(clockAt("2026-12-21T23:59:59.500Z", "Europe/London"))).toBe(500);
    expect(msUntilNextMidnight(clockAt("2026-12-21T00:00:00.000Z", "Europe/London"))).toBe(
      24 * 3_600_000,
    );
    expect(
      new Date(nextMidnight(clockAt("2026-12-21T12:00:00Z", "Asia/Tokyo"))).toISOString(),
    ).toBe("2026-12-21T15:00:00.000Z");
    // The timer is always positive: at the instant of midnight it waits a full day.
    expect(msUntilNextMidnight(clockAt("2026-12-22T00:00:00.000Z", "Europe/London"))).toBe(
      24 * 3_600_000,
    );
  });

  it("follows DST: a 23 hour and a 25 hour day in Europe/London", () => {
    // Spring forward 2026-03-29 01:00Z: local midnight 00:00 GMT, next midnight is 23:00Z that day.
    expect(msUntilNextMidnight(clockAt("2026-03-29T00:00:00Z", "Europe/London"))).toBe(
      23 * 3_600_000,
    );
    // Fall back 2026-10-25: midnight BST = 2026-10-24T23:00Z, next midnight 2026-10-26T00:00Z.
    expect(msUntilNextMidnight(clockAt("2026-10-24T23:00:00Z", "Europe/London"))).toBe(
      25 * 3_600_000,
    );
  });

  it("does not drift: the delay is computed from one clock read", () => {
    let reads = 0;
    const clock = { now: () => (reads++, Date.parse("2026-12-21T12:00:00Z")), timeZone: "UTC" };
    expect(msUntilNextMidnight(clock)).toBe(12 * 3_600_000);
    expect(reads).toBe(1);
  });

  it("assigns the value roles: ISO for sort/filter/export/copy, the displayed text for search", () => {
    const resolved = resolveDue({ due: "2026-12-15", today: "2026-12-21" });
    expect(resolved.sortValue).toBe("2026-12-15");
    expect(resolved.filterValue).toBe("2026-12-15");
    expect(resolved.exportValue).toBe("2026-12-15");
    expect(resolved.copyValue).toBe("2026-12-15");
    expect(resolved.searchText).toBe("Overdue · 15/12/2026");
    expect(resolved.searchText.toLowerCase()).toContain("overdue");
    expect(resolved.searchText).toContain("15/12");
    // A non-overdue date has no "Overdue" word to search, and export never gains one.
    expect(resolveDue({ due: "2026-12-30", today: "2026-12-21" })).toMatchObject({
      searchText: "30/12/2026",
      exportValue: "2026-12-30",
    });
  });

  it("formats dates as dd/mm/yyyy and lets the caller override", () => {
    expect(formatDueDate("2026-01-05")).toBe("05/01/2026");
    expect(formatDueDate("2026-01-05T10:00:00Z")).toBe("05/01/2026");
    expect(formatDueDate("soon")).toBe("soon");
    expect(
      resolveDue({ due: "2026-12-15", today: "2026-12-21" }, { formatDate: (iso) => iso }).text,
    ).toBe("Overdue · 2026-12-15");
  });
});
