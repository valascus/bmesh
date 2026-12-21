import type { FinanceClock } from "./clock";
import { todayIso } from "./clock";
import type { FinanceI18nOptions } from "./messages";
import { resolveFinanceMessage } from "./messages";

/** Where "overdue" comes from: the server flag wins; else `due < today`; else not overdue. */
export interface OverdueInput {
  /** The due date as `yyyy-mm-dd`, or `null`/`undefined` when nothing is due. */
  readonly due: string | null | undefined;
  /** A server-computed overdue flag. When present it is authoritative and the clock is not read. */
  readonly overdue?: boolean | undefined;
  /** "Today" as `yyyy-mm-dd`, already resolved in the business time zone. */
  readonly today?: string | undefined;
  /** Injected clock (R-NFR-10); used when `today` is absent. There is never a module-load date. */
  readonly clock?: FinanceClock | undefined;
}

export const isOverdue = (input: OverdueInput): boolean => {
  if (input.due == null || input.due === "") return false;
  if (input.overdue !== undefined) return input.overdue;
  const today = input.today ?? (input.clock ? todayIso(input.clock) : undefined);
  return today !== undefined && input.due < today;
};

/** `yyyy-mm-dd` (or an ISO datetime) to `dd/mm/yyyy`. Anything else is returned unchanged. */
export const formatDueDate = (iso: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
};

export interface DueOptions extends FinanceI18nOptions {
  /** Override the `dd/mm/yyyy` display of the date part. */
  readonly formatDate?: (iso: string) => string;
}

export type DueKind = "none" | "overdue" | "upcoming";

export interface ResolvedDue {
  readonly kind: DueKind;
  readonly overdue: boolean;
  /** The displayed text: `"Overdue · 15/12/2026"`, `"21/12/2026"`, or `"–"`. */
  readonly text: string;
  /** `"warning"` for an overdue date (colour plus the word, never colour alone); otherwise `undefined`. */
  readonly tone: "warning" | undefined;
  /** ISO date; `null` sorts last. */
  readonly sortValue: string | null;
  /** ISO date for the dates filter; `null` when nothing is due. */
  readonly filterValue: string | null;
  /** ISO date only (no "Overdue" word); `""` when nothing is due. */
  readonly exportValue: string;
  /** Same as `exportValue`. */
  readonly copyValue: string;
  /** The displayed text, so both "overdue" and "15/12" match; `""` when nothing is due. */
  readonly searchText: string;
}

/** The Due column's text and value roles (§8.18.3) as a pure function of the date and today. */
export const resolveDue = (input: OverdueInput, options: DueOptions = {}): ResolvedDue => {
  if (input.due == null || input.due === "") {
    return {
      kind: "none",
      overdue: false,
      text: resolveFinanceMessage("finance.due.none", options),
      tone: undefined,
      sortValue: null,
      filterValue: null,
      exportValue: "",
      copyValue: "",
      searchText: "",
    };
  }
  const due = input.due;
  const date = (options.formatDate ?? formatDueDate)(due);
  const overdue = isOverdue(input);
  const text = overdue ? resolveFinanceMessage("finance.due.overdue", options, { date }) : date;
  return {
    kind: overdue ? "overdue" : "upcoming",
    overdue,
    text,
    tone: overdue ? "warning" : undefined,
    sortValue: due,
    filterValue: due,
    exportValue: due,
    copyValue: due,
    searchText: text,
  };
};
