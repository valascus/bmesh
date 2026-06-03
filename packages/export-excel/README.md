# @bgrid/export-excel

**Tier: Optional integration.** Excel (XLSX) export for bgrid via ExcelJS. ExcelJS is a **peer dependency** — install it alongside this package.

## Install

```sh
npm install @bgrid/export-excel @bgrid/core exceljs
```

## Minimal example

```ts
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

## Docs

See the [bgrid documentation](https://bgrid-io.github.io/bgrid/) and the
[export & print](https://bgrid-io.github.io/bgrid/export-print/) guide.
