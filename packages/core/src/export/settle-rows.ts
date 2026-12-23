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
  /** The list of rows is settled: a row may move, as long as it exists. */
  isListed = false,
): Promise<AdapterResult<boolean>> => {
  for (let round = 0; ; round += 1) {
    const isMoved = run.gone.size > 0 || [...run.heard.values()].includes(true);
    if (run.error || (isMoved && !isListed) || [...run.gone.keys()].some((id) => rows.has(id))) {
      return ok(false);
    }
    const changed = [...run.heard.keys()].filter((id) => rows.has(id));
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
