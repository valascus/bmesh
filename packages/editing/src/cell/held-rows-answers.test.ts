/**
 * T-BC-52 with cell editing: the channel hears each answer before the grid checks it. An answer that is none
 * has to be the same error as in a grid without editing (`refresh-and-errors.md`, "Answers that are none").
 */
import type { Adapter, GetRowsResult } from "@bmesh/core";
import { describe, expect, it } from "vitest";
import { createEditChannel } from "./edit-channel";
import { mountHeld, type Row } from "./held-rows.harness";

const cases: readonly (readonly [string, () => unknown, string])[] = [
  ["nothing", () => undefined, "adapter"],
  ["ok without a value", () => ({ ok: true }), "adapter"],
  ["no rows", () => ({ ok: true, value: { kind: "flat" } }), "validation"],
  [
    "a throw",
    () => {
      throw new TypeError("x is not a function");
    },
    "unknown",
  ],
];

it("T-BC-52 a channel without a session makes no result an error too", async () => {
  const h = await mountHeld();
  h.api.destroy();
  const none: (() => unknown)[] = [async () => undefined, () => undefined];
  const range = { kind: "offset", offset: 0, limit: 1 } as const;
  for (const getRows of none) {
    const own = { ...h.server.adapter, getRows: getRows as Adapter<Row>["getRows"] };
    const answer = await createEditChannel<Row>().connect<Adapter<Row>>(own).getRows({ range });
    expect(answer).toMatchObject({ ok: false, error: { kind: "adapter" } });
  }
});

for (const isHeld of [false, true]) {
  describe(`T-BC-52 review: a bad answer with an edit session${isHeld ? ", while a saved row is held" : ""}`, () => {
    it.each(cases)("%s", async (_name, how, kind) => {
      const h = await mountHeld();
      if (isHeld) await h.save("k2", "rank", "50.50");
      const adapter = h.server.adapter as { getRows: Adapter<Row>["getRows"] };
      adapter.getRows = (async () => how()) as unknown as () => Promise<GetRowsResult<Row>>;
      h.api.refresh();
      await h.settle();
      await h.second();
      expect(h.api.getSnapshot().queryState).toMatchObject({ blockError: { kind } });
      h.api.destroy();
    });
  });
}
