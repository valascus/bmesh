/**
 * Random edits, answers in any order, live patches, refreshes, sorts and queries. At rest the grid
 * equals the server, and what is not saved is still on its cell. `BMESH_EDIT_SEED` runs one seed,
 * `BMESH_EDIT_RUNS` more of them.
 */
import { describe, expect, it } from "vitest";
import { mountCells, type CellHarness, type Item } from "./cell.harness";

const RUNS = Number(process.env.BMESH_EDIT_RUNS ?? 400);
const ONE = process.env.BMESH_EDIT_SEED;
const STEPS = 60;
/** Few rows: what happens to one cell has to overlap. */
const ROWS = 3;
const FIELDS = ["name", "amount", "due", "status"] as const;

const random = (seed: number): ((below: number) => number) => {
  let state = seed + 0x6d2b79f5;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
};

interface Expected {
  readonly token: number;
  readonly state: "saving" | "error";
}

/**
 * `live`: the server sends its writes, in order. Otherwise nobody but this user writes, since the
 * grid cannot know of a change that nothing told it.
 */
const run = async (seed: number, live: boolean): Promise<string[]> => {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[next(items.length)]!;
  const h: CellHarness = await mountCells({
    rows: ROWS,
    live,
    afterEdit: next(2) === 0 ? "hold" : "move",
  });
  const log: string[] = [];
  /** The newest save of each cell that is not over. */
  const expected = new Map<string, Expected>();
  const answers = new Map<object, Item>();
  let counter = 0;
  const valueFor = (field: (typeof FIELDS)[number]): string => {
    counter += 1;
    if (field === "amount" && next(5) === 0) return "1.234"; // not valid: too many decimals
    if (field === "amount") return `${next(4)}.${10 + next(3)}`; // few values: they come back (ABA)
    if (field === "due") return `2026-0${1 + next(9)}-1${next(9)}`;
    return field === "status" ? pick(["open", "matched"]) : pick(["A", "B", `N${counter}`]);
  };
  const cell = (rowId: string, columnId: string): string => `${rowId}.${columnId}`;

  const answerOne = (save: CellHarness["saves"][number], fail: boolean): void => {
    const { rowId, columnId, token } = save.request;
    const key = cell(rowId, columnId);
    const newest = expected.get(key)?.token === token;
    if (fail) {
      save.fail(new Error("refused"));
      if (newest) expected.set(key, { token, state: "error" });
      log.push(`fail ${key} #${token}`);
      return;
    }
    save.answer(answers.get(save) ?? save.handle());
    if (newest) expected.delete(key);
    log.push(`answer ${key} #${token}`);
  };

  const dropTop = ({
    rowId,
    columnId,
    error,
  }: {
    rowId: string;
    columnId: string;
    error?: string;
  }) => {
    const { editor } = h.session.getView();
    if (editor?.rowId === rowId && editor.columnId === columnId) return;
    h.session.discard(rowId, columnId);
    log.push(`discard ${cell(rowId, columnId)}`);
    if (error?.startsWith("Could not save") === true) expected.delete(cell(rowId, columnId));
  };
  const edit = (): void => {
    const rowId = `r${next(ROWS)}`;
    const field = pick(FIELDS);
    if (h.api.getRow(rowId) === undefined) return;
    const known = h.saves.length;
    h.edit(rowId, field, valueFor(field));
    for (const save of h.saves.slice(known)) log.push(`left #${save.request.token}`);
    log.push(`edit ${cell(rowId, field)}=${String(h.session.getDraft())}`);
  };
  const steps: (() => void | Promise<void>)[] = [
    edit,
    () => {
      edit();
      void h.session.commit("enter");
    },
    () => {
      edit();
      void h.session.commit("blur");
    },
    () => void h.session.commit(pick(["enter", "blur"] as const)),
    () => h.session.cancel(),
    () => {
      // Drops the value on top of a cell: an invalid text, or else the failed save under it.
      const failed = h.session.getEditing().filter(({ phase }) => phase === "error");
      if (failed.length > 0) dropTop(pick(failed));
    },
    () => {
      // The server handles the saves of a cell in the order they were sent, others in any order.
      const open = h.saves.filter((save) => !answers.has(save));
      const save = open[next(Math.max(1, open.length))];
      if (save === undefined) return;
      const { rowId, columnId } = save.request;
      const first = open.find(
        ({ request }) => request.rowId === rowId && request.columnId === columnId,
      )!;
      answers.set(first, first.handle());
      log.push(`handle ${cell(rowId, columnId)} #${first.request.token}`);
    },
    () => {
      const save = h.saves[next(Math.max(1, h.saves.length))];
      if (save === undefined) return;
      if (answers.has(save)) answerOne(save, false);
      else if (next(3) === 0) answerOne(save, true);
    },
    () => {
      if (!live) return;
      const at = next(ROWS);
      const field = pick(FIELDS);
      const before = h.server.rows[at]!;
      const row = { ...before, [field]: valueFor(field) } as Item;
      h.server.rows[at] = row;
      log.push(`patch ${cell(row.id, field)}=${String(row[field])}`);
      h.emit([
        next(2) === 0
          ? { kind: "row-update", rowId: row.id, row, previousRow: before }
          : {
              kind: "cell-update",
              rowId: row.id,
              field,
              value: row[field],
              previousValue: before[field],
            },
      ]);
    },
    () => {
      h.holdReads = next(2) === 0;
      h.api.refresh();
      log.push("refresh");
    },
    () => {
      const read = h.reads[next(Math.max(1, h.reads.length))];
      if (next(2) === 0) read?.read();
      else read?.answer();
      log.push("read");
    },
    () => {
      h.api.setSort([{ field: pick(FIELDS), direction: pick(["asc", "desc"] as const) }]);
      log.push("sort");
    },
    () => h.settle(),
    () => h.scheduler.tick(),
  ];

  const noteSent = (): void => {
    for (const { request } of h.saves) {
      const key = cell(request.rowId, request.columnId);
      const known = expected.get(key);
      if (known === undefined || known.token < request.token) {
        expected.set(key, { token: request.token, state: "saving" });
      }
    }
  };
  const seen = new Set<number>();
  for (let i = 0; i < STEPS; i += 1) {
    await pick(steps)();
    for (const { request } of h.saves) {
      if (seen.has(request.token)) continue;
      seen.add(request.token);
      noteSent();
    }
  }

  // Come to rest: close the editor, answer everything in a random order.
  h.session.cancel();
  const invalid = h.session
    .getEditing()
    .filter(({ error }) => error?.startsWith("Enter ") === true);
  for (const each of invalid) if (next(2) === 0) dropTop(each);
  h.holdReads = false;
  while (h.saves.length > 0 || h.reads.length > 0) {
    if (h.reads.length > 0 && next(2) === 0) pick(h.reads).answer();
    else if (h.saves.length > 0) {
      const save = pick(h.saves);
      const { rowId, columnId, token } = save.request;
      const earlier = h.saves.some(
        (other) =>
          !answers.has(other) &&
          other.request.rowId === rowId &&
          other.request.columnId === columnId &&
          other.request.token < token,
      );
      if (!answers.has(save) && !earlier) answers.set(save, save.handle());
      if (answers.has(save)) answerOne(save, false);
    }
    if (next(3) === 0) await h.settle();
  }
  await h.settle();

  for (const each of h.session.getEditing()) {
    if (each.error?.startsWith("Enter ") === true) dropTop(each);
  }

  const problems: string[] = [];
  for (const row of h.server.rows) {
    const shown = h.api.getRow(row.id);
    for (const field of FIELDS) {
      if (shown?.[field] !== row[field]) {
        problems.push(
          `${row.id}.${field}: grid ${String(shown?.[field])}, server ${String(row[field])}`,
        );
      }
    }
  }
  const pending = h.session
    .getEditing()
    .map((c) => `${cell(c.rowId, c.columnId)} ${c.phase}`)
    .sort();
  const wanted = [...expected].map(([key, { state }]) => `${key} ${state}`).sort();
  if (pending.join() !== wanted.join()) {
    problems.push(`pending ${pending.join() || "none"}, expected ${wanted.join() || "none"}`);
  }
  if (new Set(h.api.getSnapshot().rowIdByIndex).size !== ROWS)
    problems.push("rows repeated or lost");
  h.api.destroy();
  return problems.length === 0 ? [] : [`seed ${seed} live ${live}`, ...problems, ...log];
};

describe("T-ED-13 random edits, answers, patches and refreshes", () => {
  for (const live of [false, true]) {
    it(`at rest the screen is the server plus what is pending (${live ? "live" : "polled"})`, async () => {
      const seeds =
        ONE === undefined ? Array.from({ length: RUNS }, (_, i) => i + 1) : [Number(ONE)];
      for (const seed of seeds) expect(await run(seed, live)).toEqual([]);
    });
  }
});
