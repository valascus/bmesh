import type { NormalizedColumn } from "../grid/column-overlay";

/**
 * In development: says which date columns show another time zone than the adapter filters by. A day filter
 * is about the day in the zone of the definition, so near midnight it finds other rows than the cells say.
 */
export const warnOtherZone = <TRow>(
  columns: readonly NormalizedColumn<TRow>[],
  said: Set<string>,
): void => {
  for (const { id, overlay, ...own } of columns) {
    const column = "column" in own ? own.column : undefined;
    const shown = overlay?.dateFormat?.timeZone;
    if (!shown || column?.type !== "date" || overlay?.formatValue) continue;
    const zone = column.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const text = `[bmesh] Column "${id}" shows the time zone "${shown}", and its filters read days in "${zone}". Set timeZone on the column definition.`;
    if (shown === zone || said.has(text)) continue;
    said.add(text);
    console.warn(text);
  }
};
