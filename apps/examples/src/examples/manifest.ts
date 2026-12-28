import type { ComponentType } from "react";
import { ActionsExample } from "./actions";
import { BasicExample } from "./basic";
import { BatteriesExample } from "./batteries";
import { ChildRowsExample } from "./child-rows";
import { CloseSummaryExample } from "./close-summary/close-summary";
import { ColumnGroupsExample } from "./column-groups";
import { ColumnUiExample } from "./column-ui";
import { ColumnsExample } from "./columns";
import { ConditionalExample } from "./conditional";
import { DetailExample } from "./detail";
import { CreateItemsExample } from "./create-items";
import { EditingExample } from "./editing";
import { ExportExample } from "./export";
import { FilteringExample } from "./filtering";
import { GroupingExample } from "./grouping";
import { HeadlessUnstyledExample } from "./headless-unstyled";
import { InteractionsExample } from "./interactions";
import { ItemsExample } from "./items";
import { ItemsWorkbenchExample } from "./items-workbench";
import { LiveExample } from "./live";
import { MultiGridExample } from "./multi-grid";
import { NestedGridsExample } from "./nested-grids";
import { Payments as SampleColumnGroups } from "../samples/column-groups";
import { Payments as SampleEditable } from "../samples/editable";
import { Payments as SampleEverything } from "../samples/everything";
import { Payments as SampleGrouped } from "../samples/grouped";
import { Payments as SampleLocalRows } from "../samples/local-rows";
import { Payments as SampleServer } from "../samples/server";
import { OutputExample } from "./output";
import { PerfMemoryExample } from "./perf-memory";
import { PerfFinanceSplitExample, PerfFinanceSplitGroupedExample } from "./perf-finance-split";
import { FinanceExample } from "./finance";
import { RowModeExample } from "./row-mode";
import { SavedViewsExample } from "./saved-views";
import { SearchExample } from "./search";
import { SelectAllExample } from "./select-all";
import { SelectionColumnExample } from "./selection-column";
import { SharedSchedulerExample } from "./shared-scheduler";
import { StickyPinnedExample } from "./sticky-pinned";
import { ThemesExample } from "./themes";
import { TotalsExample } from "./totals";
import type { ExampleDefinition, ExampleManifest } from "./types";
import { UrlStateExample } from "./url-state";
import { VirtualizationExample } from "./virtualization";

/**
 * The single source of truth for every runnable example. Both the examples harness
 * (`apps/examples/src/main.tsx`, via `?example=<id>`) and the docs React islands
 * (`apps/docs`, via `getExampleById`) consume this manifest, so a doc page and its Playwright
 * fixture render byte-identical UI. Every existing `?example=<id>` fixture id is preserved here.
 *
 * `usesBatteries` marks entries that mount the optional batteries (`@bmesh/themes` /
 * `@bmesh/base-ui`). `batteries-basic` is the default; `headless-unstyled` is the deliberately
 * unstyled, structural-CSS-only baseline.
 */
export const examples: ExampleManifest = [
  {
    id: "batteries-basic",
    title: "Batteries-included grid",
    summary: "The full grid with @bmesh/themes and @bmesh/base-ui controls mounted.",
    usesBatteries: true,
    component: BatteriesExample,
  },
  {
    id: "headless-unstyled",
    title: "Headless, unstyled grid",
    summary: "Structural CSS only — no themes, no BaseUI controls. The neutral baseline.",
    usesBatteries: false,
    component: HeadlessUnstyledExample,
  },
  // Existing harness fixtures. Each id is targeted by a Playwright spec (`?example=<id>`); the
  // ids must stay stable. They mount the themed example shell, so `usesBatteries: true`.
  {
    id: "basic",
    title: "Basic grid",
    summary: "A plain, stable representative grid and the themes visual-regression target.",
    usesBatteries: true,
    component: BasicExample,
  },
  {
    id: "search",
    title: "Search and computed columns",
    summary: "Quick search, a filter slot and a server-computed column, with a request count.",
    usesBatteries: true,
    component: SearchExample,
  },
  {
    id: "saved-views",
    title: "Saved views",
    summary: "Save, apply and compare named views; a reload opens the view on screen.",
    usesBatteries: true,
    component: SavedViewsExample,
  },
  {
    id: "totals",
    title: "Totals",
    summary: "Exact sums per currency over all matching rows, with one request per question.",
    usesBatteries: true,
    component: TotalsExample,
  },
  {
    id: "child-rows",
    title: "Child rows",
    summary: "Tree rows loaded through adapter.getChildren, with loading, retry and keyboard.",
    usesBatteries: true,
    component: ChildRowsExample,
  },
  {
    id: "nested-grids",
    title: "Nested grids",
    summary: "A grid inside a detail row of another grid, both with child rows.",
    usesBatteries: true,
    component: NestedGridsExample,
  },
  {
    id: "conditional",
    title: "Conditional formatting",
    summary: "Cell/row class rules and inline styles driven by row data.",
    usesBatteries: true,
    component: ConditionalExample,
  },
  {
    id: "actions",
    title: "Actions, context menu, bulk toolbar",
    summary: "Row actions, a context menu, and a selection-driven bulk toolbar.",
    usesBatteries: true,
    component: ActionsExample,
  },
  {
    id: "select-all",
    title: "Select all",
    summary: "Header select-all across the filtered, virtualized result set.",
    usesBatteries: true,
    component: SelectAllExample,
  },
  {
    id: "selection-column",
    title: "Checkbox column",
    summary: "Checkboxes for rows, groups and every matching row, with ranges and the keyboard.",
    usesBatteries: true,
    component: SelectionColumnExample,
  },
  {
    id: "editing",
    title: "Cell editing",
    summary: "Edit a cell in place and save it to a slow server that sometimes refuses.",
    usesBatteries: true,
    component: EditingExample,
  },
  {
    id: "create-items",
    title: "Create items",
    summary: "New items above the list, typed or pasted from a sheet, and saved together.",
    usesBatteries: true,
    component: CreateItemsExample,
  },
  {
    id: "row-mode",
    title: "Lines of a form",
    summary: "The lines of a react-hook-form, edited as rows, with a rule across them and a paste.",
    usesBatteries: true,
    component: RowModeExample,
  },
  {
    id: "live",
    title: "Live updates",
    summary: "Streaming row patches with change-flash highlighting.",
    usesBatteries: true,
    component: LiveExample,
  },
  {
    id: "detail",
    title: "Detail rows",
    summary: "Expandable detail rows rendered beneath their parent row.",
    usesBatteries: true,
    component: DetailExample,
  },
  {
    id: "grouping",
    title: "Grouping",
    summary: "Row grouping with collapsible group headers and aggregates.",
    usesBatteries: true,
    component: GroupingExample,
  },
  {
    id: "filtering",
    title: "Filtering",
    summary: "Column filters narrowing the result set through the adapter query.",
    usesBatteries: true,
    component: FilteringExample,
  },
  {
    id: "column-ui",
    title: "Column UI",
    summary: "Column resize, reorder, and visibility controls.",
    usesBatteries: true,
    component: ColumnUiExample,
  },
  {
    id: "columns",
    title: "Columns",
    summary: "The column chooser, the column menu and the + that inserts a hidden column.",
    usesBatteries: true,
    component: ColumnsExample,
  },
  {
    id: "column-groups",
    title: "Column groups",
    summary: "A second header row that names groups of columns, over 40 columns.",
    usesBatteries: true,
    component: ColumnGroupsExample,
  },
  {
    id: "sticky-pinned",
    title: "Sticky and pinned",
    summary: "Pinned columns and sticky summary rows.",
    usesBatteries: true,
    component: StickyPinnedExample,
  },
  {
    id: "interactions",
    title: "Keyboard interactions",
    summary: "Keyboard navigation, focus management, and cell activation.",
    usesBatteries: true,
    component: InteractionsExample,
  },
  {
    id: "items",
    title: "Items page skeleton",
    summary:
      "Root with toolbar, chips and bulk bar, a banner row, density and look, and an open-row panel.",
    usesBatteries: true,
    component: ItemsExample,
  },
  {
    id: "items-workbench",
    title: "Items",
    summary:
      "The reference page: two sides of an account in one, two or stacked lists, with every option.",
    usesBatteries: true,
    component: ItemsWorkbenchExample,
  },
  {
    id: "export",
    title: "Export and print",
    summary: "CSV / TSV copy and an Excel export of the current result set.",
    usesBatteries: true,
    component: ExportExample,
  },
  {
    id: "output",
    title: "Output",
    summary:
      "A file read from the server in blocks, with progress and a stop, and Ctrl+C for a sheet.",
    usesBatteries: true,
    component: OutputExample,
  },
  {
    id: "virtualization",
    title: "Virtualization",
    summary: "Row virtualization across a large, scrollable dataset.",
    usesBatteries: true,
    component: VirtualizationExample,
  },
  {
    id: "perf-finance-split",
    title: "Perf: finance split (2 x 200k)",
    summary:
      "Master plan 10.1 reference workload: two 200k-row grids over a seeded 120 ms latency adapter.",
    usesBatteries: true,
    component: PerfFinanceSplitExample,
  },
  {
    id: "perf-finance-split-grouped",
    title: "Perf: finance split, grouped",
    summary:
      "Master plan 10.1 grouped variant: the two 200k-row grids grouped by three levels on one request scheduler.",
    usesBatteries: true,
    component: PerfFinanceSplitGroupedExample,
  },
  {
    id: "perf-memory",
    title: "Perf: mount/unmount memory",
    summary:
      "PF-LEAK fixture: mounts and unmounts a grid hundreds of times under StrictMode for heap/listener/timer checks.",
    usesBatteries: true,
    component: PerfMemoryExample,
  },
  {
    id: "url-state",
    title: "URL state sync",
    summary: "Serialize and restore grid state through the URL hash.",
    usesBatteries: true,
    component: UrlStateExample,
  },
  {
    id: "finance",
    title: "Finance cells",
    summary: "Status badges, signed deltas, and confidence bars from @bmesh/finance.",
    usesBatteries: true,
    component: FinanceExample,
  },
  {
    id: "multi-grid",
    title: "Multi-grid",
    summary: "Linked tables: shared column layout and horizontal scroll across two grids.",
    usesBatteries: true,
    component: MultiGridExample,
  },
  {
    id: "shared-scheduler",
    title: "Shared request scheduler",
    summary:
      "Two grids sharing one RequestScheduler; refresh (revalidate/reset) and inline block retry.",
    usesBatteries: true,
    component: SharedSchedulerExample,
  },
  {
    id: "close-summary",
    title: "Close summary",
    summary:
      "A month-end close: match bars, sign-off steps, due dates, a status filter and a bulk Close.",
    usesBatteries: true,
    component: CloseSummaryExample,
  },
  // A dedicated themes demo (the pixel-stable VR fixture stays `basic`). This entry surfaces the
  // active theme/density/direction so the @bmesh/themes switching is visibly demonstrated.
  {
    id: "themes",
    title: "Themes",
    summary: "Theme, density, and direction switching across the @bmesh/themes stylesheets.",
    usesBatteries: true,
    component: ThemesExample,
  },
  // The samples of the docs and the READMEs: each file is shown there word for word.
  {
    id: "sample-local-rows",
    title: "Sample: rows in the browser",
    summary: "The smallest complete grid over rows that a component holds.",
    usesBatteries: false,
    component: SampleLocalRows,
  },
  {
    id: "sample-server",
    title: "Sample: a server",
    summary: "A grid over createCallbackAdapter: each page and each sort is a request.",
    usesBatteries: false,
    component: SampleServer,
  },
  {
    id: "sample-grouped",
    title: "Sample: select, filter, group, total",
    summary: "<DataGrid> with a checkbox column, groups and a totals footer.",
    usesBatteries: true,
    component: SampleGrouped,
  },
  {
    id: "sample-editable",
    title: "Sample: an editable cell",
    summary: "Edit a cell and save it into the rows of the app.",
    usesBatteries: false,
    component: SampleEditable,
  },
  {
    id: "sample-column-groups",
    title: "Sample: column groups",
    summary: "A header over the columns of the bank, and one over those of the ledger.",
    usesBatteries: true,
    component: SampleColumnGroups,
  },
  {
    id: "sample-everything",
    title: "Sample: everything together",
    summary: "Select, group, total, edit and delete with a confirmation.",
    usesBatteries: true,
    component: SampleEverything,
  },
];

export const getExampleById = (id: string): ExampleDefinition | undefined =>
  examples.find((example) => example.id === id);

/** The example mounted when no `?example=<id>` is supplied (or an unknown id is requested). */
export const DEFAULT_EXAMPLE_KEY = "batteries-basic";

/**
 * Resolve a requested `?example=<key>` to a component, falling back to the default example for
 * `null` or unknown keys. Kept for the harness router and any code still importing it from the
 * (now derived) registry.
 */
export const resolveExample = (key: string | null): ComponentType => {
  const fallback = getExampleById(DEFAULT_EXAMPLE_KEY);
  if (!fallback)
    throw new Error(`examples manifest is missing the default "${DEFAULT_EXAMPLE_KEY}"`);
  return (key !== null ? getExampleById(key)?.component : undefined) ?? fallback.component;
};
