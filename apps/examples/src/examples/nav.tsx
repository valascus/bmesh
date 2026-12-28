import type { ExampleDefinition } from "./types";

export interface ExamplesNavProps {
  /** All manifest examples, in manifest order. */
  examples: readonly ExampleDefinition[];
  /** The id of the currently mounted example (so the active link can be marked). */
  activeId: string;
}

interface NavGroup {
  heading: string;
  items: readonly ExampleDefinition[];
}

/**
 * Split the manifest into the two batteries vs headless buckets the docs site uses. The single
 * `headless-unstyled` baseline gets its own group; everything else mounts the themed shell.
 */
const groupExamples = (examples: readonly ExampleDefinition[]): readonly NavGroup[] => {
  const batteries = examples.filter((example) => example.usesBatteries);
  const headless = examples.filter((example) => !example.usesBatteries);
  const groups: NavGroup[] = [];
  if (batteries.length > 0) groups.push({ heading: "Batteries-included", items: batteries });
  if (headless.length > 0) groups.push({ heading: "Headless", items: headless });
  return groups;
};

const isSample = (id: string): boolean => id.startsWith("sample-");

/**
 * One link for the samples of the docs; a page that shows one lists them all. The bar keeps its height so:
 * the specs put a grid into small windows below it.
 */
const withOneSample = (
  examples: readonly ExampleDefinition[],
  activeId: string,
): readonly ExampleDefinition[] => {
  if (isSample(activeId)) return examples;
  const first = examples.find(({ id }) => isSample(id));
  return examples.flatMap((example) =>
    example === first ? { ...example, title: "Samples" } : isSample(example.id) ? [] : example,
  );
};

/**
 * Accessible top-bar navigation listing every manifest example as a real `<a href="?example=…">`
 * link, grouped batteries vs headless and highlighting the active entry. It is a `<nav>` landmark
 * (labelled "Examples") rendered as chrome above the `<main>` that mounts the selected example, so
 * the a11y/axe specs keep a single main landmark and discernible, contrast-safe link text. A top
 * bar (not a sidebar) keeps `<main>` full-width so the themes element screenshots stay identical.
 */
export const ExamplesNav = ({ examples, activeId }: ExamplesNavProps) => {
  const groups = groupExamples(withOneSample(examples, activeId));
  return (
    <nav className="examples-nav" aria-label="Examples">
      {/* Distinct from the ExampleShell <h1> "bmesh examples" so the smoke spec's
          getByText("bmesh examples") stays a single, unambiguous match. */}
      <p className="examples-nav-title">bmesh demos</p>
      {groups.map((group) => (
        <div key={group.heading} className="examples-nav-group">
          <p className="examples-nav-group-heading" id={`examples-nav-${group.heading}`}>
            {group.heading}
          </p>
          <ul className="examples-nav-list" aria-labelledby={`examples-nav-${group.heading}`}>
            {group.items.map((example) => {
              const isActive = example.id === activeId;
              return (
                <li key={example.id}>
                  <a
                    className="examples-nav-link"
                    href={`?example=${example.id}`}
                    aria-current={isActive ? "page" : undefined}
                    data-active={isActive ? "" : undefined}
                  >
                    {example.title}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
};
