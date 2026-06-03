import { useEffect, useState } from "react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@hbfs-grid/core";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
// Structural CSS only: the React shell's own stylesheet. Deliberately NO @hbfs-grid/themes and NO
// @hbfs-grid/base-ui — this is the neutral, unstyled baseline every feature ships against, and the
// `headless-unstyled` Playwright fixture asserts the absence of a theme attribute.
import "@hbfs-grid/react/styles.css";

interface HeadlessRow {
  id: string;
  symbol: string;
  qty: number;
}

const getRowId = (row: HeadlessRow): string => row.id;

const columns: ColumnDef<HeadlessRow>[] = [
  { id: "symbol", field: "symbol", type: "string", header: "Symbol", width: 160 },
  { id: "qty", field: "qty", type: "number", header: "Quantity", width: 160 },
];

const rows: HeadlessRow[] = Array.from({ length: 200 }, (_, index) => ({
  id: String(index),
  symbol: `SYM-${index.toString().padStart(3, "0")}`,
  qty: (index * 7) % 500,
}));

declare global {
  interface Window {
    headlessGridApi?: GridApi<HeadlessRow>;
  }
}

/**
 * The deliberately unstyled headless example: `@hbfs-grid/core` + `@hbfs-grid/react` with structural CSS
 * only. No themes, no BaseUI controls. Rendered identically in the examples harness
 * (`?example=headless-unstyled`) and the docs "headless vs batteries-included" island, and hardened
 * as a Playwright + axe fixture that asserts there is no `data-hbfs-grid-theme` attribute.
 */
export const HeadlessUnstyledExample = () => {
  const [adapter] = useState(() => new InMemoryAdapter<HeadlessRow>({ rows, columns, getRowId }));
  const api = useGridApi<HeadlessRow>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.headlessGridApi = api;
    return () => {
      if (window.headlessGridApi === api) delete window.headlessGridApi;
    };
  }, [api]);

  // A level-one heading so the bare fixture page passes axe's page-level best-practice rules
  // without pulling in any battery (no themes, no BaseUI) — structural only. The harness chrome
  // (`src/main.tsx`) provides the single `<main>` landmark that wraps this example, so this stays
  // a plain `<div>` to avoid a duplicate-main landmark violation.
  return (
    <div
      data-headless-unstyled
      style={{ height: "60vh", display: "flex", flexDirection: "column" }}
    >
      <h1 style={{ fontSize: 18, margin: "8px 12px" }}>Headless, unstyled grid</h1>
      <HBFSGrid api={api} />
    </div>
  );
};
