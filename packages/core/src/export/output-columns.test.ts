import { expect, it } from "vitest";
import type { NormalizedColumn } from "../grid/column-overlay";
import { outputColumn } from "./output-columns";

it("an enum value called like an inherited property is exported as it is", () => {
  interface Row {
    status: string;
  }
  const column: NormalizedColumn<Row> = {
    kind: "schema",
    id: "status",
    copyable: true,
    column: { id: "status", field: "status", type: "enum", values: ["open", "constructor"] },
    overlay: { id: "status", enumLabels: { open: "Open" } },
  };
  const { value } = outputColumn(column)!;
  expect(["open", "constructor", "__proto__"].map((status) => value({ status }))).toEqual([
    "Open",
    "constructor",
    "__proto__",
  ]);
});
