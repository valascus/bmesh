/** The typing that `adapters.md` and the JSDoc of `GroupChildrenRequest` tell an author of cursor pages to use. */
import { expect, it } from "vitest";
import { ok } from "./errors";
import type { Adapter, GetRowsResult, GroupChildrenRequest } from "./adapter";
import type { Range } from "./query";

interface Row {
  id: string;
}

it("takes a getGroupChildren that is typed for cursor pages", async () => {
  const getGroupChildren = async ({
    range,
  }: GroupChildrenRequest<Row, Range>): Promise<GetRowsResult<Row>> =>
    ok({ kind: "flat", rows: [{ id: (range.kind === "cursor" && range.cursor) || "start" }] });
  // `bun run typecheck` holds this line.
  const members: Pick<Adapter<Row>, "getGroupChildren"> = { getGroupChildren };
  expect(members.getGroupChildren).toBe(getGroupChildren);
});
