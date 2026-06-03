import { createElement } from "react";
import { getExampleById } from "@examples/examples/manifest";

export interface ExampleIslandProps {
  id: string;
}

/**
 * A thin React island that resolves a manifest id to its shared example component and renders it.
 * The manifest (`apps/examples/src/examples/manifest.ts`) is the single source of truth shared with
 * the `apps/examples` Playwright fixtures via the `@examples` Vite alias, so a doc embed and its
 * fixture render byte-identical UI.
 */
export const ExampleIsland = ({ id }: ExampleIslandProps) => {
  const example = getExampleById(id);
  if (!example) {
    return <p role="alert">Unknown example: {id}</p>;
  }
  return createElement(example.component);
};
