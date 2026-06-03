# bgrid

`bgrid` is an opinionated, framework-agnostic TypeScript data-grid for large datasets and finance workflows. The repository has completed the Phase 2 headless core runtime and is preparing the Phase 3 React rendering shell.

## Packages

| Package                                       | Purpose                                                     |
| --------------------------------------------- | ----------------------------------------------------------- |
| `@bgrid/core`                                 | Framework-agnostic grid contracts and runtime.              |
| `@bgrid/react`                                | React shell and future BaseUI-backed subpath primitives.    |
| `@bgrid/themes`                               | Standalone visual themes and print CSS.                     |
| `@bgrid/multi-grid`                           | Cross-grid coordination for finance views.           |
| `@bgrid/finance`                                | Account-focused helpers and cell renderers.          |
| `@bgrid/export-excel`                         | Excel export integration with ExcelJS as a peer dependency. |
| `@bgrid/adapter-rest`                         | REST adapter package.                                       |
| `@bgrid/adapter-devextreme-datasource-loader` | DevExtreme DataSource-loader adapter package.               |
| `@bgrid/i18n-i18next`                         | i18next bridge package.                                     |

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
