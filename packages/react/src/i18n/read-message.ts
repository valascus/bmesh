import type { BMeshMessages } from "@bmesh/core";

/**
 * Read a UI label from a {@link BMeshMessages} record by raw key, flattening a CLDR variant record
 * to its `other` form (these `(key, fallback)` reader sites resolve non-count UI labels, so `other`
 * is the correct flat string). Returns `fallback` when the key is absent. Keeps the public
 * `MessageReader` `(key, fallback) => string` contract intact for arbitrary consumer-registered
 * keys while tolerating the widened `BMeshMessages` value type (T0.6).
 */
export const readMessage = (
  messages: BMeshMessages | undefined,
  key: string,
  fallback: string,
): string => {
  const value = messages?.[key];
  if (value === undefined) return fallback;
  return typeof value === "string" ? value : value.other;
};
