/**
 * The accounts of the December 2026 close: the prototype's generator (seed 20261231, 28 rows)
 * and one hand-written row for each edge case (R-PRO-47). Money is a decimal string (INV-10).
 */
import type { MatchCounts, MatchPosition, SignOffState } from "@bmesh/finance";

export type CloseStatus = "open" | "underReview" | "approved" | "closed";
export type Currency = "GBP" | "EUR" | "USD" | "JPY";

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly gl: string;
  readonly currency: Currency;
  readonly position: MatchPosition;
  /** `null` until the figures of the period end are there. */
  readonly match: MatchCounts | null;
  readonly balance: string | null;
  readonly unexplained: string | null;
  readonly status: CloseStatus;
  /** `null`: no sign-off workflow. */
  readonly signOff: SignOffState | null;
  readonly due: string | null;
}

const APPROVERS = ["Reviewer", "Approver", "Financial controller"];

const ACCOUNTS: readonly (readonly [string, string])[] = [
  ["Barclays operating GBP", "1000 Cash at bank"],
  ["HSBC client money GBP", "1010 Client money"],
  ["Lloyds payroll GBP", "1020 Payroll account"],
  ["Santander EUR collections", "1030 EUR collections"],
  ["Citi USD settlement", "1040 USD settlement"],
  ["Stripe card settlements", "1100 Card receivables"],
  ["Adyen card settlements", "1101 Card receivables"],
  ["PayPal wallet", "1110 Wallet balances"],
  ["Intercompany UK to IE", "1500 Intercompany"],
  ["Suspense", "1900 Suspense"],
  ["Accrued fees", "2200 Accruals"],
  ["VAT control", "2300 VAT"],
  ["Safeguarding account EUR", "1015 Safeguarding"],
  ["Safeguarding account GBP", "1016 Safeguarding"],
  ["MUFG JPY operating", "1050 JPY operating"],
  ["FX clearing", "1600 FX clearing"],
  ["Merchant float", "1120 Merchant float"],
  ["Chargebacks", "1130 Chargebacks"],
  ["Interest receivable", "1200 Interest"],
  ["Bank charges", "6100 Bank charges"],
  ["Revolut business EUR", "1035 EUR operating"],
  ["Wise multi-currency", "1060 Multi-currency"],
  ["Direct debits collected", "1140 Direct debits"],
  ["Refunds payable", "2100 Refunds"],
  ["Prepaid card float", "1150 Prepaid float"],
  ["Rolling reserve", "1160 Reserves"],
  ["Loan account", "2500 Borrowings"],
  ["Dividends payable", "2600 Dividends"],
];

/** mulberry32: the same numbers on every machine. */
const random = (seed: number) => {
  let state = seed;
  return (): number => {
    state |= 0;
    state = (state + 1831565813) | 0;
    let a = Math.imul(state ^ (state >>> 15), 1 | state);
    a = (a + Math.imul(a ^ (a >>> 7), 61 | a)) ^ a;
    return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
  };
};

/** JPY has no minor unit. The generated figures are made as numbers and leave here as text. */
const amount = (value: number, currency: Currency): string =>
  value.toFixed(currency === "JPY" ? 0 : 2);

const currencyOf = (name: string): Currency =>
  name.includes("EUR")
    ? "EUR"
    : name.includes("USD")
      ? "USD"
      : name.includes("JPY")
        ? "JPY"
        : "GBP";

const generate = (): Account[] => {
  const next = random(20261231);
  return ACCOUNTS.map(([name, gl], index) => {
    const currency = currencyOf(name);
    const total = index === 9 ? 0 : index === 4 ? 4000 : Math.floor(40 + next() * 4000);
    let auto = Math.floor(total * (0.55 + next() * 0.4));
    let manual = Math.floor((total - auto) * next() * 0.7);
    let tagged = Math.floor((total - auto - manual) * next() * 0.6);
    if (index === 2) [auto, manual, tagged] = [total - 12, 12, 0];
    if (index === 4) [auto, manual, tagged] = [3980, 18, 0];
    const ready = index !== 7 && index !== 15 && index !== 22;
    const position: MatchPosition = ready
      ? "ready"
      : index === 7
        ? "preparing"
        : index === 15
          ? "failed"
          : "noCheckpoint";
    const scale = currency === "JPY" ? 150 : 1;
    const balance = ready ? amount((next() * 4e6 - 3e5) * scale, currency) : null;
    const unexplained = ready
      ? next() < 0.6
        ? amount(0, currency)
        : amount((next() * 2400 - 1200) * scale, currency)
      : null;
    const steps = index === 11 ? 0 : index % 3 === 0 ? 3 : 2;
    const workflow = steps > 0;
    let done = workflow ? Math.floor(next() * (steps + 1)) : 0;
    if (!ready) done = 0;
    if (index === 2 || index === 4) done = steps;
    const returned = workflow && index === 13;
    if (returned) done = 0;
    const prepared = workflow && !returned && ready && (done > 0 || next() < 0.5);
    const complete = workflow && done === steps;
    const status: CloseStatus =
      complete && index % 4 === 0
        ? "closed"
        : complete
          ? "approved"
          : prepared
            ? "underReview"
            : "open";
    const day = String(3 + (index % 9)).padStart(2, "0");
    return {
      id: `rec-${index}`,
      name,
      gl,
      currency,
      position,
      match: ready ? { auto, manual, tagged, total } : null,
      balance,
      unexplained,
      status,
      signOff: workflow
        ? {
            count: steps,
            done,
            returned,
            prepared,
            complete,
            next: complete ? null : prepared ? (APPROVERS[done] ?? null) : "Preparer",
          }
        : null,
      due: complete || !workflow ? null : index % 5 === 1 ? "2026-12-15" : `2027-01-${day}`,
    };
  });
};

const ready = {
  currency: "GBP",
  position: "ready",
  match: { auto: 180, manual: 10, tagged: 4, total: 200 },
  balance: "1250.50",
  unexplained: "-12.40",
  status: "underReview",
  signOff: { count: 2, done: 1, prepared: true, next: "Approver" },
  due: "2027-01-08",
} as const satisfies Omit<Account, "id" | "name" | "gl">;

const noFigures = {
  ...ready,
  match: null,
  balance: null,
  unexplained: null,
  status: "open",
  signOff: { count: 2, done: 0, prepared: false, next: "Preparer" },
} as const satisfies Omit<Account, "id" | "name" | "gl">;

const complete = {
  ...ready,
  signOff: { count: 2, done: 2, prepared: true, complete: true },
  due: null,
} as const;

/** One row for each case of the prototype's table, and "Not prepared", which it never showed. */
export const edgeRows: readonly Account[] = (
  [
    ["empty", "No items", { ...ready, match: { auto: 0, manual: 0, tagged: 0, total: 0 } }],
    [
      "full",
      "Fully matched",
      { ...complete, status: "approved", match: { auto: 188, manual: 12, tagged: 0, total: 200 } },
    ],
    // 99.5%: below the generated row of 99.95%, which the floored words cannot tell apart.
    [
      "almost",
      "Almost matched",
      { ...ready, match: { auto: 189, manual: 10, tagged: 0, total: 200 } },
    ],
    ["preparing", "Preparing", { ...noFigures, position: "preparing" }],
    ["failed", "Failed", { ...noFigures, position: "failed" }],
    ["no-checkpoint", "No checkpoint", { ...noFigures, position: "noCheckpoint" }],
    ["missing", "Not prepared", { ...noFigures, position: "missing" }],
    ["no-workflow", "No workflow", { ...ready, status: "open", signOff: null, due: null }],
    [
      "returned",
      "Returned",
      {
        ...ready,
        status: "open",
        signOff: { count: 3, done: 0, prepared: false, returned: true, next: "Preparer" },
      },
    ],
    [
      "overdue",
      "Overdue",
      {
        ...noFigures,
        position: "ready",
        match: ready.match,
        balance: "0.00",
        unexplained: "0.00",
        due: "2026-12-15",
      },
    ],
    ["closed", "Closed", { ...complete, status: "closed" }],
    [
      "approved",
      "Approved",
      { ...complete, status: "approved", currency: "JPY", balance: "1500000", unexplained: "0" },
    ],
  ] as const
).map(([key, label, row]) => ({
  id: `case-${key}`,
  name: `Case: ${label}`,
  gl: "9999 Test cases",
  ...row,
}));

export const closeRows: readonly Account[] = [...generate(), ...edgeRows];
