import { useMemo, useState } from "react";
import type { AdapterResult, GridApi } from "@bmesh/core";
import { useSnapshotSelector } from "../hooks/use-grid-selector";
import { useGridMessages } from "../i18n/use-grid-messages";
import {
  areColumnsChanged,
  columnFacts,
  listColumns,
  moveColumn,
  moveColumnTo,
  resetColumns,
  showColumn,
  type ColumnDefaults,
  type ColumnEntry,
} from "./column-model";

export interface ColumnChooserItem extends ColumnEntry {
  /** 1-based, over all columns of the list. */
  readonly position: number;
  /** Not at the end of its zone. */
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  /** The app says that the column is shared with a linked table. */
  readonly linked: boolean;
  /** "Move Amount, position 3 of 9": the name of its grip. */
  readonly moveLabel: string;
}

export interface ColumnChooserOptions {
  /** What "Reset columns" goes back to, on top of the grid's defaults. */
  readonly defaults?: ColumnDefaults;
  /** Marks columns that a linked table shares. */
  readonly isLinked?: (columnId: string) => boolean;
}

/** The column chooser without its looks (R-PRO-25). The parts of base-ui and an app's own share it. */
export interface ColumnChooserModel {
  /**
   * The columns that match the search, in the order of the screen: pinned to the start, not pinned,
   * pinned to the end. A hidden column stands where it would appear.
   */
  readonly items: readonly ColumnChooserItem[];
  /** All columns, also those that the search leaves out. */
  readonly total: number;
  readonly visibleCount: number;
  readonly search: string;
  setSearch(text: string): void;
  setVisible(columnId: string, visible: boolean): AdapterResult<void>;
  /** One place up (-1) or down (1) in the list, within the zone. */
  move(columnId: string, step: -1 | 1): AdapterResult<void>;
  /** Next to another column of the same zone (a drop). */
  moveTo(columnId: string, targetId: string, placement: "before" | "after"): AdapterResult<void>;
  readonly canReset: boolean;
  /** Order, visibility, pins and widths, as one change. */
  reset(): AdapterResult<void>;
  /** What the last act did, in words, for a live region. */
  readonly announcement: string;
}

/** Renders again only when the columns or the messages change, never with the rows. */
export const useColumnChooser = <TRow>(
  api: GridApi<TRow>,
  { defaults, isLinked }: ColumnChooserOptions = {},
): ColumnChooserModel => {
  const layout = useSnapshotSelector(api, (snapshot) => snapshot.columnLayout);
  const format = useGridMessages(api);
  const [search, setSearch] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const facts = columnFacts(api, layout);
  const { entries } = facts;

  const acts = useMemo(() => {
    const entryOf = (id: string) => listColumns(api).find((entry) => entry.id === id);
    const say = (result: AdapterResult<void>, words: () => string): AdapterResult<void> => {
      setAnnouncement(result.ok ? words() : result.error.message);
      return result;
    };
    const moved = (columnId: string, result: AdapterResult<void>) =>
      say(result, () => {
        const now = listColumns(api);
        return format("bmesh.columns.moved", {
          label: entryOf(columnId)?.label ?? columnId,
          position: now.findIndex((entry) => entry.id === columnId) + 1,
          count: now.length,
        });
      });
    return {
      setVisible: (columnId: string, visible: boolean) =>
        say(showColumn(api, columnId, visible), () =>
          format(visible ? "bmesh.columns.shown" : "bmesh.columns.hidden", {
            label: entryOf(columnId)?.label ?? columnId,
          }),
        ),
      move: (columnId: string, step: -1 | 1) =>
        moved(columnId, moveColumn(api, columnId, step, "all")),
      moveTo: (columnId: string, targetId: string, placement: "before" | "after") =>
        moved(columnId, moveColumnTo(api, columnId, targetId, placement)),
      reset: () => say(resetColumns(api, defaults), () => format("bmesh.columns.resetDone")),
    };
  }, [api, defaults, format]);

  const wanted = search.trim().toLocaleLowerCase();
  const items = entries
    .map(
      (entry, index): ColumnChooserItem => ({
        ...entry,
        position: index + 1,
        canMoveUp: entries[index - 1]?.zone === entry.zone,
        canMoveDown: entries[index + 1]?.zone === entry.zone,
        linked: isLinked?.(entry.id) ?? false,
        moveLabel: format("bmesh.columns.move", {
          label: entry.label,
          position: index + 1,
          count: entries.length,
        }),
      }),
    )
    .filter((item) => item.label.toLocaleLowerCase().includes(wanted));

  return {
    ...acts,
    items,
    total: entries.length,
    visibleCount: entries.filter((entry) => entry.visible).length,
    search,
    setSearch,
    canReset: areColumnsChanged(api, facts, defaults),
    announcement,
  };
};
