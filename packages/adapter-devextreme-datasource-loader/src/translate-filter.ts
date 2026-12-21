import { Operator, type FilterExpr, type Predicate } from "@bmesh/core";
import type { LoadFilter } from "./load-options";

/**
 * Operator → DevExtreme loadOptions token. Mirrors the fixture's reverse
 * translator (`@bmesh/core/testing` `operatorByLoadToken`): the supported set is
 * `= <> > >= < <= contains startswith endswith` plus the null forms below.
 * Operators outside this set (Between, In, NotIn) are intentionally absent so the
 * adapter only advertises what the loadOptions DSL can round-trip.
 */
const operatorToken: Partial<Record<Operator, string>> = {
  [Operator.Eq]: "=",
  [Operator.Neq]: "<>",
  [Operator.Gt]: ">",
  [Operator.Gte]: ">=",
  [Operator.Lt]: "<",
  [Operator.Lte]: "<=",
  [Operator.Contains]: "contains",
  [Operator.StartsWith]: "startswith",
  [Operator.EndsWith]: "endswith",
};

const translatePredicate = <TRow>(predicate: Predicate<TRow>): LoadFilter => {
  const selector = String(predicate.field);
  if (predicate.op === Operator.IsNull) {
    return [selector, "=", null];
  }
  if (predicate.op === Operator.IsNotNull) {
    return [selector, "<>", null];
  }
  const token = operatorToken[predicate.op];
  if (token === undefined) {
    throw new Error(`Unsupported loadOptions filter operator "${predicate.op}".`);
  }
  return [selector, token, predicate.value ?? null];
};

const join = (
  children: readonly FilterExpr<unknown>[],
  separator: "and" | "or",
): LoadFilter | undefined => {
  // Drop no-op children (themselves empty groups) before combining, so an
  // and/or with no effective members collapses to a no-op rather than an
  // invalid empty/sparse combinator array.
  const translated = children
    .map((child) => translateFilter(child))
    .filter((child): child is LoadFilter => child !== undefined);
  if (translated.length === 0) {
    return undefined;
  }
  if (translated.length === 1) {
    return translated[0] as LoadFilter;
  }
  return translated.flatMap((child, index) =>
    index === 0 ? [child] : [separator, child],
  ) as LoadFilter;
};

/**
 * Translate a core {@link FilterExpr} into the DevExtreme loadOptions array filter
 * DSL: binary `[selector, token, value]`, combinator arrays
 * `[expr, "and"|"or", expr, ...]`, and the unary `["!", expr]` for negation.
 * Returns `undefined` for a filter that has no effect — an empty `and`/`or`
 * group, or a `not` wrapping such a group — so callers can omit `loadOptions.filter`.
 */
export const translateFilter = <TRow>(filter: FilterExpr<TRow>): LoadFilter | undefined => {
  switch (filter.kind) {
    case "predicate":
      return translatePredicate(filter.predicate);
    case "and":
      return join(filter.children as readonly FilterExpr<unknown>[], "and");
    case "or":
      return join(filter.children as readonly FilterExpr<unknown>[], "or");
    case "not": {
      const child = translateFilter(filter.child);
      return child === undefined ? undefined : ["!", child];
    }
    case "false":
    case "id-in":
      // Selection-only nodes (master plan §7.1); this adapter has no id selector to lower them onto.
      throw new Error(`Unsupported loadOptions filter node "${filter.kind}".`);
  }
};
