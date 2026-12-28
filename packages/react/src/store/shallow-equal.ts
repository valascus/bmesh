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
 */
export const sameContent = (a: unknown, b: unknown, depth = 3): boolean => {
  if (Object.is(a, b)) return true;
  if (depth === 0 || typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const kind: unknown = Object.getPrototypeOf(a);
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  if (kind !== Object.getPrototypeOf(b) || (kind !== Object.prototype && !Array.isArray(a)))
    return false;
  const keys = Object.keys(a) as (keyof typeof a)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameContent(a[key], b[key], depth - 1))
  );
};
