import type { ComponentType } from "react";

export interface ExampleDefinition {
  /** Stable kebab-case id used in routes, the manifest, and docs islands. */
  readonly id: string;
  /** Human-readable example title. */
  readonly title: string;
  /** One-sentence description rendered above the example. */
  readonly summary: string;
  /** True when the example mounts optional batteries (@hbfs-grid/themes, @hbfs-grid/base-ui). */
  readonly usesBatteries: boolean;
  /** The React component rendered by both apps/examples and apps/docs. */
  readonly component: ComponentType;
}

export type ExampleManifest = readonly ExampleDefinition[];
