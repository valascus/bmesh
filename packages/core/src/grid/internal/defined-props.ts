/**
 * The given properties without the undefined ones: `exactOptionalPropertyTypes` tells an absent
 * property from one that is present and undefined, and so do the canonical keys and `getState`.
 */
export const definedProps = <T extends object>(
  props: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) if (value !== undefined) out[key] = value;
  return out as { [K in keyof T]?: Exclude<T[K], undefined> };
};
