/**
 * Shared, deterministic synthetic data for the bmesh vs other-grid benchmark harness.
 *
 * Rows are generated on demand from their index (no materialised dataset), so a "1M row" source
 * costs nothing until a page is asked for. Both grids are fed the same rows and the same 32
 * columns; the fake sources answer with zero latency (a resolved promise).
 *
 * The sort/filter semantics are deliberately synthetic index transforms (filter = even rows,
 * sort desc = reversed). The benchmark measures the grid, not a query engine.
 */

export const STATUS_VALUES = ["open", "matched", "pending", "closed"] as const;

export interface PerfRow {
  id: string;
  account: string;
  amount: number;
  qty: number;
  status: (typeof STATUS_VALUES)[number];
  [extra: `c${number}`]: string | number;
}

export const EXTRA_COLUMN_COUNT = 27;
/** id, account, amount, qty, status + c05..c31 = 32 columns. */
export const EXTRA_COLUMN_IDS: readonly `c${number}`[] = Array.from(
  { length: EXTRA_COLUMN_COUNT },
  (_, i) => `c${String(i + 5).padStart(2, "0")}` as `c${number}`,
);
export const ALL_COLUMN_IDS: readonly string[] = [
  "id",
  "account",
  "amount",
  "qty",
  "status",
  ...EXTRA_COLUMN_IDS,
];

export const accountKey = (groupIndex: number): string =>
  `ACC-${String(groupIndex).padStart(5, "0")}`;

export const makeRow = (index: number, groupIndex = index % 10_000): PerfRow => {
  const row: PerfRow = {
    id: `r${index}`,
    account: accountKey(groupIndex),
    amount: ((index * 7919) % 1_000_000) / 100,
    qty: index % 997,
    status: STATUS_VALUES[index % 4]!,
  };
  for (let c = 0; c < EXTRA_COLUMN_IDS.length; c += 1) {
    const key = EXTRA_COLUMN_IDS[c]!;
    row[key] = c % 2 === 0 ? `t${(index * 31 + c * 17) % 100_000}` : (index * (c + 3)) % 100_000;
  }
  return row;
};

export const makeGroupRow = (groupIndex: number, rowIndex: number, rowsPerGroup: number): PerfRow =>
  makeRow(groupIndex * rowsPerGroup + rowIndex, groupIndex);

/**
 * Synthetic view transform: `filtered` keeps even source rows, `descending` reverses the view.
 * Returns the source index of view position `k`, and the view length.
 */
export const viewLength = (rowCount: number, filtered: boolean): number =>
  filtered ? Math.ceil(rowCount / 2) : rowCount;

export const sourceIndexAt = (
  k: number,
  rowCount: number,
  filtered: boolean,
  descending: boolean,
): number => {
  const length = viewLength(rowCount, filtered);
  const position = descending ? length - 1 - k : k;
  return filtered ? position * 2 : position;
};

/** Resolves on a microtask — the "zero latency" fake network. */
export const zeroLatency = <T>(value: T): Promise<T> => Promise.resolve(value);
