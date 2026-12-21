import { currencyScale } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import { decimalPlaces, maxLength } from "./validators";

describe("T-ED-08 validation messages", () => {
  it("decimalPlaces(2) says up to two decimal places", () => {
    const validate = decimalPlaces(currencyScale("GBP"));
    expect(validate("12.345")).toBe("Enter a number with up to two decimal places");
    expect(validate("12.34")).toBeUndefined();
    expect(validate("-12")).toBeUndefined();
    expect(validate("12.3")).toBeUndefined();
  });

  it("decimalPlaces(0) for JPY says whole number", () => {
    const validate = decimalPlaces(currencyScale("JPY"));
    expect(validate("1200.5")).toBe("Enter a whole number");
    expect(validate("1200")).toBeUndefined();
  });

  it("uses the singular variant and digits past ten", () => {
    expect(decimalPlaces(1)("1.25")).toBe("Enter a number with up to one decimal place");
    expect(decimalPlaces(3)("1.2345")).toBe("Enter a number with up to three decimal places");
    expect(decimalPlaces(12)("0.1234567890123")).toBe(
      "Enter a number with up to 12 decimal places",
    );
  });

  it("treats empty values as valid and non-decimals as invalid numbers", () => {
    const validate = decimalPlaces(2);
    for (const empty of [null, undefined, ""]) expect(validate(empty)).toBeUndefined();
    for (const bad of ["abc", "1e5", "-", ".", "1,5", {}, true]) {
      expect(validate(bad), String(bad)).toBe("Enter a valid number");
    }
  });

  it("maxLength(120) says use 120 characters or fewer", () => {
    const validate = maxLength(120);
    expect(validate("x".repeat(121))).toBe("Use 120 characters or fewer");
    expect(validate("x".repeat(120))).toBeUndefined();
    expect(validate(null)).toBeUndefined();
    expect(maxLength(1)("ab")).toBe("Use 1 character or fewer");
  });

  it("resolves through the catalog, so overrides apply", () => {
    const validate = maxLength(5, { messages: { "editing.maxLength": "Max {max}" } });
    expect(validate("123456")).toBe("Max 5");
    expect(
      decimalPlaces(0, { messages: { "editing.wholeNumber": "Nur ganze Zahlen" } })("1.5"),
    ).toBe("Nur ganze Zahlen");
  });
});
