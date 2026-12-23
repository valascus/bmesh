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
  buildContent: ({ header, rawValues, columns }) =>
    buildExcelWorkbook({
      sheetName: "Export",
      header,
      rows: rawValues,
      columnTypes: columns.map((column) => column.type),
    }),
});
if (result.ok && result.value.kind === "download") {
  downloadBlob(
    result.value.content,
    "export.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}
```

Numbers and Dates are written as native typed cells, and so are amounts that are decimal strings, up to the 15
digits that a number cell keeps. Longer ones stay text, and `textAmounts` of the result has their places: a sum
in the sheet leaves them out. Text is guarded against formulas. A `date` column has days, without a time zone;
without `columnTypes` a `Date` is a moment in UTC.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[export & print](https://valascus.github.io/bmesh/export-print/) guide.
