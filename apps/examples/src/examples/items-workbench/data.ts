import { splitMoney } from "@bmesh/core";

/** The three grids of the page. "standard" has the rows of both sides. */
export type PaneKind = "standard" | "bank" | "ledger";
export const PANES = ["standard", "bank", "ledger"] as const satisfies readonly PaneKind[];

export type ItemStatus = "outstanding" | "case" | "matched" | "exempted" | "excluded";
export type Currency = "GBP" | "EUR" | "USD" | "JPY";

export interface Item {
  readonly id: string;
  readonly side: "Bank" | "Ledger";
  readonly status: ItemStatus;
  readonly notes: number;
  readonly noteText: string;
  /** Dates are days: `yyyy-mm-dd`. */
  readonly transactionDate: string;
  readonly valueDate: string;
  readonly createdOn: string;
  readonly description: string;
  readonly reference: string;
  /** A decimal string with the decimals of its currency: money never passes through a float. */
  readonly amount: string;
  readonly currency: Currency;
  readonly account: string;
  readonly itemType: string;
  readonly matchingRule: string | null;
  readonly matchedBy: string | null;
  readonly caseId: string | null;
  readonly childCount: number;
  readonly locked: boolean;
  // Of the bank only.
  readonly counterparty?: string;
  readonly bankReference?: string | null;
  // Of the ledger only.
  readonly glCode?: string;
  readonly period?: string;
  readonly journal?: string;
}

export const getItemId = (item: Item): string => item.id;

const COMPANIES = [
  "Harlow and Finch Ltd",
  "Brightwater Shipping",
  "Calder Valley Foods Limited (client money account)",
  "Osprey Tooling GmbH",
  "Meridian Freight Services International Holdings B.V.",
  "Quarry Lane Interiors",
  "Larkfield Dental Group",
  "Quayside Lettings",
  "Northmoor Agricultural Co-operative Society Limited",
  "Pellow Marine",
  "Astley Print Works",
  "Kestrel Payroll Bureau",
];
const KINDS = [
  "Faster payment",
  "BACS credit",
  "Direct debit",
  "Card settlement",
  "Bank charge",
  "Interest",
  "Transfer",
];
export const ACCOUNTS = [
  "Operating 01",
  "Operating 02",
  "Client money 01",
  "Settlement",
  "Suspense",
];
export const ITEM_TYPES = ["Payment", "Receipt", "Fee", "Adjustment"];
const RULES = ["Reference and amount", "Amount and date", "Many to one, reference"];
/** Roles, not names: the fixtures hold no person. */
const MATCHERS = [
  "Auto match",
  "Reviewer A",
  "Reviewer B",
  "Auto match",
  "Auto match",
];
const NOTES = [
  "Counterparty sent the amount net of charges. The difference is posted to the fees account.",
  "Returned by the receiving bank: account closed. Raised with the client on the same day.",
  "Part of a batch. The batch total agrees with the statement line.",
];
const SIDES = [
  { id: "bank", name: "Bank" },
  { id: "ledger", name: "Ledger" },
] as const;

const SCALE: Readonly<Record<Currency, number>> = { GBP: 2, EUR: 2, USD: 2, JPY: 0 };
export const CURRENCIES = Object.keys(SCALE) as readonly Currency[];
/** The side that every item of a list has. */
export const SIDE_OF = { standard: undefined, bank: "Bank", ledger: "Ledger" } as const;

/** What a new item begins with. Until it is created a value may be missing, which no `Item` can say. */
export const emptyItem = (side: Item["side"] | undefined): Item => {
  const nothing = {
    transactionDate: null,
    valueDate: null,
    createdOn: null,
    description: null,
    reference: null,
    amount: null,
    currency: null,
    account: null,
    itemType: null,
    matchingRule: null,
    matchedBy: null,
    caseId: null,
  };
  return {
    ...(nothing as unknown as Item),
    id: "",
    side: side ?? (null as unknown as Item["side"]),
    status: "outstanding",
    notes: 0,
    noteText: "",
    childCount: 0,
    locked: false,
  };
};

/** The generator of the prototype, so that the same seed gives the same rows. */
const createRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 1_831_565_813) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** Minor units as the decimal string of a currency. */
const decimal = (minor: number, scale: number): string => {
  const digits = String(Math.abs(minor)).padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return minor < 0 ? `-${text}` : text;
};

export const SEED = 20261218;

/** `pairs` payments, most of them on both sides of the account. */
export const makeItems = (
  pairs = 2_400,
): { readonly bank: readonly Item[]; readonly ledger: readonly Item[] } => {
  const random = createRandom(SEED);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const items: Record<"bank" | "ledger", Item[]> = { bank: [], ledger: [] };
  // The order of the calls of `random` is the fixture: do not move them.
  for (let i = 0; i < pairs; i += 1) {
    const c = random();
    const currency: Currency = c < 0.72 ? "GBP" : c < 0.88 ? "EUR" : c < 0.96 ? "USD" : "JPY";
    const scale = SCALE[currency];
    // Minor units. Yen has none, and a hundred times the amount.
    const drawn = Math.round((random() * 180_000 - 60_000) * 100);
    const minor = i % 97 === 11 ? 0 : drawn;
    const month = 10 + Math.floor(random() * 3);
    const day = 1 + Math.floor(random() * 28);
    const dayOf = (value: number): string => `2026-${month}-${twoDigits(Math.min(28, value))}`;
    const valueDate = dayOf(day + Math.floor(random() * 3));
    const company = pick(COMPANIES);
    const kind = pick(KINDS);
    const s = random();
    const status: ItemStatus =
      s < 0.56
        ? "matched"
        : s < 0.9
          ? "outstanding"
          : s < 0.94
            ? "case"
            : s < 0.97
              ? "exempted"
              : "excluded";
    const matcher = pick(MATCHERS);
    const rule = pick(RULES);
    const account = pick(ACCOUNTS);
    const itemType = pick(ITEM_TYPES);
    const notes = random() < 0.12 ? 1 + Math.floor(random() * 3) : 0;
    const childCount =
      status === "outstanding" && random() < 0.06 ? 2 + Math.floor(random() * 3) : 0;
    const only =
      status === "outstanding" && random() < 0.35 ? (random() < 0.5 ? "bank" : "ledger") : null;
    /** Outstanding on both sides because the ledger has another amount. */
    const differs = status === "outstanding" && only === null && random() < 0.2;
    for (const { id, name } of SIDES) {
      if (only !== null && only !== id) continue;
      const own = differs && id === "ledger" ? minor + (currency === "JPY" ? 50 : 1_250) : minor;
      items[id].push({
        id: `${id}-${i}`,
        side: name,
        status,
        notes,
        noteText: notes > 0 ? pick(NOTES) : "",
        transactionDate: dayOf(day),
        valueDate,
        createdOn: dayOf(day + 1),
        description: `${kind} ${company}`,
        reference: `TX-${String(100_000 + i * 37).slice(-6)}`,
        amount: decimal(own, scale),
        currency,
        account,
        itemType,
        matchingRule: status === "matched" ? rule : null,
        matchedBy: status === "matched" ? matcher : null,
        caseId: status === "case" ? `CASE-${1_200 + (i % 300)}` : null,
        childCount,
        locked: status === "matched",
        ...(id === "bank"
          ? {
              counterparty: company,
              bankReference: i % 23 === 4 ? null : `FP${String(88_000_000 + i * 911).slice(-8)}`,
            }
          : {
              glCode: String(1_000 + (i % 7) * 110),
              period: `2026-${month}`,
              journal: `JNL-${String(4_000 + Math.floor(i / 6))}`,
            }),
      });
    }
  }
  return items;
};

/** The lines of a split item. They add up to it: the last one has the remainder. */
export const linesOf = (parent: Item): readonly Item[] => {
  const split = splitMoney(parent.amount, parent.childCount, { scale: SCALE[parent.currency] });
  if (!split.ok) throw new Error(split.error.message);
  return split.value.map((amount, i) => ({
    ...parent,
    id: `${parent.id}.${i + 1}`,
    reference: `${parent.reference}/${i + 1}`,
    description: `Line ${i + 1} of ${parent.childCount}`,
    amount,
    childCount: 0,
    notes: 0,
    noteText: "",
  }));
};
