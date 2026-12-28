/** Shallow equality for plain objects and arrays (one level, `Object.is` per key/item). */
export const shallowEqual = <T>(a: T, b: T): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
  }
  const keys = Object.keys(a) as (keyof T)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
  );
};

/**
 * Whether two options say the same: plain objects and arrays by content, a few levels deep, dates by their
 * moment, everything else (functions, class instances) by identity. An option written inline is then not a
 * new one.
 *
 * With `isLoose`, whether they differ in nothing that can be told apart: functions, instances and what is
 * deeper than `depth` pass as the same. A change like that is all that an option written inline can have
 * on each render, without anything having changed.
 */
export const sameContent = (a: unknown, b: unknown, depth = 3, isLoose = false): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a === "function" && typeof b === "function") return isLoose;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (depth === 0) return isLoose;
  const kind: unknown = Object.getPrototypeOf(a);
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  if (kind !== Object.getPrototypeOf(b)) return false;
  if (kind !== Object.prototype && !Array.isArray(a)) return isLoose;
  const keys = Object.keys(a) as (keyof typeof a)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameContent(a[key], b[key], depth - 1, isLoose))
  );
};
