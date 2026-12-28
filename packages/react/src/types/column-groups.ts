/** What the header and the key handler ask of the `columnGroups` option. Types only: no code of it comes along. */
import type { ColumnGroupsModel, GridApi, GridSnapshot } from "@bmesh/core";
import type { ReactElement } from "react";
import type { ReactColumnGroup } from "../columns/column-groups";
import type { FocusControllerRuntime } from "../interactions/focus-controller";
import type { FocusTarget } from "../interactions/keyboard-map";

/** A group without its columns, which stand beside it: so two values are told apart in as few steps as any option. */
export type GroupLabel = Omit<ReactColumnGroup, "columns">;

export interface HeaderElementProps {
  readonly className?: string;
  readonly "aria-rowindex"?: number;
  readonly "data-bmesh-settling"?: "" | undefined;
}

export interface HeaderKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  preventDefault(): void;
}

/** What `columnGroups()` makes. */
export interface ShellColumnGroups extends ColumnGroupsModel {
  readonly labels: readonly GroupLabel[];
  /** The columns of each label. */
  readonly columns: readonly (readonly string[])[];
  /** The header as a box of two rows, from the element that is the whole header without groups. */
  readonly header: <TRow>(
    header: ReactElement<HeaderElementProps>,
    snapshot: GridSnapshot<TRow>,
  ) => ReactElement;
  /**
   * A key in a header row. True when it was one between the two rows, and is done. `goTo` goes to the header
   * of a column (row -1), also when that is not drawn yet.
   */
  readonly onKeyDown: <TRow>(
    api: GridApi<TRow>,
    target: FocusTarget,
    event: HeaderKeyEvent,
    focus: FocusControllerRuntime,
    goTo: (index: number, columnId: string) => void,
  ) => boolean;
}
