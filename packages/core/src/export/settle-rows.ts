import { ok, type AdapterResult } from "../adapter/errors";
import type { RowReader } from "../selection/row-reader";
import type { RangeRun } from "../selection/selection-host";

/** Reads of rows whose values keep changing, until it is given up. */
const MAX_ROUNDS = 5;

/**
 * Reads the rows again that a live patch named since `run` started, until none was named any more: then
 * all of `rows` are of one moment. `false`: rows came, went or moved, or do not stop changing.
 */
export const settleRows = async <TRow>(
  run: RangeRun<TRow>,
  rows: Map<string, TRow>,
  { byId }: Pick<RowReader<TRow>, "byId">,
  /** The list is settled, and may have rows that were not read yet: they may move, but have to exist. */
  list?: ReadonlySet<string>,
): Promise<AdapterResult<boolean>> => {
  for (let round = 0; ; round += 1) {
    const isMoved = run.gone.size > 0 || [...run.heard.values()].includes(2);
    if (
      run.error ||
      (isMoved && !list) ||
      [...run.gone.keys()].some((id) => (list ?? rows).has(id))
    ) {
      return ok(false);
    }
    const changed = [...run.heard.keys()].filter((id) => (list ?? rows).has(id));
    if (changed.length === 0) return ok(true);
    if (round === MAX_ROUNDS) return ok(false);
    run.heard.clear();
    const gone: string[] = [];
    const answer = await byId(changed, gone);
    if (!answer.ok) return answer;
    if (gone.length > 0) return ok(false);
    for (const [id, row] of answer.value!) rows.set(id, row);
  }
};
