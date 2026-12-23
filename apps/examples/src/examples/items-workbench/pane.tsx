import { useState } from "react";
import {
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshContextMenu,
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
import { hiddenAtFirst, isShared } from "./columns";
import type { Item, PaneKind } from "./data";
import { ColumnFilters, FilterChips, StatusFilter } from "./filters";
import { DENSITIES, setLook, useLook, type Look } from "./look";
import { Popup } from "./popup";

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

const LINE_NAMES = { horizontal: "Horizontal", all: "All", none: "None" } as const;
const DENSITY_NAMES = {
  compact: "Compact",
  standard: "Standard",
  comfortable: "Spacious",
} as const;

/** Row height, bands and lines of all lists. */
const Customise = () => {
  const look = useLook();
  return (
    <Popup label="Customise" title="Customise">
      {() => (
        <>
          <fieldset>
            <legend>Row height</legend>
            {(Object.keys(DENSITIES) as Look["density"][]).map((density) => (
              <label key={density}>
                <input
                  type="radio"
                  name="iw-density"
                  checked={look.density === density}
                  onChange={() => setLook({ density })}
                />{" "}
                {DENSITY_NAMES[density]}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Lines</legend>
            {(Object.keys(LINE_NAMES) as Look["lines"][]).map((lines) => (
              <label key={lines}>
                <input
                  type="radio"
                  name="iw-lines"
                  checked={look.lines === lines}
                  onChange={() => setLook({ lines })}
                />{" "}
                {LINE_NAMES[lines]}
              </label>
            ))}
          </fieldset>
          <label>
            <input
              type="checkbox"
              checked={look.banded}
              onChange={(event) => setLook({ banded: event.currentTarget.checked })}
            />{" "}
            Banded rows
          </label>
        </>
      )}
    </Popup>
  );
};

const PaneToolbar = ({
  api,
  pane,
  name,
  isLinked,
  notify,
}: {
  api: GridApi<Item>;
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
      <StatusFilter api={api} />
      <ColumnFilters api={api} pane={pane} />
      {model.filters.isActive ? (
        <button type="button" onClick={model.filters.clearAll}>
          Clear filters
        </button>
      ) : null}
      <BMeshToolbarGroups api={api} model={model} />
      <span className="iw-spacer" />
      <BMeshToolbarSearch api={api} model={model} />
      <Customise />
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
      {/* TODO(P12): the "+" that creates items, with the draft rows. */}
    </div>
  );
};

/** One list with its toolbar, chips, stale banner, totals and row menu. */
export const Pane = ({
  api,
  pane,
  name,
  isLinked,
  actions,
  applyUpdates,
  notify,
}: {
  api: GridApi<Item>;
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
        <PaneToolbar api={api} pane={pane} name={name} isLinked={isLinked} notify={notify} />
        <FilterChips api={api} pane={pane} />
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
