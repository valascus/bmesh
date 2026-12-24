import type { OverdueInput } from "./due";
import { isOverdue } from "./due";
import type { FinanceI18nOptions } from "./messages";
import { formatFinanceNumber, resolveFinanceMessage } from "./messages";

export interface SignOffState {
  /** Number of steps in the workflow. */
  readonly count: number;
  /** Steps signed so far. */
  readonly done: number;
  /** The preparer has finished; before that the caption is "Overdue" or "Not started". */
  readonly prepared: boolean;
  readonly returned?: boolean;
  readonly complete?: boolean;
  /** Label of the next step (e.g. the role), shown after the step figure unless complete. */
  readonly next?: string | null | undefined;
}

export interface SignOffInput extends Omit<OverdueInput, "due"> {
  /** `null` = the row has no sign-off workflow. */
  readonly signOff: SignOffState | null | undefined;
  readonly due?: string | null | undefined;
}

export interface StepBarState {
  readonly count: number;
  readonly done: number;
  readonly current: number | null;
}

export type SignOffKind = "none" | "returned" | "overdue" | "notStarted" | "step";

export interface SignOffCaption {
  readonly kind: SignOffKind;
  readonly caption: string;
  /** Props for `<StepBar>`, or `null` when no bar is drawn (no workflow). */
  readonly steps: StepBarState | null;
  /** `(prepared ? done : 0) / count * 100`, `null` without a workflow. */
  readonly sortValue: number | null;
  readonly exportValue: string;
  readonly searchText: string;
}

/**
 * Sign-off caption rules (§8.18.2), applied in order:
 * 1. no workflow; 2. returned to the preparer; 3. not prepared: "Overdue" when the due date has
 * passed (injected clock or server flag), else "Not started"; 4. `"Step n of N · {next}"`
 * (no name when complete).
 */
export const signOffCaption = (
  input: SignOffInput,
  options: FinanceI18nOptions = {},
): SignOffCaption => {
  const text = (
    key: Parameters<typeof resolveFinanceMessage>[0],
    params?: Record<string, string>,
  ) => resolveFinanceMessage(key, options, params);
  const make = (
    kind: SignOffKind,
    caption: string,
    steps: StepBarState | null,
    sortValue: number | null,
  ): SignOffCaption => ({
    kind,
    caption,
    steps,
    sortValue,
    exportValue: caption,
    searchText: caption,
  });

  const state = input.signOff;
  if (!state) return make("none", text("finance.signOff.none"), null, null);

  const count = Math.max(0, Math.floor(state.count));
  const done = Math.min(count, Math.max(0, Math.floor(state.done)));
  const empty: StepBarState = { count, done: 0, current: null };

  if (state.returned === true) {
    return make("returned", text("finance.signOff.returned"), empty, 0);
  }
  if (!state.prepared) {
    const overdue = isOverdue({
      due: input.due,
      overdue: input.overdue,
      today: input.today,
      clock: input.clock,
    });
    return make(
      overdue ? "overdue" : "notStarted",
      text(overdue ? "finance.signOff.overdue" : "finance.signOff.notStarted"),
      empty,
      0,
    );
  }

  const complete = state.complete === true;
  const params = {
    step: formatFinanceNumber(Math.min(done + 1, count), options.locale),
    count: formatFinanceNumber(count, options.locale),
  };
  const next = state.next;
  const caption =
    !complete && next
      ? text("finance.signOff.stepNext", { ...params, next })
      : text("finance.signOff.step", params);
  return make(
    "step",
    caption,
    { count, done, current: complete ? null : done },
    count > 0 ? (done / count) * 100 : null,
  );
};
