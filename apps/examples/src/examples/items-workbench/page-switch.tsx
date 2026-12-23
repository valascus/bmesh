const PAGES = { "items-workbench": "Items", "close-summary": "Close summary" } as const;

/** From one reference page to the other: a load, so what was open closes, and the look goes along (R-PRO-49). */
export const PageSwitch = ({ current }: { current: keyof typeof PAGES }) => (
  <nav aria-label="Reference pages" className="reference-pages">
    {(Object.keys(PAGES) as (keyof typeof PAGES)[]).map((id) => (
      <a key={id} href={`?example=${id}`} aria-current={id === current ? "page" : undefined}>
        {PAGES[id]}
      </a>
    ))}
  </nav>
);
