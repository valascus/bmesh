import type { ComponentType } from "react";
import { ActionsExample } from "./actions";
import { BasicExample } from "./basic";
import { ColumnUiExample } from "./column-ui";
import { ConditionalExample } from "./conditional";
import { DetailExample } from "./detail";
import { ExportExample } from "./export";
import { FilteringExample } from "./filtering";
import { GroupingExample } from "./grouping";
import { InteractionsExample } from "./interactions";
import { LiveExample } from "./live";
import { MultiGridExample } from "./multi-grid";
import { FinanceExample } from "./finance";
import { SelectAllExample } from "./select-all";
import { StickyPinnedExample } from "./sticky-pinned";
import { UrlStateExample } from "./url-state";
import { VirtualizationExample } from "./virtualization";

export const DEFAULT_EXAMPLE_KEY = "basic";

/** `?example=<key>` -> example component. Unknown keys fall back to DEFAULT_EXAMPLE_KEY. */
export const exampleRegistry: Record<string, ComponentType> = {
  basic: BasicExample,
  conditional: ConditionalExample,
  actions: ActionsExample,
  "select-all": SelectAllExample,
  live: LiveExample,
  detail: DetailExample,
  grouping: GroupingExample,
  filtering: FilteringExample,
  "column-ui": ColumnUiExample,
  "sticky-pinned": StickyPinnedExample,
  interactions: InteractionsExample,
  export: ExportExample,
  virtualization: VirtualizationExample,
  "url-state": UrlStateExample,
  finance: FinanceExample,
  "multi-grid": MultiGridExample,
  // The themes visual-regression target reuses the plain basic grid (stable pixels).
  themes: BasicExample,
};

export const resolveExample = (key: string | null): ComponentType =>
  (key !== null && exampleRegistry[key]) || exampleRegistry[DEFAULT_EXAMPLE_KEY]!;
