# @hbfs-grid/export-excel

**Tier: Optional integration.** Excel (XLSX) export for hbfs-grid via ExcelJS. ExcelJS is a **peer dependency** — install it alongside this package.

## Install

```sh
npm install @hbfs-grid/export-excel @hbfs-grid/core exceljs
```

## Minimal example

```ts
import { buildExcelWorkbook } from "@hbfs-grid/export-excel";
import { downloadBlob } from "@hbfs-grid/react";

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

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the
[export & print](https://hbfs-grid-io.github.io/hbfs-grid/export-print/) guide.
