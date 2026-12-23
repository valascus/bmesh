import { useState } from "react";
import {
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshContextMenu,
  BMeshToolbarClearFilters,
  BMeshToolbarColumnFilter,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
} from "@bmesh/base-ui";
import type { GridApi, RowAction } from "@bmesh/core";
import {
  BMesh,
  TotalsFooter,
  useContextMenuState,
  useGridSelector,
  useToolbarModel,
  type ColumnHeaderSlotContext,
  type GridBannerRenderContext,
  type GridEmptyRenderContext,
  type GridErrorRenderContext,
} from "@bmesh/react";
import { hiddenAtFirst, isShared, STATUS, STATUSES } from "./columns";
import { Customise } from "./customise";
import type { Item, PaneKind } from "./data";
import { EditingOverlay, NewItems, type Editing } from "./editing";
import { ColumnFilters, FilterChips } from "./filters";

const headerControls = (context: ColumnHeaderSlotContext<Item>) => (
  <BMeshColumnHeaderControls context={context} insert />
);
const renderEmpty = ({ reason, clearFilters }: GridEmptyRenderContext) =>
  reason === "no-data" ? (
    <div className="iw-state">
      <strong>No items yet</strong>
      <p>Items appear here when the first file is imported.</p>
    </div>
  ) : (
    <div className="iw-state">
      <strong>No items match</strong>
      <p>No item matches the search and filters.</p>
      <button type="button" onClick={clearFilters}>
        Clear filters
      </button>
    </div>
  );
const renderError = ({ retry }: GridErrorRenderContext) => (
  <div className="iw-state">
    <strong>Items could not be loaded</strong>
    <p>The server did not answer. Nothing has been changed.</p>
    <button type="button" onClick={retry}>
      Try again
    </button>
  </div>
);

const STATUS_OPTIONS = STATUSES.map((value) => ({ value, label: STATUS[value].label }));

const PaneToolbar = ({
  api,
  drafts,
  pane,
  name,
  isLinked,
  notify,
}: {
  api: GridApi<Item>;
  drafts: Editing["drafts"];
  pane: PaneKind;
  name: string;
  isLinked: boolean;
  notify: (message: string) => void;
}) => {
  const model = useToolbarModel(api);
  const copyCsv = async (): Promise<void> => {
    const result = await model.exporting.run({ format: "csv" });
    if (!result.ok) return notify(`Nothing was copied: ${result.error.message}`);
    const { content, rowCount } = result.value;
    const text = await new Response(content as BodyInit).text();
    const rows = (rowCount ?? 0).toLocaleString("en-GB");
    await navigator.clipboard.writeText(text).then(
      () => notify(`Copied ${rows} rows as CSV`),
      () => notify("Copy was blocked by the browser"),
    );
  };
  return (
    <div role="toolbar" aria-label={`${name} toolbar`} className="iw-toolbar">
      {pane === "standard" ? null : (
        <span>
          Side <strong>{name.replace(" items", "")}</strong>
        </span>
      )}
      <BMeshToolbarColumnFilter api={api} columnId="status" values={STATUS_OPTIONS} />
      <ColumnFilters api={api} pane={pane} />
      <BMeshToolbarClearFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <span className="iw-spacer" />
      <BMeshToolbarSearch api={api} model={model} />
      <Customise api={api} />
      <BMeshColumnChooser
        api={api}
        defaults={{ hidden: hiddenAtFirst(pane) }}
        {...(isLinked ? { isLinked: isShared } : {})}
      />
      <button
        type="button"
        disabled={model.exporting.isPending}
        aria-busy={model.exporting.isPending || undefined}
        onClick={() => void copyCsv()}
      >
        Export view as CSV
      </button>
      <button type="button" onClick={() => drafts.addDraft()}>
        New item
      </button>
    </div>
  );
};

/** One list with its toolbar, chips, stale banner, totals and row menu. */
export const Pane = ({
  api,
  editing,
  pane,
  name,
  isLinked,
  actions,
  applyUpdates,
  notify,
}: {
  api: GridApi<Item>;
  editing: Editing;
  pane: PaneKind;
  name: string;
  isLinked: boolean;
  actions: readonly RowAction<Item>[];
  applyUpdates: (pane: PaneKind) => void;
  notify: (message: string) => void;
}) => {
  const { menu, close } = useContextMenuState(api);
  const isFirstLoad = useGridSelector(api, (state) => state.status === "loading");
  const [renderBanner] = useState(() => ({ live }: GridBannerRenderContext) => {
    if (!live.stale) return null;
    return (
      <span role="status" className="iw-banner">
        Updates are available for this list. Refresh to view the latest changes.{" "}
        <button type="button" onClick={() => applyUpdates(pane)}>
          Refresh
        </button>
      </span>
    );
  });
  return (
    <section aria-label={name} className="iw-pane" data-pane={pane} data-loading={isFirstLoad}>
      <BMesh.Root api={api}>
        <PaneToolbar
          api={api}
          drafts={editing.drafts}
          pane={pane}
          name={name}
          isLinked={isLinked}
          notify={notify}
        />
        <FilterChips api={api} pane={pane} />
        <NewItems api={api} session={editing.drafts} pane={pane} name={name} notify={notify} />
        <BMesh.Grid aria-label={name}>
          <BMesh.Header renderColumnHeaderControls={headerControls} />
          <BMesh.Body
            actionsDisplayMax={0}
            renderBanner={renderBanner}
            renderEmpty={renderEmpty}
            renderError={renderError}
          />
          <TotalsFooter />
        </BMesh.Grid>
        <BMesh.Overlay>
          <EditingOverlay {...editing} />
        </BMesh.Overlay>
      </BMesh.Root>
      {menu ? (
        <BMeshContextMenu
          api={api}
          menu={menu}
          close={close}
          // The lines of a split item have no actions of their own.
          resolveRowActions={(rowId) => (api.getRenderRow(rowId)?.kind === "child" ? [] : actions)}
        />
      ) : null}
    </section>
  );
};
