---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/export-excel": minor
"@hbfs-grid/base-ui": minor
---

Add export and print: viewport-independent `ExportRequest` and `exportRows` adapter seam
(InMemory stops slicing for `all-filtered`), a shared native-value extractor, an RFC-4180
CSV builder + string-only formula sanitizer, abortable `api.exportData` (all-filtered /
selection / loaded scopes) with `onProgress`, `getLoadedRows` / `getLoadedRowIds`, React
`downloadBlob` and an idempotent `printGrid`, the `@hbfs-grid/export-excel` workbook builder
(`buildExcelWorkbook` + `styleCell` + tone→fill), and a `@hbfs-grid/base-ui` Export menu /
Print button.
