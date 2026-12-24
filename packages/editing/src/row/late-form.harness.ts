/**
 * Test-only: a form whose checks answer when the test says so: late, in any order, never, or with an
 * exception. It is a `DraftSource` as row mode needs it, and says by example what one has to do:
 *
 * - a row is another object after a change, and the same one otherwise; the same holds for the list of ids;
 * - what is calculated (`rest`) is right after every write, `restoreRow` too. What the form only fills in
 *   (`note`, when the name changes) is written for `setField` and not for `restoreRow`;
 * - an answer about values that have changed since writes no error.
 */
import type { DraftSource } from "../types";

export interface Line {
  readonly name: string | null;
  readonly amount: string | null;
  /** The form fills it in when the name changes; the user can change it. */
  readonly note: string | null;
  /** Nothing of a locked line can be edited. */
  readonly locked: boolean;
  /** Calculated: 100 less the amounts of the lines up to this one. */
  readonly rest: number;
}
export type LineErrors = Readonly<Partial<Record<keyof Line, string>>>;

export const emptyLine: Line = { name: null, amount: null, note: null, locked: false, rest: 0 };
export const numberOf = (amount: string | null): number =>
  /^-?\d+$/.test(amount ?? "") ? Number(amount) : 0;
export const noteFor = (name: string | null): string | null => (name ? `re ${name}` : null);

/** The rules of the form. That a note has 12 characters at most is a rule of the column only. */
export const formErrors = ({ name, amount, rest }: Line): LineErrors => ({
  ...(name === null || name === "" ? { name: "Name it" } : {}),
  ...(name === "bad" ? { name: "Not this one" } : {}),
  ...(amount !== null && !/^-?\d+$/.test(amount) ? { amount: "No number" } : {}),
  ...(rest < 0 ? { rest: "Too much" } : {}),
});
export const hasTwins = (lines: readonly Line[]): boolean => {
  const names = lines.flatMap(({ name }) => name ?? []);
  return new Set(names).size < names.length;
};

export interface LateCheck {
  /** Undefined: the whole form. */
  readonly rowId: string | undefined;
  /** What the check was asked about. */
  readonly lines: ReadonlyMap<string, Line>;
  readonly isValid: boolean;
  answer(): void;
  fail(): void;
}

export interface LateFormOptions {
  readonly lines: readonly Partial<Line>[];
  readonly limits?: { readonly min?: number; readonly max?: number };
  /** Without them the session has to do with what the contract requires. */
  readonly bare?: boolean;
  /** Writes the errors of a late answer whatever has changed, as `trigger` of react-hook-form does. */
  readonly writesOldErrors?: boolean;
  /** `restoreRow` puts the row back and calculates nothing. */
  readonly forgetsToCalculate?: boolean;
  /** How the next check ends: at once, or when the test says so. */
  readonly next?: () => "late" | "at once" | "throws at once";
}

export interface LateForm extends DraftSource<Line> {
  /** Checks that nobody has answered. */
  readonly checks: LateCheck[];
  /** The form writes by itself. */
  write(rowId: string, change: Partial<Line>): void;
  /** As a reset with what a server has: Escape goes back to this one. */
  replace(rowId: string, change: Partial<Line>): void;
  move(rowId: string, to: number): void;
  listenerCount(): number;
  /** Calls that change something, or start a check. */
  callCount(): number;
}

const NONE: LineErrors = Object.freeze({});

export const createLateForm = (options: LateFormOptions): LateForm => {
  const { limits, next = () => "late" as const } = options;
  const checks: LateCheck[] = [];
  const listeners = new Set<() => void>();
  const rowListeners = new Map<string, Set<() => void>>();
  let made = 0;
  let calls = 0;
  let ids: readonly string[] = [];
  let lines = new Map<string, Line>();
  const errors = new Map<string, LineErrors>();
  const bases = new Map<string, Line>();
  let rootError: string | undefined;

  const tell = (changed: Iterable<string>): void => {
    for (const id of changed) for (const each of Array.from(rowListeners.get(id) ?? [])) each();
    for (const each of Array.from(listeners)) each();
  };
  const calculate = (order: readonly string[], from: ReadonlyMap<string, Line>) => {
    let rest = 100;
    return new Map(
      order.map((id) => {
        const line = from.get(id)!;
        rest -= numberOf(line.amount);
        return [id, line.rest === rest ? line : { ...line, rest }];
      }),
    );
  };
  /** One change of the form: what is calculated follows, and an error goes with the value it was about. */
  const commit = (order: readonly string[], from: Map<string, Line>, calculates = true): void => {
    const before = lines;
    lines = calculates ? calculate(order, from) : from;
    for (const [id, line] of lines) {
      const old = before.get(id);
      const keys = Object.keys(line) as (keyof Line)[];
      if (old && keys.every((key) => Object.is(old[key], line[key]))) lines.set(id, old);
    }
    const changed = new Set<string>();
    for (const id of before.keys()) {
      if (lines.has(id)) continue;
      changed.add(id);
      errors.delete(id);
    }
    for (const [id, line] of lines) {
      const old = before.get(id);
      if (old === line) continue;
      changed.add(id);
      const known = Object.entries(errors.get(id) ?? NONE);
      const kept = known.filter(([key]) => old?.[key as keyof Line] === line[key as keyof Line]);
      errors.set(id, kept.length === 0 ? NONE : Object.fromEntries(kept));
    }
    if (changed.size === 0 && order === ids) return;
    ids = order;
    rootError = undefined;
    tell(changed);
  };
  const change = (rowId: string, part: Partial<Line>, calculates = true): void => {
    const line = lines.get(rowId);
    if (line === undefined) return;
    const keys = Object.keys(part) as (keyof Line)[];
    if (keys.every((key) => Object.is(line[key], part[key]))) return;
    commit(ids, new Map(lines).set(rowId, { ...line, ...part }), calculates);
  };
  const place = (index: number, line: Line): string => {
    if (ids.length >= (limits?.max ?? Infinity)) return "";
    const id = `n${(made += 1)}`;
    const order = [...ids];
    order.splice(index, 0, id);
    commit(order, new Map(lines).set(id, { ...line }));
    return id;
  };

  const check = (rowId: string | undefined): Promise<boolean> | boolean => {
    calls += 1;
    const asked = rowId === undefined ? ids : [rowId];
    const about = new Map(asked.map((id) => [id, lines.get(id)!]));
    const order = ids;
    const found = new Map([...about].map(([id, line]) => [id, formErrors(line)]));
    const twins = rowId === undefined && hasTwins([...about.values()]);
    const isValid = !twins && [...found.values()].every((each) => Object.keys(each).length === 0);
    const write = (): void => {
      const isOld =
        (rowId === undefined && order !== ids) ||
        [...about].some(([id, line]) => lines.get(id) !== line);
      if (isOld && options.writesOldErrors !== true) return;
      for (const [id, each] of found) if (lines.has(id)) errors.set(id, each);
      if (rowId === undefined) rootError = twins ? "Names must differ" : undefined;
      tell(about.keys());
    };
    const how = next();
    if (how === "throws at once") throw new Error("offline");
    if (how === "at once") {
      write();
      return isValid;
    }
    return new Promise((resolve, reject) => {
      const over = (): void => void checks.splice(checks.indexOf(entry), 1);
      const entry: LateCheck = {
        rowId,
        lines: about,
        isValid,
        answer() {
          over();
          write();
          resolve(isValid);
        },
        fail() {
          over();
          reject(new Error("offline"));
        },
      };
      checks.push(entry);
    });
  };

  const first = options.lines.map((line, at) => [`r${at}`, { ...emptyLine, ...line }] as const);
  ids = first.map(([id]) => id);
  lines = calculate(ids, new Map(first));

  return {
    checks,
    ...(limits && { limits }),
    getRowIds: () => ids,
    getRow: (rowId) => lines.get(rowId)!,
    setField(rowId, field, value) {
      calls += 1;
      if (Object.is(lines.get(rowId)?.[field as keyof Line], value)) return;
      const note = field === "name" ? { note: noteFor(value as string | null) } : {};
      change(rowId, { ...note, [field]: value });
    },
    validateRow: check,
    ...(options.bare ? {} : { validateAll: () => check(undefined) }),
    getErrors: (rowId) => (errors.get(rowId) ?? NONE) as Readonly<Record<string, string>>,
    getRootError: () => rootError,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    ...(options.bare
      ? {}
      : {
          subscribeRow(rowId: string, listener: () => void) {
            const set = rowListeners.get(rowId) ?? new Set();
            rowListeners.set(rowId, set.add(listener));
            return () => {
              set.delete(listener);
              if (set.size === 0 && rowListeners.get(rowId) === set) rowListeners.delete(rowId);
            };
          },
        }),
    restoreRow(rowId, snapshot) {
      calls += 1;
      errors.delete(rowId);
      if (lines.has(rowId)) change(rowId, { ...snapshot }, options.forgetsToCalculate !== true);
      tell([rowId]);
    },
    insert(index, row) {
      calls += 1;
      return place(index, row);
    },
    duplicate(rowId) {
      calls += 1;
      const line = lines.get(rowId);
      return line === undefined ? "" : place(ids.indexOf(rowId) + 1, line);
    },
    remove(rowId) {
      calls += 1;
      const rest = new Map(lines);
      if (!rest.delete(rowId)) return;
      const order = ids.filter((id) => id !== rowId);
      commit(order, rest);
    },
    getBase: (rowId) => bases.get(rowId),
    write: (rowId, part) => change(rowId, part),
    replace(rowId, part) {
      change(rowId, part);
      bases.set(rowId, { ...lines.get(rowId)! });
    },
    move(rowId, to) {
      const order = ids.filter((id) => id !== rowId);
      order.splice(to, 0, rowId);
      if (order.some((id, at) => id !== ids[at])) commit(order, new Map(lines));
    },
    listenerCount: () =>
      listeners.size + [...rowListeners.values()].reduce((sum, { size }) => sum + size, 0),
    callCount: () => calls,
  };
};
