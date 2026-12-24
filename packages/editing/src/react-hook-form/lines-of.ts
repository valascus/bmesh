/**
 * The lines of a react-hook-form as a `DraftSource`, for row mode. Only the types of the library are used here: the
 * form comes from the app.
 */
import type { FieldArray, FieldArrayPath, FieldValues, UseFormReturn } from "react-hook-form";
import type { DraftSource } from "../types";

/** What `linesOf` uses of a form: give it what `useForm`, `useFormContext` or `createFormControl` returned. */
export type LinesForm<TForm extends FieldValues> = Pick<
  UseFormReturn<TForm>,
  "clearErrors" | "getFieldState" | "getValues" | "setValue" | "subscribe" | "trigger"
>;

/** A line of the list `TName`, by the type of the form. */
export type FormLine<TForm extends FieldValues, TName extends FieldArrayPath<TForm>> =
  FieldArray<TForm, TName> extends infer TLine extends object ? TLine : never;

/** The fields of a line that can be its key: those that always have a text. */
export type LineKey<TLine> = {
  [TField in keyof TLine]-?: TLine[TField] extends string ? TField : never;
}[keyof TLine] &
  string;

export interface LinesOptions<TLine, TName extends string = string> {
  /** Where the list is in the form, as for `useFieldArray`: "lines" or "invoice.lines". */
  readonly name: TName;
  /**
   * The field that tells the lines apart. Each line has another text in it, which stays the same for as long as the
   * line is there, also when a server sends it again. A copy of a line gets a new UUID.
   */
  readonly key: LineKey<TLine>;
  /** The fields that the rules of the form are about: `validateRow` checks these. */
  readonly fields: readonly (keyof TLine & string)[];
  /** The fewest and the most lines that a user can make of it. */
  readonly limits?: { readonly min?: number; readonly max?: number };
  /**
   * What follows from the values of all lines, as a running total. Runs after every change, `restoreRow` too, and
   * gives the same for the same lines. It leaves the lines that it gets as they are.
   */
  readonly calculate?: (lines: readonly TLine[]) => readonly TLine[];
  /** What the form fills in when the user changes a field. Never runs for `restoreRow`. */
  readonly fillIn?: (field: keyof TLine & string, value: unknown) => Partial<TLine>;
}

/** A `DraftSource` with all that row mode can use. */
export interface FormLines<TLine> extends DraftSource<TLine> {
  // The optional members, all implemented here.
  validateAll(): Promise<boolean>;
  getRootError(): string | undefined;
  subscribeRow(rowId: string, listener: () => void): () => void;
  getBase(rowId: string): TLine | undefined;
  insert(index: number, row: TLine): string;
  duplicate(rowId: string): string;
  remove(rowId: string): void;
  batch(run: () => void): void;
}

type Messages = Readonly<Record<string, string>>;
/** A message, or errors by field. */
interface FormError {
  readonly message?: unknown;
  readonly root?: FormError;
}
type FieldErrors = Readonly<Record<string, FormError | undefined>>;

/** The form with names as plain text: its own types cannot follow a name that is put together here. */
interface PlainForm {
  getValues(name: string): unknown;
  setValue(name: string, value: unknown, options?: { readonly shouldDirty: boolean }): void;
  clearErrors(names: readonly string[]): void;
  getFieldState(name: string): { readonly error?: unknown };
  trigger(names?: readonly string[]): Promise<boolean>;
  subscribe(options: {
    readonly formState: Readonly<Record<string, boolean>>;
    callback(state: {
      readonly name?: string;
      readonly values: unknown;
      readonly defaultValues?: unknown;
      readonly errors?: unknown;
      readonly isSubmitting?: boolean;
    }): void;
  }): () => void;
}

// Values as react-hook-form copies them: it goes into lists, plain objects and dates. All else, as a file, a `Map`, a
// function or an object of a class of the app, is one value: kept by reference, and equal to itself only.

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" &&
  value !== null &&
  (Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const copyOf = (value: unknown): unknown => {
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map(copyOf);
  return isPlain(value) ? copyFields(value) : value;
};
const copyFields = <TValue extends object>(value: TValue): TValue =>
  Object.fromEntries(Object.entries(value).map(([field, own]) => [field, copyOf(own)])) as TValue;
const isSame = (a: unknown, b: unknown): boolean => {
  if (a === b || Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const fields = Object.keys(a);
  return (
    fields.length === Object.keys(b).length &&
    fields.every((field) => Object.hasOwn(b, field) && isSame(a[field], b[field]))
  );
};

/** What an error says; of a field that is an object or a list, the first inside of it. */
const messageOf = (error: unknown): string | undefined => {
  if (!isPlain(error)) return undefined;
  if (typeof error.message === "string") return error.message;
  for (const [field, own] of Object.entries(error)) {
    const message = field === "ref" ? undefined : messageOf(own);
    if (message !== undefined) return message;
  }
  return undefined;
};

/** The keys that were said to be double, by form. */
const reported = new WeakMap<object, Set<string>>();

const valueOf = (value: unknown, field: string): unknown =>
  (value as Readonly<Record<string, unknown>> | null | undefined)?.[field];

/**
 * The lines of a react-hook-form as a `DraftSource`. Make it once for a list, as in `useState(() => linesOf(…))`; a
 * form with several lists has one for each.
 *
 * - The form stays the owner. What the app writes into it, resets or sets as an error is shown, and all that the user
 *   does is in `form.getValues()` at once.
 * - An error belongs to its line and value, and not to a place in the list: it goes when the value changes, and a late
 *   answer writes none about an older value. One of a whole line is under `root`, and goes with any change of the line.
 *   What the app set with `setError` on a line goes from the form too, which would refuse the next submit for it.
 *   `getRootError` is about the list, or the whole form (`root`).
 * - It listens to the form only while something listens to it, as a grid does while it is mounted. So there is nothing
 *   to end. What the form did meanwhile is there at the next look; until then nothing is calculated.
 * - The lines are copied, with the lists, plain objects and dates in them. Any other object, as a file or one of a
 *   class, stays the same one: to change it, write another one into the form.
 */
export const linesOf = <TForm extends FieldValues, const TName extends FieldArrayPath<TForm>>(
  ofForm: LinesForm<TForm>,
  {
    name,
    key: keyField,
    fields,
    limits,
    calculate = (lines) => lines,
    fillIn = () => ({}),
  }: LinesOptions<FormLine<TForm, TName>, TName>,
): FormLines<FormLine<TForm, TName>> => {
  type TLine = FormLine<TForm, TName>;
  const form = ofForm as unknown as PlainForm;
  const listeners = new Set<() => void>();
  const ofLine = new Map<string, Set<() => void>>();
  /** Copies: react-hook-form changes its own lines in place. A line that did not change stays the same object. */
  let lines: readonly TLine[] = [];
  let ids: readonly string[] = [];
  /** What the form got from outside, by key: Escape goes back to it. */
  const bases = new Map<string, TLine>();
  let defaults: unknown;
  let batched: Set<string> | undefined;

  const keyOf = (line: TLine): string => valueOf(line, keyField) as string;
  const lineOf = (key: string): TLine => lines[ids.indexOf(key)]!;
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
  let submitted: readonly TLine[] | undefined;
  let isSubmitting = false;
  const untold = new Set<string>();
  /** The errors that the app set, by line and field: the objects of the form. */
  const given = new Map<string, Map<string, unknown>>();
  /** Those of them whose value is gone, still in the form. */
  const stale = new Set<unknown>();
  let isClearing = false;

  const errorOf = (at: string): FormError | undefined =>
    form.getFieldState(at).error as FormError | undefined;
  const hasErrors = (): boolean => Boolean(errorOf(name) ?? errorOf("root"));
  /** An error of the whole form, or of the list of lines. */
  const wholeError = (): FormError | undefined => {
    const [root, list] = [errorOf("root"), errorOf(name)];
    const all = [root, ...Object.values(root ?? {}), list, list?.root] as (FormError | undefined)[];
    return all.find((error) => typeof error?.message === "string");
  };
  /** `isChecked`: the form has just checked these lines; else only what is new since the last time counts. */
  const takeErrors = (about: readonly TLine[], isChecked: boolean, only?: number): void => {
    for (const [at, line] of about.entries()) {
      if (only !== undefined && at !== only) continue;
      const whole = errorOf(`${name}.${at}`);
      const isWhole = typeof whole?.message === "string";
      const now = { ...whole, ...(isWhole && { root: whole }) } as FieldErrors;
      const before = seen.at[at] ?? {};
      seen.at[at] = now;
      if (lineOf(keyOf(line)) !== line) continue; // it has other values, or is gone
      const own: Record<string, string> = isChecked ? {} : { ...errors.get(keyOf(line)) };
      for (const field of Object.keys({ ...before, ...now })) {
        if (!isChecked && now[field] === before[field]) continue;
        const message = messageOf(now[field]);
        if (message === undefined) delete own[field];
        else own[field] = message;
        if (isChecked || message === undefined) continue;
        const ofApp = given.get(keyOf(line)) ?? new Map<string, unknown>();
        given.set(keyOf(line), ofApp.set(field, now[field]));
      }
      if (isSame(own, errors.get(keyOf(line)) ?? {})) continue;
      errors.set(keyOf(line), own);
      untold.add(keyOf(line));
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

  /** The errors of these fields of a line, or of all, are about values that are gone. */
  const dropErrors = (key: string, dropped?: readonly string[]): void => {
    const [own, ofApp] = [{ ...errors.get(key) }, given.get(key)];
    for (const field of dropped ?? [...Object.keys(own), ...(ofApp?.keys() ?? [])]) {
      delete own[field];
      if (ofApp?.has(field)) stale.add(ofApp.get(field));
      ofApp?.delete(field);
    }
    errors.set(key, own);
  };
  /**
   * Takes them out of the form, wherever they stand: without a resolver nothing else does, and the form is never sent
   * again. Only when the form has the new values, as it tells of this.
   */
  const clearStale = (): void => {
    if (stale.size === 0) return;
    const names = Object.entries(errorOf(name) ?? {}).flatMap(([at, line]) => {
      // An error of the whole line has those of its fields beside it.
      const own = stale.has(line) ? ["type", "types", "message", "ref"] : [];
      const fields = Object.entries(line ?? {}).filter(([, error]) => stale.has(error));
      return [...own, ...fields.map(([field]) => field)].map((field) => `${name}.${at}.${field}`);
    });
    stale.clear();
    isClearing = true;
    form.clearErrors(names);
    isClearing = false;
  };

  // ── Values ──

  const sayDouble = (key: string): void => {
    const said = reported.get(ofForm) ?? new Set();
    reported.set(ofForm, said);
    if (said.has(`${name} ${key}`)) return;
    said.add(`${name} ${key}`);
    console.error(
      `[bmesh] linesOf: two lines of "${name}" have the key "${key}" in "${keyField}". Each line needs its own.`,
    );
  };

  /** Takes these values over, and gives the keys of the lines that they change. */
  const take = (next: readonly TLine[]): Set<string> => {
    const before = new Map(lines.map((line) => [keyOf(line), line]));
    const result = new Set<string>();
    const found = new Set<string>();
    const now = next.map((line) => {
      if (found.has(keyOf(line))) sayDouble(keyOf(line));
      found.add(keyOf(line));
      const old = before.get(keyOf(line));
      before.delete(keyOf(line));
      // A field may be missing in either. By content: the form gives a list or a date as another object.
      const other = Object.keys({ ...old, ...line }).filter(
        (field) => !isSame(valueOf(old, field), valueOf(line, field)),
      );
      if (old && other.length === 0) return old;
      result.add(keyOf(line));
      dropErrors(keyOf(line), ["root", ...other]); // an error goes with its value
      return copyFields(line);
    });
    for (const key of before.keys()) {
      result.add(key);
      dropErrors(key);
      errors.delete(key);
      given.delete(key);
      bases.delete(key);
    }
    if (now.length !== ids.length || now.some((line, at) => keyOf(line) !== ids[at])) {
      ids = now.map(keyOf);
    } else if (result.size === 0) return result;
    lines = now;
    rootError = undefined;
    return result;
  };
  const write = (next: readonly TLine[]): void => {
    const keys = take(calculate(next));
    if (batched) return keys.forEach((key) => batched!.add(key));
    send(keys);
  };
  const send = (keys: Iterable<string>): void => {
    form.setValue(name, [...lines], { shouldDirty: true });
    clearStale();
    tell(keys);
  };

  // ── Listening ──

  let stop: (() => void) | undefined;
  /** The list may be missing, as while the values are loaded. */
  const listOf = (value: unknown): readonly TLine[] => (value as readonly TLine[] | null) ?? [];
  const current = (): readonly TLine[] => listOf(form.getValues(name));
  /** One field of a line, which Escape takes back with the rest; else a reset, or a write of whole lines. */
  const isField = (at = ""): boolean =>
    at.startsWith(`${name}.`) && /^\d+\./.test(at.slice(name.length + 1));
  const listen = (): (() => void) =>
    form.subscribe({
      formState: { values: true, errors: true, isSubmitting: true },
      callback(state) {
        if (batched) return;
        // Our own values come back here too, and change nothing.
        const written = take(listOf(name.split(".").reduce(valueOf, state.values)));
        const keys = new Set([...written, ...take(calculate(lines))]);
        const isReset = defaults !== undefined && state.defaultValues !== defaults;
        defaults = state.defaultValues;
        // Not the lines in which only something calculated changed: nobody replaced those.
        if (isReset || !isField(state.name)) replaced(isReset ? ids : written);
        if (keys.size > 0) form.setValue(name, [...lines]);
        if (state.isSubmitting && !isSubmitting) submitted = lines;
        else if (!state.isSubmitting && isSubmitting) queueMicrotask(rest);
        isSubmitting = state.isSubmitting === true;
        seen.all ??= hasErrors() ? undefined : state.errors; // the first call of all
        if (state.errors !== seen.all && checks === 0) {
          seen.all = state.errors;
          if (!isClearing) readErrors();
        }
        for (const key of keys) untold.add(key);
        tellErrors();
        clearStale();
      },
    });
  const replaced = (keys: Iterable<string>): void => {
    for (const key of keys) if (ids.includes(key)) bases.set(key, { ...lineOf(key) });
  };
  /** Stops listening to the form when nobody needs it: no listener, no check and no submit that is running. */
  const rest = (): void => {
    if (listeners.size + ofLine.size + checks > 0 || isSubmitting) return;
    stop?.();
    stop = undefined;
    defaults = undefined;
  };
  /** Listens to the form, for now at least, and reads what it did while nobody listened. */
  const wake = (): void => {
    if (stop) return;
    stop = listen();
    queueMicrotask(rest);
    const before = lines;
    const written = take(current());
    if (lines !== before) {
      const isOther = take(calculate(lines)).size > 0;
      replaced(written);
      if (isOther) form.setValue(name, [...lines]);
      clearStale();
    }
    readErrors();
    untold.clear(); // nobody listens yet
  };
  const awake =
    <TArgs extends unknown[], TResult>(run: (...args: TArgs) => TResult) =>
    (...args: TArgs): TResult => {
      wake();
      return run(...args);
    };

  take(current()); // calculated already, as the form starts so

  return {
    ...(limits && { limits }),
    getRowIds: awake(() => ids),
    getRow: awake(lineOf),
    getBase: awake((key) => bases.get(key)),
    setField: awake((key, field, value) =>
      write(
        lines.map((line) =>
          keyOf(line) === key
            ? { ...line, ...fillIn(field as keyof TLine & string, value), [field]: value }
            : line,
        ),
      ),
    ),
    validateRow: awake(async (key) => {
      const [about, at] = [lines, ids.indexOf(key)];
      checks += 1;
      try {
        // The fields one by one: `trigger("lines.1")` stores no error of theirs. The line before them, as it takes
        // theirs away.
        const line = `${name}.${at}`;
        const isValid = await form.trigger([
          line,
          `${line}.root`,
          ...fields.map((field) => `${line}.${field}`),
        ]);
        // Without an error there, it is one of a field that is not in `fields`.
        return isValid || errorOf(line) === undefined;
      } finally {
        checks -= 1;
        takeErrors(about, true, at);
        tellErrors();
        rest();
      }
    }),
    validateAll: awake(async () => {
      const about = lines;
      checks += 1;
      try {
        return await form.trigger();
      } finally {
        checks -= 1;
        takeErrors(about, true);
        tellErrors();
        rest();
      }
    }),
    getErrors: awake((key) => {
      readSubmitted();
      return errors.get(key) ?? {};
    }),
    getRootError: awake(() => {
      readSubmitted();
      return rootError;
    }),
    subscribe: awake((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        rest();
      };
    }),
    subscribeRow: awake((key, listener) => {
      const own = ofLine.get(key) ?? new Set();
      ofLine.set(key, own.add(listener));
      return () => {
        own.delete(listener);
        if (own.size === 0 && ofLine.get(key) === own) ofLine.delete(key);
        rest();
      };
    }),
    restoreRow: awake((key, before) => {
      dropErrors(key);
      write(lines.map((line) => (keyOf(line) === key ? before : line)));
      tell([key]);
    }),
    insert: awake((at, line) => {
      write([...lines.slice(0, at), line, ...lines.slice(at)]);
      return keyOf(line);
    }),
    duplicate: awake((key) => {
      const id = crypto.randomUUID();
      const copy = { ...lineOf(key), [keyField]: id };
      write(lines.flatMap((line) => (keyOf(line) === key ? [line, copy] : [line])));
      return id;
    }),
    remove: awake((key) => write(lines.filter((line) => keyOf(line) !== key))),
    batch: awake((run) => {
      if (batched) return run(); // the outer one tells
      const keys = (batched = new Set<string>());
      try {
        run();
      } finally {
        batched = undefined;
        send(keys);
      }
    }),
  };
};
