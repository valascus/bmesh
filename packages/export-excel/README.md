# @bmesh/export-excel

**Tier: Optional integration.** Excel (XLSX) export for bmesh via ExcelJS. ExcelJS is a **peer dependency** — install it alongside this package.

## Install

```sh
npm install @bmesh/export-excel @bmesh/core exceljs
```

## Minimal example

```ts
import { buildExcelWorkbook } from "@bmesh/export-excel";
import { downloadBlob } from "@bmesh/react";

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

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[export & print](https://valascus.github.io/bmesh/export-print/) guide.
