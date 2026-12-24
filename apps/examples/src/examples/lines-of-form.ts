import type { FieldPath, UseFormReturn } from "react-hook-form";
import { deepValueEquals } from "@bmesh/core";
import type { DraftSource } from "@bmesh/editing";

/** A line of the form. Its key stays the same for as long as it is there. */
export interface Line {
  readonly key: string;
  readonly account: string | null;
  readonly tax: string | null;
  readonly text: string | null;
  readonly due: string | null;
  readonly amount: string | null;
  /** Calculated: what is left of the total after this line. */
  readonly rest: string;
  readonly posted: boolean;
}
export interface PaymentForm {
  lines: Line[];
}

export interface LinesOptions {
  readonly fields: readonly (keyof Line & string)[];
  readonly limits?: { readonly min?: number; readonly max?: number };
  /** What follows from the values of all lines. Runs after every change, `restoreRow` too. */
  readonly calculate?: (lines: readonly Line[]) => readonly Line[];
  /** What the form fills in when the user changes a field. Never runs for `restoreRow`. */
  readonly fillIn?: (field: string, value: unknown) => Partial<Line>;
}

type Messages = Readonly<Record<string, string>>;
/** A message, or errors by field. */
interface FormError {
  readonly message?: unknown;
  readonly root?: FormError;
}
type FieldErrors = Readonly<Record<string, FormError | undefined>>;

/** The lines of a react-hook-form as a `DraftSource`. Make it once for a form. */
export const linesOf = (
  form: UseFormReturn<PaymentForm>,
  { fields, limits, calculate = (lines) => lines, fillIn = () => ({}) }: LinesOptions,
): DraftSource<Line> => {
  const listeners = new Set<() => void>();
  const ofLine = new Map<string, Set<() => void>>();
  /** Copies: react-hook-form changes its own lines in place. A line that did not change stays the same object. */
  let lines: readonly Line[] = [];
  let ids: readonly string[] = [];
  /** What the form got from outside, by key: Escape goes back to it. */
  const bases = new Map<string, Line>();
  let defaults: unknown;
  let batched: Set<string> | undefined;

  const lineOf = (key: string): Line => lines[ids.indexOf(key)]!;
  const tell = (keys: Iterable<string>): void => {
    for (const key of keys) for (const listener of Array.from(ofLine.get(key) ?? [])) listener();
    for (const listener of Array.from(listeners)) listener();
  };

  // ── Errors ──
  // By key and not by index: the answer of a check may come after a line above has gone. react-hook-form keeps an
  // error when its value has changed; so each is taken over once, for the line that it is about.

  const errors = new Map<string, Messages>();
  let rootError: string | undefined;
  /** What the form had when it was read last. */
  let seen: { all?: unknown; root?: FormError | undefined; at: FieldErrors[] } = {
    at: [],
  };
  /** Our own checks that are running: each takes its answer itself. */
  let checks = 0;
  /** The lines that the form's own submit is checking. */
  let submitted: readonly Line[] | undefined;
  let isSubmitting = false;
  const untold = new Set<string>();

  const errorOf = (name: string): FormError | undefined =>
    form.getFieldState(name as "lines").error as FormError | undefined;
  const hasErrors = (): boolean => Boolean(errorOf("lines") ?? errorOf("root"));
  /** An error of the whole form, or of the list of lines. */
  const wholeError = (): FormError | undefined => {
    const [root, list] = [errorOf("root"), errorOf("lines")];
    const all = [root, ...Object.values(root ?? {}), list, list?.root] as (FormError | undefined)[];
    return all.find((error) => typeof error?.message === "string");
  };
  /** `isChecked`: the form has just checked these lines; else only what is new since the last time counts. */
  const takeErrors = (about: readonly Line[], isChecked: boolean, only?: number): void => {
    for (const [at, line] of about.entries()) {
      if (only !== undefined && at !== only) continue;
      const now = { ...errorOf(`lines.${at}`) } as FieldErrors;
      const before = seen.at[at] ?? {};
      seen.at[at] = now;
      if (lineOf(line.key) !== line) continue; // it has other values, or is gone
      const own: Record<string, string> = isChecked ? {} : { ...errors.get(line.key) };
      for (const field of Object.keys({ ...before, ...now })) {
        if (!isChecked && now[field] === before[field]) continue;
        const message = now[field]?.message;
        if (typeof message === "string") own[field] = message;
        else delete own[field];
      }
      if (deepValueEquals(own, errors.get(line.key) ?? {})) continue;
      errors.set(line.key, own);
      untold.add(line.key);
    }
    if (only !== undefined) return;
    const root = wholeError();
    const isAbout = (isChecked || root !== seen.root) && about === lines;
    seen.root = root;
    if (!isAbout || root?.message === rootError) return;
    rootError = root?.message as string | undefined;
    untold.add(""); // of no line, for those who listen to the form
  };
  /** The form was sent, or the app has set or cleared an error. */
  const readErrors = (): void => {
    takeErrors(submitted ?? lines, submitted !== undefined);
    submitted = undefined; // what the app sets from here on is about the lines of now
  };
  const tellErrors = (): void => {
    if (untold.size === 0) return;
    const keys = [...untold];
    untold.clear();
    tell(keys);
  };
  /** In `onInvalid` of `handleSubmit` the form has errors that it has not told of yet. */
  const readSubmitted = (): void => {
    if (submitted && checks === 0 && hasErrors()) readErrors();
  };

  // ── Values ──

  /** Takes these values over, and gives the keys of the lines that they change. */
  const take = (next: readonly Line[]): Set<string> => {
    const before = new Map(lines.map((line) => [line.key, line]));
    const result = new Set<string>();
    const now = next.map((line) => {
      const old = before.get(line.key);
      before.delete(line.key);
      // A field may be missing in either. By content: the form gives a list or a date as another object.
      const other = Object.keys({ ...old, ...line }).filter(
        (field) => !deepValueEquals(old?.[field as keyof Line], line[field as keyof Line]),
      );
      if (old && other.length === 0) return old;
      result.add(line.key);
      const left = Object.entries(errors.get(line.key) ?? {});
      const kept = left.filter(([field]) => !other.includes(field)); // an error goes with its value
      errors.set(line.key, Object.fromEntries(kept));
      return structuredClone(line);
    });
    for (const key of before.keys()) {
      result.add(key);
      errors.delete(key);
      bases.delete(key);
    }
    if (now.length !== ids.length || now.some(({ key }, at) => key !== ids[at])) {
      ids = now.map(({ key }) => key);
    } else if (result.size === 0) return result;
    lines = now;
    rootError = undefined;
    return result;
  };
  const write = (next: readonly Line[]): void => {
    const keys = take(calculate(next));
    if (batched) return keys.forEach((key) => batched!.add(key));
    form.setValue("lines", [...lines], { shouldDirty: true });
    tell(keys);
  };

  take(form.getValues("lines")); // calculated already, as the form starts with them
  // Not in one literal: the form tells of `isSubmitting` too, but the type does not know it.
  const told = { values: true, errors: true, isSubmitting: true };
  form.subscribe({
    formState: told,
    callback(state) {
      if (batched) return;
      // Our own values come back here too, and change nothing.
      const keys = take(calculate(state.values.lines));
      // A reset, or a write of whole lines; `lines.2.tax` is one field, which Escape takes back with the rest.
      const isReset = defaults !== undefined && state.defaultValues !== defaults;
      defaults = state.defaultValues;
      if (isReset || !/^lines\.\d+\./.test(state.name ?? "")) {
        for (const line of lines) {
          if (isReset || keys.has(line.key)) bases.set(line.key, { ...line });
        }
      }
      if (keys.size > 0) form.setValue("lines", [...lines]);
      if (state.isSubmitting && !isSubmitting) submitted = lines;
      isSubmitting = state.isSubmitting === true;
      seen.all ??= hasErrors() ? undefined : state.errors; // the first call of all
      if (state.errors !== seen.all && checks === 0) {
        seen.all = state.errors;
        readErrors();
      }
      for (const key of keys) untold.add(key);
      tellErrors();
    },
  });

  return {
    ...(limits && { limits }),
    getRowIds: () => ids,
    getRow: lineOf,
    getBase: (key) => bases.get(key),
    setField: (key, field, value) =>
      write(
        lines.map((line) =>
          line.key === key ? { ...line, ...fillIn(field, value), [field]: value } : line,
        ),
      ),
    async validateRow(key) {
      const [about, at] = [lines, ids.indexOf(key)];
      checks += 1;
      try {
        // Named one by one: `trigger("lines.1")` stores no error.
        return await form.trigger(
          fields.map((field): FieldPath<PaymentForm> => `lines.${at}.${field}`),
        );
      } finally {
        checks -= 1;
        takeErrors(about, true, at);
        tellErrors();
      }
    },
    async validateAll() {
      const about = lines;
      checks += 1;
      try {
        return await form.trigger();
      } finally {
        checks -= 1;
        takeErrors(about, true);
        tellErrors();
      }
    },
    getErrors(key) {
      readSubmitted();
      return errors.get(key) ?? {};
    },
    getRootError() {
      readSubmitted();
      return rootError;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    subscribeRow(key, listener) {
      const own = ofLine.get(key) ?? new Set();
      ofLine.set(key, own.add(listener));
      return () => void own.delete(listener);
    },
    restoreRow(key, before) {
      errors.delete(key);
      write(lines.map((line) => (line.key === key ? before : line)));
      tell([key]);
    },
    insert(at, line) {
      write([...lines.slice(0, at), line, ...lines.slice(at)]);
      return line.key;
    },
    duplicate(key) {
      const copy = { ...lineOf(key), key: crypto.randomUUID(), posted: false };
      write(lines.flatMap((line) => (line.key === key ? [line, copy] : [line])));
      return copy.key;
    },
    remove: (key) => write(lines.filter((line) => line.key !== key)),
    batch(run) {
      batched = new Set();
      run();
      const keys = batched;
      batched = undefined;
      form.setValue("lines", [...lines], { shouldDirty: true });
      tell(keys);
    },
  };
};
