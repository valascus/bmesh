import { useEffect, useRef, useState } from "react";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import {
  dataColumns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Themes: a dedicated demo for the `@bmesh/themes` Theme / Density / Direction switching. The
 * plain `basic` example stays the pixel-stable visual-regression target; this entry instead makes
 * the switching obvious — it surfaces the active appearance as a live caption so flipping Theme
 * (light surface vs the dark `rgb(23,27,32)` surface), Density (the row height shrinks under
 * `compact`), or Direction (`dir="rtl"`) is unambiguous. The data-only columns (currency, enum,
 * number) give the themes plenty of surfaces to recolor per mode.
 */
export const ThemesExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns: dataColumns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell
      title="bmesh — themes"
      renderAppearanceStatus={({ theme, density, direction }) => (
        <span data-testid="appearance-status">
          {theme} · {density} · {direction}
        </span>
      )}
    >
      <GridFrame>
        <BMesh aria-label="Accounts" api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
