import type { ComponentType } from "react";
import { DEFAULT_EXAMPLE_KEY, examples, resolveExample } from "./manifest";

// The example manifest (`./manifest`) is the single source of truth. This module derives the
// `?example=<key>` -> component registry from it so the harness router and the docs islands never
// diverge. Re-export the manifest helpers so existing imports keep working.
export { DEFAULT_EXAMPLE_KEY, resolveExample };

/** `?example=<key>` -> example component, derived from the manifest. */
export const exampleRegistry: Record<string, ComponentType> = Object.fromEntries(
  examples.map((example) => [example.id, example.component]),
);
