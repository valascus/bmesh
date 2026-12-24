import type { FieldErrors, FieldPath, UseFormReturn } from "react-hook-form";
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
  /** By key and not by index: the answer of a check may come after a line above has gone. */
  const errors = new Map<string, Record<string, string>>();
  let rootError: string | undefined;
  let found: FieldErrors<PaymentForm> = {};
  let changed: Set<string> | undefined;

  const lineOf = (key: string): Line => lines[ids.indexOf(key)]!;
  const tell = (keys: Iterable<string>): void => {
    for (const key of keys) for (const listener of Array.from(ofLine.get(key) ?? [])) listener();
    for (const listener of Array.from(listeners)) listener();
  };
  /** Takes these values over, and gives the keys of the lines that they change. */
  const take = (next: readonly Line[]): Set<string> => {
    const before = new Map(lines.map((line) => [line.key, line]));
    const result = new Set<string>();
    const now = next.map((line) => {
      const old = before.get(line.key);
      before.delete(line.key);
      const other = Object.keys(line).filter(
        (field) => !old || !Object.is(old[field as keyof Line], line[field as keyof Line]),
      );
      if (old && other.length === 0) return old;
      result.add(line.key);
      const left = Object.entries(errors.get(line.key) ?? {});
      const kept = left.filter(([field]) => !other.includes(field)); // an error goes with its value
      errors.set(line.key, Object.fromEntries(kept));
      return { ...line };
    });
    for (const key of before.keys()) {
      result.add(key);
      errors.delete(key);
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
    if (changed) return keys.forEach((key) => changed!.add(key));
    form.setValue("lines", [...lines], { shouldDirty: true });
    tell(keys);
  };
  /** What the last check found, by the place that the line had when it was asked. */
  const messagesAt = (at: number): Record<string, string> =>
    Object.fromEntries(
      Object.entries(found.lines?.[at] ?? {}).flatMap(([field, error]) => {
        const { message } = (error ?? {}) as { message?: string };
        return message ? [[field, message]] : [];
      }),
    );

  form.subscribe({
    formState: { values: true, errors: true },
    callback(state) {
      found = state.errors ?? {};
      if (changed) return;
      // The app wrote into the form, or reset it. Our own values come back here too, and change nothing.
      const keys = take(calculate(state.values.lines));
      if (keys.size === 0) return;
      form.setValue("lines", [...lines]);
      tell(keys);
    },
  });
  take(form.getValues("lines")); // calculated already, as the form starts with them

  return {
    ...(limits && { limits }),
    getRowIds: () => ids,
    getRow: lineOf,
    setField: (key, field, value) =>
      write(
        lines.map((line) =>
          line.key === key ? { ...line, ...fillIn(field, value), [field]: value } : line,
        ),
      ),
    async validateRow(key) {
      const [line, at] = [lineOf(key), ids.indexOf(key)];
      // Named one by one: `trigger("lines.1")` stores no error.
      const isValid = await form.trigger(
        fields.map((field): FieldPath<PaymentForm> => `lines.${at}.${field}`),
      );
      if (lineOf(key) === line) {
        errors.set(key, messagesAt(at));
        tell([key]);
      }
      return isValid;
    },
    async validateAll() {
      const before = lines;
      const isValid = await form.trigger();
      if (lines === before) {
        ids.forEach((key, at) => errors.set(key, messagesAt(at)));
        rootError = found.root?.message;
        tell(ids);
      }
      return isValid;
    },
    getErrors: (key) => errors.get(key) ?? {},
    getRootError: () => rootError,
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
      changed = new Set();
      run();
      const keys = changed;
      changed = undefined;
      form.setValue("lines", [...lines], { shouldDirty: true });
      tell(keys);
    },
  };
};
