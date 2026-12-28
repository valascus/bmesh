/**
 * `<DataGrid>`: `<BMesh api>` with the parts of this package wired together. It adds no control and no
 * word of its own, keeps no state and subscribes to nothing: each part listens for itself, so only that
 * part renders, and a part that is `false` is not mounted.
 */
import {
  resolveRowActionState,
  type ActionsColumnDef,
  type BulkAction,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import {
  BMesh,
  BMeshToolbar,
  useConfirmDialogState,
  useContextMenuState,
  useGridAnnouncer,
  useSelectionBanner,
  type BMeshProps,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
  type ConfirmDialogState,
  type ConfirmRequest,
  type GridToolbarContext,
  type RequestBulkConfirm,
  type SelectionBannerContext,
} from "@bmesh/react";
import {
  isValidElement,
  useLayoutEffect,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { BMeshBulkToolbar } from "./bulk-toolbar";
import { BMeshColumnFilterControl } from "./column-filter-control";
import { BMeshColumnHeaderControls } from "./column-header-controls";
import { BMeshConfirmDialog } from "./confirm-dialog";
import { BMeshContextMenu, type BMeshContextMenuProps } from "./context-menu";
import { DefaultFilterChipBar } from "./filter-chip-bar";
import { BMeshSelectAllBanner } from "./select-all-banner";

/**
 * A part of `<DataGrid>`: left out it is the one of this package, `false` takes it away, and an element
 * or a render function takes its place.
 */
export type DataGridPart<Context> = false | ReactElement | ((context: Context) => ReactNode);

export type DataGridProps<TRow> = Omit<
  Extract<BMeshProps<TRow>, { api: GridApi<TRow> }>,
  "toolbar" | "requestConfirm"
> & {
  /** The actions of the context menu. Default: those of the actions column. */
  rowActions?: readonly RowAction<TRow>[];
  /** The actions of the bulk bar, which shows while rows are selected. */
  bulkActions?: readonly BulkAction<TRow>[];
  /**
   * Asks before an action with `requiresConfirm`, in the place of the dialog: of a row (with `rowId`)
   * and of the selection (with `selection`, which says how many rows).
   */
  requestConfirm?: RequestBulkConfirm;
  /**
   * The filter chips and the bulk bar, above the grid. A render function draws the content of the
   * toolbar; an element takes the place of all of it, and then it is the element that runs bulk actions.
   */
  toolbar?: DataGridPart<GridToolbarContext<TRow>>;
  /** The menu in each column header. Also `renderColumnHeaderControls`. */
  headerMenu?: DataGridPart<ColumnHeaderSlotContext<TRow>>;
  /** The filter button and popover in each column header. Also `renderColumnFilterControl`. */
  filterPopover?: DataGridPart<ColumnFilterSlotContext<TRow>>;
  selectAllBanner?: DataGridPart<SelectionBannerContext>;
  /** The menu of a right click or Shift+F10 on a row. An element wires its own `useContextMenuState`. */
  contextMenu?: DataGridPart<BMeshContextMenuProps<TRow>>;
  /** Without a dialog (`false` or an element) actions that must ask do not run, unless `requestConfirm`. */
  confirmDialog?: DataGridPart<ConfirmDialogState>;
  /**
   * What says that a bulk action was done. Default: the live region of the grid, or the `announcer`
   * option. A function draws a region of the app's own from the latest message.
   */
  liveRegion?: DataGridPart<string>;
};

const headerMenuControls = <TRow,>(context: ColumnHeaderSlotContext<TRow>): ReactNode => (
  <BMeshColumnHeaderControls context={context} />
);
const filterControl = <TRow,>(context: ColumnFilterSlotContext<TRow>): ReactNode => (
  <BMeshColumnFilterControl context={context} />
);
const filterChips = <TRow,>(context: GridToolbarContext<TRow>): ReactNode => (
  <DefaultFilterChipBar context={context} />
);
const bulkBar = <TRow,>(context: GridToolbarContext<TRow>): ReactNode => (
  <BMeshBulkToolbar context={context} />
);

/** The slot of `<BMesh>` for a part that is drawn in each header cell. */
const slotOf = <Context,>(
  part: DataGridPart<Context> | undefined,
  fallback: (context: Context) => ReactNode,
): ((context: Context) => ReactNode) | undefined => {
  if (part === false) return undefined;
  if (part === undefined) return fallback;
  return typeof part === "function" ? part : () => part;
};

const actionsOfColumns = <TRow,>(api: GridApi<TRow>): readonly RowAction<TRow>[] => {
  const byId = new Map<string, RowAction<TRow>>();
  for (const column of api.getNormalizedColumns()) {
    // Of the adapter's columns, or added by the page.
    const own = column.kind === "schema" ? column.column : column.overlay;
    for (const action of (own as Partial<ActionsColumnDef<TRow>>).actions ?? []) {
      byId.set(action.id, action);
    }
  }
  return [...byId.values()];
};

const hasVisibleAction = <TRow,>(
  api: GridApi<TRow>,
  rowId: string,
  actions: readonly RowAction<TRow>[],
): boolean => {
  const row = api.getRow(rowId);
  if (row === undefined) return false;
  const context = { gridApi: api, refresh: () => void api.refresh(), closeMenu: () => {} };
  return actions.some((action) => resolveRowActionState(action, row, context).visible);
};

const ContextMenuPart = <TRow,>({
  api,
  rowActions,
  requestConfirm,
  render,
}: {
  api: GridApi<TRow>;
  rowActions: readonly RowAction<TRow>[] | undefined;
  requestConfirm: RequestBulkConfirm | undefined;
  render: ((props: BMeshContextMenuProps<TRow>) => ReactNode) | undefined;
}) => {
  // Reads the api when the menu opens: compiled, it would keep the actions of the first columns.
  "use no memo";
  const resolveRowActions = (): readonly RowAction<TRow>[] => rowActions ?? actionsOfColumns(api);
  const { menu, close } = useContextMenuState(
    api,
    // A menu of the app's own may offer what is no action of a row.
    render
      ? {}
      : {
          offers: (rowId, target) =>
            target === "group" || hasVisibleAction(api, rowId, resolveRowActions()),
        },
  );
  if (!menu) return null;
  const props: BMeshContextMenuProps<TRow> = {
    api,
    menu,
    close,
    resolveRowActions,
    ...(requestConfirm ? { requestConfirm } : {}),
  };
  return render ? render(props) : <BMeshContextMenu {...props} />;
};

/** The state of the dialog, which only this part renders. `bind` gets the way to ask it. */
const ConfirmPart = <TRow,>({
  api,
  bind,
  render,
}: {
  api: GridApi<TRow>;
  bind: RefObject<RequestBulkConfirm | undefined>;
  render: ((state: ConfirmDialogState) => ReactNode) | undefined;
}) => {
  const state = useConfirmDialogState(api);
  useLayoutEffect(() => {
    bind.current = state.request;
  });
  return render ? render(state) : <BMeshConfirmDialog state={state} />;
};

const BannerPart = <TRow,>({
  api,
  render,
}: {
  api: GridApi<TRow>;
  render: ((context: SelectionBannerContext) => ReactNode) | undefined;
}) => {
  const context = useSelectionBanner(api);
  return render ? render(context) : <BMeshSelectAllBanner context={context} />;
};

const RegionPart = ({
  render,
  bind,
}: {
  render: (message: string) => ReactNode;
  bind: RefObject<((message: string) => void) | undefined>;
}) => {
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    bind.current = setMessage;
  });
  return render(message);
};

const ToolbarPart = <TRow,>({
  api,
  bulkActions,
  requestConfirm,
  content,
  announce,
}: {
  api: GridApi<TRow>;
  bulkActions: readonly BulkAction<TRow>[] | undefined;
  requestConfirm: RequestBulkConfirm | undefined;
  content: ((context: GridToolbarContext<TRow>) => ReactNode) | undefined;
  /** `false`: say nothing. Left out: the grid's own live region. */
  announce: false | ((message: string) => void) | undefined;
}) => {
  const ofGrid = useGridAnnouncer();
  return (
    <BMeshToolbar<TRow>
      api={api}
      {...(bulkActions ? { bulkActions } : {})}
      {...(requestConfirm ? { requestConfirm } : {})}
      {...(announce === false ? {} : { onAnnounce: announce ?? ofGrid })}
      renderStart={content ?? filterChips<TRow>}
      {...(content ? {} : { renderEnd: bulkBar<TRow> })}
    />
  );
};

/** A part that is an element stands for itself; `false` is nothing. */
const elementOf = <Context,>(part: DataGridPart<Context> | undefined): ReactElement | undefined =>
  isValidElement(part) ? part : undefined;

const functionOf = <Context,>(
  part: DataGridPart<Context> | undefined,
): ((context: Context) => ReactNode) | undefined => (typeof part === "function" ? part : undefined);

/** `<BMesh api>` with the toolbar, menus, banner, confirm dialog and live region of this package. */
export const DataGrid = <TRow,>({
  api,
  rowActions,
  bulkActions,
  requestConfirm,
  toolbar,
  headerMenu,
  filterPopover,
  selectAllBanner,
  contextMenu,
  confirmDialog,
  liveRegion,
  renderColumnHeaderControls,
  renderColumnFilterControl,
  ...rest
}: DataGridProps<TRow>): ReactElement => {
  // Refs that the parts fill: a stable function for the rows, and no state up here.
  const [bound] = useState(() => ({
    confirm: { current: undefined } as RefObject<RequestBulkConfirm | undefined>,
    announce: { current: undefined } as RefObject<((message: string) => void) | undefined>,
  }));
  const [askDialog] = useState(
    () =>
      (request: ConfirmRequest): Promise<boolean> =>
        bound.confirm.current?.(request) ?? Promise.resolve(false),
  );
  const [announceApp] = useState(() => (message: string) => bound.announce.current?.(message));
  const hasDialog = !requestConfirm && confirmDialog !== false && !elementOf(confirmDialog);
  const ask = requestConfirm ?? (hasDialog ? askDialog : undefined);

  const headerSlot = slotOf(headerMenu ?? renderColumnHeaderControls, headerMenuControls<TRow>);
  const filterSlot = slotOf(filterPopover ?? renderColumnFilterControl, filterControl<TRow>);
  const region = functionOf(liveRegion);
  const bar =
    toolbar === false
      ? null
      : (elementOf(toolbar) ?? (
          <ToolbarPart<TRow>
            api={api}
            bulkActions={bulkActions}
            requestConfirm={ask}
            content={functionOf(toolbar)}
            announce={liveRegion === undefined ? undefined : region ? announceApp : false}
          />
        ));
  const banner =
    selectAllBanner === false
      ? null
      : (elementOf(selectAllBanner) ?? (
          <BannerPart<TRow> api={api} render={functionOf(selectAllBanner)} />
        ));
  const live = region ? (
    <RegionPart render={region} bind={bound.announce} />
  ) : (
    elementOf(liveRegion)
  );

  return (
    <>
      <BMesh
        {...rest}
        api={api}
        {...(ask ? { requestConfirm: ask } : {})}
        {...(headerSlot ? { renderColumnHeaderControls: headerSlot } : {})}
        {...(filterSlot ? { renderColumnFilterControl: filterSlot } : {})}
        {...(bar || banner || live
          ? {
              toolbar: (
                <>
                  {bar}
                  {banner}
                  {live}
                </>
              ),
            }
          : {})}
      />
      {hasDialog ? (
        <ConfirmPart<TRow> api={api} bind={bound.confirm} render={functionOf(confirmDialog)} />
      ) : null}
      {contextMenu === false
        ? null
        : (elementOf(contextMenu) ?? (
            <ContextMenuPart<TRow>
              api={api}
              rowActions={rowActions}
              requestConfirm={ask}
              render={functionOf(contextMenu)}
            />
          ))}
    </>
  );
};
