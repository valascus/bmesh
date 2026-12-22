import type { LivePatch } from "./patch";

/**
 * May this patch change which rows a view has, or where they are? A new value does only when the
 * query of the view (its canonical key, or the `part` of it that matters) names the field, or when
 * computed columns hide which fields it reads. Everything else a patch says does.
 */
export const namesField = <TRow>(patch: LivePatch<TRow>, key: string, part = key): boolean => {
  if (patch.kind !== "cell-update" && patch.kind !== "row-update") return true;
  if (!key.includes("|c=|")) return true;
  const { row, previousRow = {} } = (patch.kind === "row-update" ? patch : {}) as {
    readonly row?: Readonly<Record<string, unknown>>;
    readonly previousRow?: Readonly<Record<string, unknown>>;
  };
  const fields =
    patch.kind === "cell-update"
      ? [patch.field]
      : Object.keys(row!).filter((field) => row![field] !== previousRow[field]);
  // Without the version in front of it.
  return fields.some((field) => part.slice(3).includes(field));
};

/** The part of a canonical row key that says which rows match: the filter and the search. */
export const matchPart = (key: string): string => key.slice(0, key.lastIndexOf("|s="));
