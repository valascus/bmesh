import { describe, expect, it } from "vitest";
import { defaultFormatValue } from "@hbfs-grid/core";

describe("React wiring: defaultFormatValue", () => {
  it("imports and resolves at runtime", () => {
    expect(typeof defaultFormatValue).toBe("function");
  });

  it("formats a currency value through the core formatter", () => {
    const result = defaultFormatValue(
      1234.5,
      { amount: 1234.5 },
      {
        kind: "schema",
        id: "price",
        column: { id: "price", field: "amount", type: "currency", currency: "USD" },
        copyable: true,
      },
      { locale: "en-US", messages: {}, now: () => 0 },
    );

    expect(result).toBe("$1,234.50");
  });
});
