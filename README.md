# bgrid

`bgrid` is an opinionated, framework-agnostic TypeScript data-grid for large datasets and finance workflows. It is usable **fully headless** (`@bgrid/core` + `@bgrid/react`) with **optional batteries** for default UI, themes, adapters, and integrations.

All `@bgrid/*` packages publish under the `@bgrid` npm scope and release together in fixed lockstep (see [`docs/RELEASING.md`](./docs/RELEASING.md)).

## Packages

### Required, neutral core

| Package        | Purpose                                                                        |
| -------------- | ------------------------------------------------------------------------------ |
| `@bgrid/core`  | Framework-agnostic grid contracts and runtime.                                 |
| `@bgrid/react` | React shell: structural CSS only, neutral slots/hooks/events. Peer-deps React. |

### Optional UI defaults

| Package          | Purpose                                                    |
| ---------------- | ---------------------------------------------------------- |
| `@bgrid/base-ui` | BaseUI-backed default controls (menus, dialogs, toolbars). |
| `@bgrid/themes`  | Visual themes, density, and print CSS.                     |
| `@bgrid/finance`   | Finance cells and column builders.                  |

### Optional adapters

| Package                                       | Purpose                                                           |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `@bgrid/adapter-kit`                          | Adapter authoring kit + `createCallbackAdapter` + contract suite. |
| `@bgrid/adapter-rest`                         | Generic REST adapter, built on the kit.                           |
| `@bgrid/adapter-devextreme-datasource-loader` | DevExtreme DataSourceLoader (loadOptions-over-HTTP) adapter.      |

### Optional integrations

| Package               | Purpose                                           |
| --------------------- | ------------------------------------------------- |
| `@bgrid/export-excel` | Excel (XLSX) export via ExcelJS.                  |
| `@bgrid/i18n-i18next` | i18next bridge for messages and locale.           |
| `@bgrid/multi-grid`   | Cross-grid coordination for finance views. |

## Getting started

```sh
npm install @bgrid/core @bgrid/react react react-dom
```

```tsx
import { BGrid, useGridApi } from "@bgrid/react";
import { InMemoryAdapter } from "@bgrid/core";
import "@bgrid/react/styles.css";

const columns = [{ id: "amount", field: "amount", type: "number" as const }];
const getRowId = (row: { id: string; amount: number }) => row.id;

const adapter = new InMemoryAdapter({ rows: [{ id: "1", amount: 42 }], columns, getRowId });
const api = useGridApi({ adapter, getRowId });

<BGrid api={api} />;
```

Add optional batteries (`@bgrid/themes`, `@bgrid/base-ui`, adapters, integrations) as you need them. See the [documentation](https://bgrid-io.github.io/bgrid/).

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
