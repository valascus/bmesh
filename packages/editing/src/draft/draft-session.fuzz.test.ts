/**
 * Creating items at random, against a model of the user (what they typed, removed and were told) and of the
 * server (what it stored, and which answers arrived). The model knows nothing of the session's own state.
 *
 * - Nothing that was typed is gone, unless the user removed it or the server has it, word for word.
 * - Nothing is sent that the user did not ask for, nor anything else than what was on screen then.
 * - A draft that is on its way does not change; every other one can.
 * - Once the answer is there, an item that was created and not changed since is no draft any more.
 * - What the server created and told shows in the list, once, until the next query.
 * - The grid asks for rows only for a query, a refresh, a new adapter or a create that needs it.
 *
 * `BMESH_DRAFT_FROM` and `BMESH_DRAFT_RUNS` choose the seeds, `BMESH_DRAFT_TRACE=1` prints the steps.
 */
import { gridError } from "@bmesh/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flush } from "../cell/cell.harness";
import { mountDrafts, type PendingCreate, type Thing } from "./draft.harness";
import type { CreateResult } from "./draft-session";

const prng = (seed: number) => {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
};

interface Typed {
  name: string;
  amount: string;
}
interface Sent {
  readonly create: PendingCreate;
  /** What each draft had when it was sent. */
  readonly content: ReadonlyMap<string, Typed>;
  /** Raised when the user changes the draft. */
  readonly edits: ReadonlyMap<string, number>;
  result?: CreateResult<Thing>;
  isGivenUp: boolean;
  isOver: boolean;
}

const run = async (seed: number): Promise<void> => {
  const rand = prng(seed);
  const pick = (n: number): number => Math.floor(rand() * n);
  const chance = (p: number): boolean => rand() < p;
  const live = chance(0.5);
  const t = await mountDrafts({
    live,
    deferred: live && chance(0.3),
    bare: chance(0.15),
    drafts: { maxDrafts: 12 },
  });
  let session = t.session;
  let detach = session.attach();
  /** What the user has on screen, by draft. */
  const typed = new Map<string, Typed>();
  const edits = new Map<string, number>();
  const sent: Sent[] = [];
  /** Rows that the grid has to show on top of its list. */
  let onTop = new Set<string>();
  /** The next request for rows has a cause. */
  let causes = 0;
  let words = 0;
  let asked = 0;
  const steps: string[] = [];
  const note = (step: string): void => {
    steps.push(step);
    if (process.env.BMESH_DRAFT_TRACE) console.log(`${steps.length} ${step}`);
  };
  const current = (): Sent | undefined => sent.find((s) => !s.isOver && !s.isGivenUp);
  const isLocked = (id: string): boolean => current()?.content.has(id) === true;
  const edit = (id: string, change: Partial<Typed>): void => {
    typed.set(id, { ...typed.get(id)!, ...change });
    edits.set(id, (edits.get(id) ?? 0) + 1);
  };
  const amountText = (): string => ["", "5", "1,250.5", "12x", "1.234", "(3.00)"][pick(6)]!;
  const isFine = ({ name, amount }: Typed): boolean =>
    name !== "" && !["12x", "1.234"].includes(amount);
  const isBlank = ({ name, amount }: Typed): boolean => name === "" && amount === "";
  const grouped = (): boolean => (t.api.getState().groupBy?.length ?? 0) > 0;

  /** The answer has reached the session: what leaves, by the rules of the model. */
  const arrived = (flight: Sent): void => {
    const { created } = flight.result!;
    const refused = new Set(flight.result!.errors.map(({ draftId }) => draftId));
    const wasCurrent = current() === flight;
    flight.isOver = true;
    for (const [id, content] of flight.content) {
      if (refused.has(id) || !typed.has(id)) continue;
      const isSame = edits.get(id) === flight.edits.get(id);
      if (isSame && (wasCurrent || !isLocked(id))) {
        expect(created.some(({ title }) => title === content.name)).toBe(true);
        typed.delete(id);
      }
    }
    settleEarlier(flight);
    if (created.length > 0) {
      if (grouped() || t.api.keepOnTop === undefined) causes += 1;
      else for (const { id } of created) onTop.add(id);
    }
  };
  /** Items of `flight` that an earlier request created, as they were when that one was sent. */
  const settleEarlier = (flight: Sent): void => {
    for (const earlier of sent) {
      if (earlier === flight || !earlier.isOver || !earlier.result) continue;
      const refused = new Set(earlier.result.errors.map(({ draftId }) => draftId));
      for (const id of earlier.content.keys()) {
        if (refused.has(id) || !flight.content.has(id) || !typed.has(id)) continue;
        if (isLocked(id)) continue; // a newer request has it: that one ends first
        if (edits.get(id) === earlier.edits.get(id)) typed.delete(id);
      }
    }
  };

  const compare = (): void => {
    const said = `seed ${seed}: ${steps.join("; ")}`;
    const ids = session.getView().draftIds;
    expect([...ids].sort(), said).toEqual([...typed.keys()].sort());
    for (const id of ids) {
      const cell = session.getCell(id, "name");
      expect(cell.text, said).toBe(typed.get(id)!.name);
      expect(session.getCell(id, "amount").text, said).toBe(typed.get(id)!.amount);
      expect(cell.isLocked, said).toBe(isLocked(id));
      const mayExist = sent.some(
        (s) => s.isGivenUp && !s.isOver && s.content.has(id) && !isLocked(id),
      );
      if (mayExist) expect(session.getRow(id).message, said).toBeDefined();
    }
    expect(session.getView().isCreating, said).toBe(current() !== undefined);
    expect(t.creates.length, said).toBe(asked);
    expect(t.api.getSnapshot().drafts?.count ?? 0, said).toBe(typed.size);
  };

  for (let step = 0; step < 45; step += 1) {
    const ids = [...typed.keys()];
    const id = ids[pick(ids.length)];
    const kind = pick(20);
    if (kind <= 3) {
      if (typed.size === 12) continue;
      const added = session.addDraft();
      if (!added.ok) throw new Error(added.error.message);
      typed.set(added.value, { name: "", amount: "" });
      edits.set(added.value, 0);
      note(`add ${added.value}`);
    } else if (kind <= 8 && id !== undefined) {
      const change: Partial<Typed> = chance(0.6)
        ? { name: chance(0.1) ? "" : `w${(words += 1)}` }
        : { amount: amountText() };
      const [column, text] = Object.entries(change)[0]!;
      expect(session.setText(id, column, text)).toBe(!isLocked(id));
      if (!isLocked(id)) edit(id, change);
      note(`type ${id}.${column} ${text}`);
    } else if (kind === 9 && id !== undefined) {
      note(`remove ${id}`);
      expect(session.removeDraft(id)).toBe(!isLocked(id));
      if (!isLocked(id)) typed.delete(id);
    } else if (kind === 10 && id !== undefined && typed.size < 12) {
      const copy = session.duplicateDraft(id);
      if (!copy.ok) throw new Error(copy.error.message);
      typed.set(copy.value, { ...typed.get(id)! });
      edits.set(copy.value, 0);
      note(`copy ${id} to ${copy.value}`);
    } else if (kind === 11 && id !== undefined) {
      const lines = Array.from({ length: 1 + pick(3) }, () => ({
        name: `w${(words += 1)}`,
        amount: ["5.00", "7", "12x"][pick(3)]!,
      }));
      const order = session.getView().draftIds;
      const from = order.indexOf(id);
      const text = lines.map(({ name, amount }) => `${name}\t${amount}`).join("\n");
      const result = session.paste({ rowId: id, columnId: "name" }, text);
      note(`paste ${lines.length} at ${id}`);
      const isRefused = order.slice(from, from + lines.length).some(isLocked);
      const count = isRefused ? 0 : Math.min(lines.length, 12 - from);
      expect(result.rows).toBe(count);
      if (!isRefused) expect(result.truncated).toBe(count < lines.length);
      const after = t.source.getRowIds();
      for (let at = 0; at < count; at += 1) {
        const target = after[from + at]!;
        if (!typed.has(target)) {
          typed.set(target, { name: "", amount: "" });
          edits.set(target, 0);
        }
        edit(target, lines[at]!);
      }
    } else if (kind <= 13) {
      const wasBusy = current() !== undefined;
      const full = [...typed].filter(([, content]) => !isBlank(content));
      const outcome = session.create();
      void outcome.catch(() => {});
      note("create");
      if (wasBusy) expect(await outcome).toEqual({ status: "busy" });
      else if (full.length === 0) expect(await outcome).toEqual({ status: "empty" });
      else if (!full.every(([, content]) => isFine(content))) {
        expect(await outcome).toMatchObject({
          status: "invalid",
          invalidCount: full.filter(([, content]) => !isFine(content)).length,
        });
      } else {
        asked += 1;
        const create = t.creates.at(-1)!;
        const names = create.request.drafts.map(({ row }) => row.title);
        expect([...names].sort()).toEqual(full.map(([, { name }]) => name).sort());
        sent.push({
          create,
          content: new Map(full.map(([draftId, content]) => [draftId, { ...content }])),
          edits: new Map(full.map(([draftId]) => [draftId, edits.get(draftId)!])),
          isGivenUp: false,
          isOver: false,
        });
      }
    } else if (kind <= 16) {
      const flight = sent.filter(({ isOver }) => !isOver)[pick(3)];
      if (flight === undefined) continue;
      const refuse = Object.fromEntries(
        [...flight.content.keys()].filter(() => chance(0.25)).map((each) => [each, "No"]),
      );
      const act = pick(6);
      if (act === 0) {
        if (flight.result) continue;
        flight.result = flight.create.store(refuse); // stored; the answer is still on its way
        note("stored");
        await t.settle();
      } else if (act <= 3) {
        flight.result ??= flight.create.store(refuse);
        note(`answer ${JSON.stringify(flight.result.errors.map((e) => e.draftId))}`);
        await flight.create.answer(flight.result);
        await flush();
        arrived(flight);
      } else if (act === 4) {
        // It failed; whether it was stored nobody hears.
        note("fails");
        const isStored = flight.result !== undefined;
        const isRefusal = !isStored && chance(0.5);
        await flight.create.fail(gridError(isRefusal ? "validation" : "network", "Down."));
        flight.isOver = true;
        delete flight.result;
        settleEarlier(flight);
      } else if (current() === flight) {
        note("given up");
        vi.advanceTimersByTime(30_000);
        await flush();
        flight.isGivenUp = true;
        settleEarlier(flight);
      }
    } else if (kind === 17) {
      const act = pick(5);
      note(["sort", "group", "refresh", "ungroup", "adapter"][act]!);
      if (act === 0) t.api.setSort([{ field: "title", direction: chance(0.5) ? "asc" : "desc" }]);
      else if (act === 1) t.api.setGroupBy([{ field: "status" }]);
      else if (act === 2) t.api.refresh();
      else if (act === 3) t.api.setGroupBy([]);
      else if (chance(0.3)) {
        t.api.setAdapter(t.makeAdapter());
        // Answers of before belong to the other one: the grid reads again when they come.
        causes += sent.filter(({ isOver }) => !isOver).length;
        await t.settle();
        t.requests.length = 0;
        break;
      }
      await t.settle();
      onTop = new Set(t.api.getKeepOnTopIds?.() ?? []); // released, or the query was the same
      t.requests.length = 0;
      causes = 0;
    } else if (kind === 18) {
      note("remount");
      detach();
      if (chance(0.5)) session = t.makeSession();
      detach = session.attach();
    } else if (kind === 19 && live && !grouped()) {
      const row = t.server.rows[pick(t.server.rows.length)]!;
      if (!row.id.startsWith("new")) continue;
      const index = t.listed().indexOf(row);
      t.server.rows = t.server.rows.filter((each) => each !== row);
      note(`server deletes ${row.id}`);
      t.emit([{ kind: "row-delete", rowId: row.id, row, index }]);
      if (t.api.getSnapshot().live?.mode !== "defer") onTop.delete(row.id);
    }
    compare();
    if (chance(0.5)) continue;
    await t.settle();
    const said = `seed ${seed}: ${steps.join("; ")}`;
    const shown = t.shown();
    expect(new Set(shown).size, said).toBe(shown.length);
    if (!grouped()) {
      const gone = new Set([...onTop].filter((each) => !t.server.rows.some((r) => r.id === each)));
      const top = t.api.getKeepOnTopIds?.() ?? [];
      const isDeferred = t.api.getSnapshot().live?.mode === "defer";
      for (const each of onTop) {
        if (gone.has(each)) {
          if (!isDeferred) expect(top, said).not.toContain(each);
        } else expect(top, `${said}: ${each} is not on top`).toContain(each);
      }
      // A live view reads again what the server's own patches moved.
      if (!live) expect(t.requests.length, said).toBeLessThanOrEqual(causes);
    }
  }
  compare();
};

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

const from = Number(process.env.BMESH_DRAFT_FROM ?? 1);
const runs = Number(process.env.BMESH_DRAFT_RUNS ?? 400);
it(`T-CR-10, T-CR-13, T-CR-14 at random (${runs} runs)`, async () => {
  for (let seed = from; seed < from + runs; seed += 1) await run(seed);
}, 120_000);
