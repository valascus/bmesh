import { formatMoney as coreFormatMoney } from "@bmesh/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatMoney } from "./money";
import { MatchCell, SignOffCell } from "./progress-cells";
import { MoneyCell } from "./money-cell";
import { formatVariance, VarianceList } from "./variance-list";

afterEach(() => cleanup());

describe("composite progress cells", () => {
  it("MatchCell: the caption is the accessible name, the bar is hidden", () => {
    const { container } = render(
      <MatchCell counts={{ auto: 97, manual: 0, tagged: 0, untagged: 3, total: 100 }} />,
    );
    expect(screen.getByText("97% matched · 3 untagged")).toBeTruthy();
    expect(container.querySelector("[data-bmesh-finance-bar]")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(container.firstElementChild?.textContent).toBe("97% matched · 3 untagged");
  });

  it("MatchCell draws no bar for a state caption", () => {
    const { container } = render(
      <MatchCell counts={{ auto: 0, manual: 0, tagged: 0, total: 5, position: "preparing" }} />,
    );
    expect(container.querySelector("[data-bmesh-finance-bar]")).toBeNull();
    expect(screen.getByText("Preparing…")).toBeTruthy();
  });

  it("SignOffCell: bar plus caption; none when there is no workflow", () => {
    const flow = render(
      <SignOffCell signOff={{ count: 3, done: 1, prepared: true, next: "Approver" }} />,
    );
    expect(flow.container.querySelectorAll("[data-bmesh-finance-step]")).toHaveLength(3);
    expect(screen.getByText("Step 2 of 3 · Approver")).toBeTruthy();
    cleanup();
    const none = render(<SignOffCell signOff={null} />);
    expect(none.container.querySelector("[data-bmesh-finance-bar]")).toBeNull();
    expect(screen.getByText("No sign-off workflow")).toBeTruthy();
  });
});

describe("MoneyCell and formatMoney", () => {
  it("takes the currency from the row, with the currency's own decimals", () => {
    const rows = [
      { id: "a", amount: "1234.5", currency: "EUR" },
      { id: "b", amount: "1234", currency: "JPY" },
    ];
    const { container } = render(
      <>
        {rows.map((row) => (
          <MoneyCell key={row.id} row={row} value={(r) => r.amount} currency={(r) => r.currency} />
        ))}
      </>,
    );
    const text = [...container.querySelectorAll(".bmesh-cell-finance-money")].map((el) =>
      el.textContent?.replace(/\u00a0/g, " "),
    );
    expect(text).toEqual(["€1,234.50", "¥1,234"]);
  });

  it("formats a decimal string exactly (no float round-trip)", () => {
    expect(formatMoney("12345678901234567.89", "USD")).toBe("$12,345,678,901,234,567.89");
  });

  it("shows – for a missing amount, never 0.00", () => {
    expect(formatMoney(null, "EUR")).toBe("–");
    expect(formatMoney(undefined, "EUR")).toBe("–");
    expect(formatMoney("", "EUR")).toBe("–");
    expect(formatMoney(Number.NaN, "EUR")).toBe("–");
    const { container } = render(<MoneyCell row={{}} value={null} currency="EUR" />);
    expect(container.textContent).toBe("–");
    expect(container.firstElementChild?.getAttribute("data-bmesh-cell-finance-state")).toBe(
      "empty",
    );
  });

  it("falls back to 2 dp with the code for an unknown currency, and 2 dp without one", () => {
    expect(formatMoney("5", "ZZZ9")).toBe("5.00 ZZZ9");
    expect(formatMoney("5", null)).toBe("5.00");
    expect(formatMoney("5", "EUR", { locale: "de" }).replace(/\u00a0/g, " ")).toBe("5,00 €");
  });
});

describe("the minus of finance money", () => {
  it("is U+2212, as in the money of core", () => {
    expect(formatMoney(-5, "EUR")).toBe("\u2212€5.00");
    expect(formatMoney(-5n, "JPY")).toBe("\u2212¥5");
    expect(formatMoney("-5", null)).toBe("\u22125.00");
    expect(formatMoney("-5", "ZZZ9")).toBe("\u22125.00 ZZZ9");
    expect(formatMoney("-5", "EUR", { locale: "de" })).toBe("\u22125,00\u00a0€");
    expect(formatVariance({ variance: "-1.5", currencyCode: "GBP" })).toBe("\u2212£1.50");
  });
});

// Why this formatter stays beside the `formatMoney` of core.
describe("formatMoney of finance and of core", () => {
  it.each([
    ["1234.5", "EUR", "€1,234.50", "1,234.50"],
    ["-5", "EUR", "\u2212€5.00", "\u22125.00"],
    ["1234", "JPY", "¥1,234", "1,234"],
  ])("%s %s: the cell shows the symbol and core does not", (amount, currency, shown, plain) => {
    expect(formatMoney(amount, currency)).toBe(shown);
    expect(coreFormatMoney(amount, { currency })).toBe(plain);
  });
});

describe("VarianceList", () => {
  it("renders (number, code) with currency decimals, (number, null) with 2 dp, and (null, null) as — not 0.00", () => {
    const { container } = render(
      <VarianceList
        aria-label="Variances"
        variances={[
          { accountTypeSideRelationId: "r1", variance: "1500", currencyCode: "JPY" },
          { accountTypeSideRelationId: "r2", variance: 12.5, currencyCode: null },
          { accountTypeSideRelationId: "r3", variance: null, currencyCode: null },
        ]}
        labels={{ r1: "Bank" }}
      />,
    );
    const items = [...container.querySelectorAll("li")].map((li) =>
      li.textContent?.replace(/\u00a0/g, " "),
    );
    expect(items).toEqual(["Bank ¥1,500", "12.50", "—"]);
    expect(container.textContent).not.toContain("0.00");
    expect(screen.getByRole("list", { name: "Variances" })).toBeTruthy();
  });

  it("renders nothing for no variances", () => {
    expect(render(<VarianceList variances={[]} />).container.firstChild).toBeNull();
    expect(render(<VarianceList variances={undefined} />).container.firstChild).toBeNull();
  });
});
