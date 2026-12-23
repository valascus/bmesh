import type { NormalizedColumn } from "@bmesh/core";
import type { ReactNode, Ref } from "react";

/**
 * What a custom cell editor gets (master plan §7.16). The types live here because the column overlay
 * is declared here; `@bmesh/editing/react` renders the editors. Without it no editor ever mounts.
 */
export interface EditorRenderContext<TRow, TValue = unknown> {
  readonly row: TRow;
  readonly rowId: string;
  readonly column: NormalizedColumn<TRow>;
  /** What the editor starts with: the cell's value, or what the user entered before a failure. */
  readonly value: TValue;
  /** Reports the value. It does not render anything: keep what is typed in the editor's own state. */
  setValue(value: TValue): void;
  /** Writes another field of a draft row. Does nothing while one cell is edited. */
  setField(columnId: string, value: unknown): void;
  readonly error: string | undefined;
  readonly disabled: boolean;
  /** Must reach the element that takes the focus. */
  readonly ref: Ref<HTMLElement>;
  /** Spread on that element. */
  readonly fieldProps: {
    readonly id: string;
    readonly "aria-invalid"?: true;
    readonly "aria-describedby"?: string;
    readonly "aria-label": string;
    readonly "aria-required"?: true;
  };
  commit(): void;
  cancel(): void;
}

/**
 * The editor of a column. The grid handles Enter (commit, not while composing), Escape (cancel) and
 * Tab (commit, next cell); call `preventDefault()` on one of them to keep it for the editor. A popup
 * that is rendered outside the cell needs the attribute `data-bmesh-editor`, or focus in it counts as
 * leaving the editor.
 */
export type RenderEditor<TRow> = (ctx: EditorRenderContext<TRow>) => ReactNode;
