import { useFocusToGrid } from "@bmesh/base-ui";
import { formatMoney, parseDecimal, sumByDimension, type GridApi } from "@bmesh/core";
import {
  createDraftStore,
  type CellEditorSpec,
  type CreateOutcome,
  type DraftSession,
  type DraftStore,
  type EditChannel,
  type EditSession,
} from "@bmesh/editing";
import { useRef, useState, useSyncExternalStore } from "react";
import { CellEditing, DraftBand, useCellEditing, useDraftSession } from "@bmesh/editing/react";
import "@bmesh/editing/styles.css";
import { schemaOf } from "./columns";
import {
  ACCOUNTS,
  CURRENCIES,
  emptyItem,
  ITEM_TYPES,
  SIDE_OF,
  type Item,
  type PaneKind,
} from "./data";
import type { ItemsServer } from "./server";

const optionsOf = (values: readonly string[]) => values.map((value) => ({ value, label: value }));
const TEXT: CellEditorSpec<Item> = { maxLength: 120 };
/** How the cells and the new items are typed. Money has the decimals of the currency of its row. */
const EDITORS: Readonly<Record<string, CellEditorSpec<Item>>> = {
  description: TEXT,
  reference: TEXT,
  counterparty: TEXT,
  bankReference: TEXT,
  journal: TEXT,
  amount: { currency: (item) => item.currency, required: true },
  side: { kind: "select", options: optionsOf(["Bank", "Ledger"]) },
  currency: { kind: "select", options: optionsOf(CURRENCIES) },
  account: { kind: "select", options: optionsOf(ACCOUNTS) },
  itemType: { kind: "select", options: optionsOf(ITEM_TYPES) },
};

/** An item dated before this is a mistake. */
const YEARS = 4;
const validate = (item: Item): Readonly<Record<string, string>> => {
  const oldest = new Date();
  oldest.setFullYear(oldest.getFullYear() - YEARS);
  return item.transactionDate && item.transactionDate < oldest.toISOString().slice(0, 10)
    ? { transactionDate: `Cannot be older than ${YEARS} years` }
    : {};
};
/** What the user types into the new items of a list. It outlives the grid. */
export const createDrafts = (pane: PaneKind): DraftStore<Item> =>
  createDraftStore<Item>({ empty: () => emptyItem(SIDE_OF[pane]), validate });

const interaction = {
  rowName: (item: Item) => item.reference || "item without a reference",
  isRowLocked: (item: Item) => item.locked,
};

export interface Editing {
  readonly cells: EditSession<Item>;
  readonly drafts: DraftSession<Item>;
}
/** Saving cells and creating items in one list (R-PRO-05 to R-PRO-09, R-PRO-15 to R-PRO-17). */
export const useEditing = (
  api: GridApi<Item>,
  channel: EditChannel<Item>,
  source: DraftStore<Item>,
  server: ItemsServer,
): Editing => ({
  cells: useCellEditing<Item>({
    api,
    channel,
    onCellEdit: server.edit,
    editors: EDITORS,
    ...interaction,
  }),
  drafts: useDraftSession<Item>({ api, source, onCreate: server.create, editors: EDITORS }),
});

export const EditingOverlay = ({ cells, drafts }: Editing) => (
  <>
    <CellEditing<Item> session={cells} />
    <DraftBand<Item> session={drafts} />
  </>
);

const items = (count: number): string =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? "item" : "items"}`;
const describe = (outcome: CreateOutcome): string => {
  switch (outcome.status) {
    case "invalid":
      return `${outcome.invalidCount} new ${outcome.invalidCount === 1 ? "item needs" : "items need"} fixing before ${outcome.invalidCount === 1 ? "it" : "they"} can be created`;
    case "created":
    case "partial": {
      const { hiddenByQuery: hidden = 0 } = outcome;
      const failed = outcome.status === "partial" ? `. ${items(outcome.failed)} could not be` : "";
      const unseen =
        hidden === 0
          ? ""
          : `. ${hidden} ${hidden === 1 ? "is" : "are"} hidden by the search or filters`;
      return `${items(outcome.createdIds.length)} created${failed}${unseen}`;
    }
    case "error":
      return `Nothing was created: ${outcome.error.message}`;
    default:
      return "";
  }
};

/** The amounts of the new items, for each currency; an amount that is not finished does not count. */
const totalOf = (source: DraftStore<Item>): string => {
  const rows = source.list().map(({ row }) => row);
  const sums = sumByDimension(
    rows.filter(({ amount, currency }) => amount && currency && parseDecimal(amount).ok),
    { value: ({ amount }) => amount, by: ({ currency }) => currency },
  );
  return sums
    .map(({ dimension, value }) => `${dimension} ${formatMoney(value, { currency: dimension! })}`)
    .join(", ");
};

/** What stands above a list while items are being created: how many, their sum, Discard and Create. */
export const NewItems = ({
  api,
  session,
  pane,
  name,
  notify,
}: {
  api: GridApi<Item>;
  session: DraftSession<Item>;
  pane: PaneKind;
  name: string;
  notify: (message: string) => void;
}) => {
  const { source } = session;
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const filled = useSyncExternalStore(
    source.subscribe,
    () => source.list().filter(({ id }) => !session.isEmpty(id)).length,
  );
  const total = useSyncExternalStore(source.subscribe, () => totalOf(source));
  const [isAsking, setIsAsking] = useState(false);
  const isBack = useRef(false);
  const toGrid = useFocusToGrid(api);
  const count = view.draftIds.length;
  if (count === 0) return null;
  const shown = view.forcedColumns.map(
    (id) => schemaOf(pane).find((column) => column.id === id)?.header ?? id,
  );
  // The question stays until they are gone: then the bar goes with the focus in it, and the grid gets that.
  const discard = (): void => void session.discard().then(() => setIsAsking(false));
  return (
    <div ref={toGrid} role="region" aria-label={`New ${name.toLowerCase()}`} className="iw-new">
      <span>
        <strong>
          {count} new {count === 1 ? "item" : "items"}, not created yet
          {total === "" ? "" : `. Total ${total}`}
        </strong>{" "}
        {filled === 0
          ? "Enter at least one item to create."
          : "Paste rows from a spreadsheet into any cell."}
        {shown.length === 0
          ? ""
          : ` ${shown.join(", ")} ${shown.length === 1 ? "is" : "are"} shown while you create items.`}
      </span>
      <span className="iw-spacer" />
      {isAsking ? (
        <span role="group" aria-label="Discard the new items">
          Discard {count} new {count === 1 ? "item" : "items"}?{" "}
          <button
            type="button"
            ref={(keep) => keep?.focus()}
            onClick={() => {
              isBack.current = true;
              setIsAsking(false);
            }}
          >
            Keep
          </button>{" "}
          <button type="button" onClick={discard}>
            Discard
          </button>
        </span>
      ) : (
        <button
          type="button"
          ref={(button) => {
            // "Keep" has gone: the focus returns to where it came from.
            if (isBack.current) button?.focus();
            isBack.current = false;
          }}
          disabled={view.isCreating}
          onClick={() => (filled === 0 ? discard() : setIsAsking(true))}
        >
          Discard
        </button>
      )}
      <button
        type="button"
        aria-disabled={filled === 0 || view.isCreating || undefined}
        aria-busy={view.isCreating || undefined}
        onClick={() => {
          if (filled === 0 || view.isCreating) return;
          void session.create().then((outcome) => {
            const said = describe(outcome);
            if (said !== "") notify(said);
          });
        }}
      >
        {filled > 1 ? `Create ${filled} items` : "Create item"}
      </button>
    </div>
  );
};
