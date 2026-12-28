/**
 * `<DataGrid>`: `<BMesh api>` with the parts of this package wired together. It adds no control and no
 * word of its own, keeps no state and subscribes to nothing: each part listens for itself, so only that
 * part renders, and a part that is `false` is not mounted.
 */
import { resolveRowActionState, type BulkAction, type GridApi, type RowAction } from "@bmesh/core";
import {
  actionsOf,
  BMesh,
  BMeshToolbar,
  SELECTION_COLUMN_ID,
  useConfirmDialogState,
  useContextMenuState,
  useGridAnnouncer,
  useGridSelector,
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
  useEffect,
  useLayoutEffect,
  useRef,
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
import { internalOf } from "./internal-api";

/**
 * A part of `<DataGrid>`: left out it is the one of this package, `false` takes it away, and a function of its
 * context draws another in its place.
 */
export type DataGridPart<Context> = false | ((context: Context) => ReactNode);

export type DataGridProps<TRow> = Omit<
  Extract<BMeshProps<TRow>, { api: GridApi<TRow> }>,
  "toolbar" | "requestConfirm" | "renderColumnHeaderControls" | "renderColumnFilterControl"
> & {
  /**
   * The actions of the context menu, when they are to differ from those of the actions column. Default: those
   * of the column.
   */
  rowActions?: readonly RowAction<TRow>[];
  /** The actions of the bulk bar, which shows while rows are selected. */
  bulkActions?: readonly BulkAction<TRow>[];
  /**
   * Asks before an action with `requiresConfirm`, in the place of the dialog: of a row (with `rowId`)
   * and of the selection (with `selection`, which says how many rows).
   */
  requestConfirm?: RequestBulkConfirm;
  /**
   * In the place of the filter chips and the bulk bar: the function draws the content of the toolbar.
   * `false` takes the toolbar away. The select-all banner stays.
   */
  toolbar?: DataGridPart<GridToolbarContext<TRow>>;
  /** In the place of the menu button of each column header. */
  headerMenu?: DataGridPart<ColumnHeaderSlotContext<TRow>>;
  /** In the place of the filter button and popover of each column header. */
  filterPopover?: DataGridPart<ColumnFilterSlotContext<TRow>>;
  /** In the place of the banner that offers to select all matching rows. */
  selectAllBanner?: DataGridPart<SelectionBannerContext>;
  /** In the place of the menu of a right click or Shift+F10 on a row. */
  contextMenu?: DataGridPart<BMeshContextMenuProps<TRow>>;
  /**
   * In the place of the confirm dialog: the function shows `state.pending` and calls `state.resolve`, or the
   * action never runs. With `false` actions that must ask do not run, unless there is a `requestConfirm`.
   */
  confirmDialog?: DataGridPart<ConfirmDialogState>;
  /**
   * In the place of what says that a bulk action was done, which is the live region of the grid or the
   * `announcer` option: the function draws a region of the app's own from the latest message.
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

/** A part that was not taken away: the app's function, or the one of this package. */
const partOf = <Context,>(
  part: DataGridPart<Context> | undefined,
  fallback: (context: Context) => ReactNode,
): ((context: Context) => ReactNode) | undefined =>
  part === false ? undefined : (part ?? fallback);

const actionsOfColumns = <TRow,>(api: GridApi<TRow>): readonly RowAction<TRow>[] => {
  const byId = new Map<string, RowAction<TRow>>();
  for (const column of api.getNormalizedColumns()) {
    for (const action of actionsOf(column) ?? []) byId.set(action.id, action);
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
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    // Emptied first: the same words again are no change of the region, and a change is what is read out.
    bind.current = (next) => {
      setMessage("");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMessage(next), 50);
    };
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return render(message);
};

/**
 * One line of one height for the bulk bar and the banner, so that a tick moves no row. A grid without bulk
 * actions and without the checkbox column has neither, and in a grid that selects nothing they never show:
 * there the line would be empty, or move the rows.
 */
const SelectionRoom = <TRow,>({
  api,
  hasBulkActions,
  children,
}: {
  api: GridApi<TRow>;
  hasBulkActions: boolean;
  children: ReactNode;
}) => {
  const hasCheckboxes = useGridSelector(api, ({ columns }) =>
    [columns.visibleStart, columns.visibleMain, columns.visibleEnd].some((zone) =>
      zone.some((column) => column.id === SELECTION_COLUMN_ID),
    ),
  );
  return !internalOf(api).selectAllMatching._isOff && (hasBulkActions || hasCheckboxes) ? (
    <div className="bmesh-selection-room">{children}</div>
  ) : null;
};

const ToolbarPart = <TRow,>({
  api,
  bulkActions,
  requestConfirm,
  content,
  banner,
  announce,
}: {
  api: GridApi<TRow>;
  bulkActions: readonly BulkAction<TRow>[] | undefined;
  requestConfirm: RequestBulkConfirm | undefined;
  content: ((context: GridToolbarContext<TRow>) => ReactNode) | undefined;
  banner: ReactElement | null;
  /** `false`: say nothing. Left out: the grid's own live region. */
  announce: false | ((message: string) => void) | undefined;
}) => {
  const ofGrid = useGridAnnouncer();
  // A content of the app's own has its own bulk bar, or none: then only the banner needs the room.
  const room = (context: GridToolbarContext<TRow>): ReactNode =>
    content && !banner ? null : (
      <SelectionRoom<TRow> api={api} hasBulkActions={bulkActions !== undefined}>
        {content ? null : <BMeshBulkToolbar context={context} />}
        {banner}
      </SelectionRoom>
    );
  return (
    <BMeshToolbar<TRow>
      api={api}
      {...(bulkActions ? { bulkActions } : {})}
      {...(requestConfirm ? { requestConfirm } : {})}
      {...(announce === false ? {} : { onAnnounce: announce ?? ofGrid })}
      renderStart={content ?? filterChips<TRow>}
      renderEnd={room}
    />
  );
};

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
  const hasDialog = !requestConfirm && confirmDialog !== false;
  const ask = requestConfirm ?? (hasDialog ? askDialog : undefined);

  const headerSlot = partOf(headerMenu, headerMenuControls<TRow>);
  const filterSlot = partOf(filterPopover, filterControl<TRow>);
  const banner =
    selectAllBanner === false ? null : <BannerPart<TRow> api={api} render={selectAllBanner} />;
  const bar =
    toolbar === false ? (
      banner && (
        <SelectionRoom<TRow> api={api} hasBulkActions={bulkActions !== undefined}>
          {banner}
        </SelectionRoom>
      )
    ) : (
      <ToolbarPart<TRow>
        api={api}
        bulkActions={bulkActions}
        requestConfirm={ask}
        content={toolbar}
        banner={banner}
        announce={liveRegion === undefined ? undefined : liveRegion ? announceApp : false}
      />
    );
  const live = liveRegion ? <RegionPart render={liveRegion} bind={bound.announce} /> : null;

  return (
    <>
      <BMesh
        {...rest}
        api={api}
        {...(ask ? { requestConfirm: ask } : {})}
        {...(headerSlot ? { renderColumnHeaderControls: headerSlot } : {})}
        {...(filterSlot ? { renderColumnFilterControl: filterSlot } : {})}
        {...(bar || live
          ? {
              toolbar: (
                <>
                  {bar}
                  {live}
                </>
              ),
            }
          : {})}
      />
      {hasDialog ? (
        <ConfirmPart<TRow>
          // Another kind of dialog is another one: a question that is open is a no.
          key={confirmDialog ? "own" : "ours"}
          api={api}
          bind={bound.confirm}
          render={confirmDialog || undefined}
        />
      ) : null}
      {contextMenu === false ? null : (
        <ContextMenuPart<TRow>
          api={api}
          rowActions={rowActions}
          requestConfirm={ask}
          render={contextMenu}
        />
      )}
    </>
  );
};
