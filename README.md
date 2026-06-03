# hbfs-grid

`hbfs-grid` is an opinionated, framework-agnostic TypeScript data-grid for large datasets and finance workflows. It is usable **fully headless** (`@hbfs-grid/core` + `@hbfs-grid/react`) with **optional batteries** for default UI, themes, adapters, and integrations.

All `@hbfs-grid/*` packages publish under the `@hbfs-grid` npm scope and release together in fixed lockstep (see [`docs/RELEASING.md`](./docs/RELEASING.md)).

## Packages

### Required, neutral core

| Package            | Purpose                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| `@hbfs-grid/core`  | Framework-agnostic grid contracts and runtime.                                 |
| `@hbfs-grid/react` | React shell: structural CSS only, neutral slots/hooks/events. Peer-deps React. |

### Optional UI defaults

| Package              | Purpose                                                    |
| -------------------- | ---------------------------------------------------------- |
| `@hbfs-grid/base-ui` | BaseUI-backed default controls (menus, dialogs, toolbars). |
| `@hbfs-grid/themes`  | Visual themes, density, and print CSS.                     |
| `@hbfs-grid/finance`   | Finance cells and column builders.                  |

### Optional adapters

| Package                                           | Purpose                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `@hbfs-grid/adapter-kit`                          | Adapter authoring kit + `createCallbackAdapter` + contract suite. |
| `@hbfs-grid/adapter-rest`                         | Generic REST adapter, built on the kit.                           |
| `@hbfs-grid/adapter-devextreme-datasource-loader` | DevExtreme DataSourceLoader (loadOptions-over-HTTP) adapter.      |

### Optional integrations

| Package                   | Purpose                                           |
| ------------------------- | ------------------------------------------------- |
| `@hbfs-grid/export-excel` | Excel (XLSX) export via ExcelJS.                  |
| `@hbfs-grid/i18n-i18next` | i18next bridge for messages and locale.           |
| `@hbfs-grid/multi-grid`   | Cross-grid coordination for finance views. |

## Getting started

```sh
npm install @hbfs-grid/core @hbfs-grid/react react react-dom
```

```tsx
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { InMemoryAdapter } from "@hbfs-grid/core";
import "@hbfs-grid/react/styles.css";

const columns = [{ id: "amount", field: "amount", type: "number" as const }];
const getRowId = (row: { id: string; amount: number }) => row.id;

const adapter = new InMemoryAdapter({ rows: [{ id: "1", amount: 42 }], columns, getRowId });
const api = useGridApi({ adapter, getRowId });

<HBFSGrid api={api} />;
```

Add optional batteries (`@hbfs-grid/themes`, `@hbfs-grid/base-ui`, adapters, integrations) as you need them. See the [documentation](https://hbfs-grid-io.github.io/hbfs-grid/).

## Why "hbfs-grid"?

Glad you asked. **HBFS** = **Harder, Better, Faster, Stronger** — yes, the Daft Punk track. _"Work it harder, make it better, do it faster, makes us stronger."_ It turns out that is also a shockingly accurate spec for a data grid:

- **Harder** — virtualization pushed harder, so it shrugs off more rows than it has any right to.
- **Better** — accessibility that is actually wired up (`grid`/`treegrid` roles, live regions, the works).
- **Faster** — renders that get out of the way instead of stuttering.
- **Stronger** — a strict, strongly-typed contract that catches your mistakes before your users do.

No robots were harmed in the naming of this grid. (We did, however, play the song on loop.)

## Apps

| App             | Purpose                                                      |
| --------------- | ------------------------------------------------------------ |
| `apps/examples` | Vite-ready examples harness.                                 |
| `apps/docs`     | Astro-ready documentation site with Markdown source content. |

## Commands

```sh
bun install
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:watch
bun run test:coverage
bun run test:browser
bun run build
bun run ci
bun run changeset
```

## Architecture

- [Project context and glossary](./CONTEXT.md)
- [ADR-0001: Headless core with framework shells](./docs/adr/0001-headless-core-with-framework-shells.md)
- [ADR-0005: Structural CSS with separate themes package](./docs/adr/0005-structural-css-with-separate-themes-package.md)
- [ADR-0007: v1 finance readiness and deferred features](./docs/adr/0007-v1-finance-readiness-and-deferred-features.md)
- [Releasing & versioning](./docs/RELEASING.md)
