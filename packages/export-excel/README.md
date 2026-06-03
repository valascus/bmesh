# @bgrid/export-excel

Optional Excel export for bgrid. ExcelJS is a **peer dependency** — install it alongside this package.

```ts
import { createGrid } from "@bgrid/core";
import { buildExcelWorkbook } from "@bgrid/export-excel";
import { downloadBlob } from "@bgrid/react";

const result = await api.exportData({
  format: "xlsx",
  scope: "all-filtered",
  buildContent: ({ header, rawValues }) =>
    buildExcelWorkbook({ sheetName: "Export", header, rows: rawValues }),
});
if (result.ok) {
  downloadBlob(
    result.value.content,
    "export.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}
```

Numbers and Dates are written as native typed cells; only string cells are formula-sanitized.
