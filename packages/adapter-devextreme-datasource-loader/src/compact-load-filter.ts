import type { LoadFilter } from "./load-options";
import { FilterTranslationError } from "./translate-filter";

export interface CompactLoadFilterOptions {
  /**
   * Maximum array nesting depth the server accepts. A leaf `[selector, op, value]` is depth 1; a group or a
   * `["!", x]` adds one level. Exceeding it after compaction throws {@link FilterTranslationError}
   * (`code: "max-depth"`). Default: unlimited.
   */
  readonly maxDepth?: number;
}

type Combinator = "and" | "or";

const isCombinator = (value: unknown): value is Combinator => value === "and" || value === "or";

/** `[selector, op, value]` or the `[selector, value]` shorthand. */
const isLeaf = (filter: readonly unknown[]): boolean =>
  typeof filter[0] === "string" &&
  filter[0] !== "!" &&
  (filter.length === 2 || filter.length === 3);

const isUnary = (filter: readonly unknown[]): boolean => filter.length === 2 && filter[0] === "!";

interface ParsedGroup {
  readonly operands: readonly unknown[];
  /** `ops[i]` joins `operands[i]` and `operands[i + 1]`; a missing combinator is DevExtreme's implicit "and". */
  readonly ops: readonly Combinator[];
}

const parseGroup = (filter: readonly unknown[]): ParsedGroup => {
  const operands: unknown[] = [];
  const ops: Combinator[] = [];
  let pending: Combinator | undefined;
  for (const item of filter) {
    if (isCombinator(item)) {
      pending = item;
      continue;
    }
    if (operands.length > 0) {
      ops.push(pending ?? "and");
    }
    pending = undefined;
    operands.push(item);
  }
  return { operands, ops };
};

const uniformOp = (ops: readonly Combinator[]): Combinator | undefined => {
  const first = ops[0];
  return ops.every((op) => op === first) ? first : undefined;
};

const interleave = (operands: readonly unknown[], ops: readonly Combinator[]): LoadFilter =>
  operands.flatMap((operand, index) =>
    index === 0 ? [operand] : [ops[index - 1] ?? "and", operand],
  ) as unknown as LoadFilter;

const compact = (filter: unknown): LoadFilter | undefined => {
  if (filter === undefined || filter === null) {
    return undefined;
  }
  if (!Array.isArray(filter)) {
    throw new FilterTranslationError("Malformed loadOptions filter: expected an array.", {
      code: "malformed",
      node: filter,
    });
  }
  if (filter.length === 0) {
    return undefined;
  }
  if (isUnary(filter)) {
    const child = compact(filter[1]);
    if (child === undefined) {
      // Every row, turned around: left out, "no row" would become "every row" (INV-5).
      throw new FilterTranslationError(`"!" of an empty filter matches no row.`, {
        code: "unsatisfiable",
        node: filter,
      });
    }
    // ["!", ["!", x]] → x
    if (Array.isArray(child) && isUnary(child)) {
      return (child as readonly unknown[])[1] as LoadFilter;
    }
    return ["!", child];
  }
  if (isLeaf(filter)) {
    return filter as unknown as LoadFilter;
  }

  const parsed = parseGroup(filter);
  const operands: unknown[] = [];
  const ops: Combinator[] = [];
  parsed.operands.forEach((operand, index) => {
    const compacted = compact(operand);
    if (compacted === undefined) {
      return;
    }
    if (operands.length > 0) {
      // The combinator that joined this operand to its predecessor (an empty operand's own join is dropped).
      ops.push(parsed.ops[index - 1] ?? "and");
    }
    operands.push(compacted);
  });
  if (operands.length === 0) {
    return undefined;
  }
  if (operands.length === 1) {
    return operands[0] as LoadFilter;
  }
  const op = uniformOp(ops);
  if (op === undefined) {
    // Mixed combinators: flattening would change precedence, so only the operands are compacted.
    return interleave(operands, ops);
  }
  // Uniform group: inline child groups that use the same single combinator.
  const flat: unknown[] = [];
  for (const operand of operands) {
    const child = operand as readonly unknown[];
    if (!isLeaf(child) && !isUnary(child)) {
      const inner = parseGroup(child);
      if (uniformOp(inner.ops) === op) {
        for (const own of inner.operands) flat.push(own);
        continue;
      }
    }
    flat.push(operand);
  }
  return interleave(
    flat,
    flat.slice(1).map(() => op),
  );
};

/** Array nesting depth of a loadOptions filter (a leaf is 1). */
export const loadFilterDepth = (filter: LoadFilter | undefined): number => {
  if (filter === undefined) {
    return 0;
  }
  const items = filter as readonly unknown[];
  if (isLeaf(items)) {
    return 1;
  }
  if (isUnary(items)) {
    return 1 + loadFilterDepth(items[1] as LoadFilter);
  }
  let max = 0;
  for (const item of items) {
    if (Array.isArray(item)) {
      max = Math.max(max, loadFilterDepth(item as unknown as LoadFilter));
    }
  }
  return 1 + max;
};

/**
 * Normalise a loadOptions filter before serialisation:
 * - empty arrays and groups whose operands are all empty are dropped (never `[]` or `[[]]`; `undefined` = no filter);
 * - a group or wrapper with a single operand is unwrapped;
 * - nested groups using the same single combinator as their parent are flattened;
 * - `["!", ["!", x]]` becomes `x`;
 * - groups with mixed combinators keep their shape (only their operands are compacted).
 * Throws {@link FilterTranslationError} when the result is deeper than `options.maxDepth`, and for the `"!"`
 * of an empty filter, which matches no row.
 */
export const compactLoadFilter = (
  filter: LoadFilter | readonly unknown[] | null | undefined,
  options: CompactLoadFilterOptions = {},
): LoadFilter | undefined => {
  const compacted = compact(filter);
  if (options.maxDepth !== undefined) {
    const depth = loadFilterDepth(compacted);
    if (depth > options.maxDepth) {
      throw new FilterTranslationError(
        `Filter nesting depth ${depth} exceeds the maximum of ${options.maxDepth}.`,
        { code: "max-depth", node: compacted },
      );
    }
  }
  return compacted;
};
