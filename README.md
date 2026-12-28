# bmesh

`bmesh` is an opinionated, framework-agnostic TypeScript data-grid for large datasets and finance workflows. It is usable **fully headless** (`@bmesh/core` + `@bmesh/react`) with **optional batteries** for default UI, themes, adapters, and integrations.

All `@bmesh/*` packages publish under the `@bmesh` npm scope and release together in fixed lockstep (see [`docs/RELEASING.md`](./docs/RELEASING.md)).

## Packages

### Required, neutral core

| Package        | Purpose                                                                        |
| -------------- | ------------------------------------------------------------------------------ |
| `@bmesh/core`  | Framework-agnostic grid contracts and runtime.                                 |
| `@bmesh/react` | React shell: structural CSS only, neutral slots/hooks/events. Peer-deps React. |

### Optional UI defaults

| Package          | Purpose                                                    |
| ---------------- | ---------------------------------------------------------- |
| `@bmesh/base-ui` | BaseUI-backed default controls (menus, dialogs, toolbars). |
| `@bmesh/themes`  | Visual themes, density, and print CSS.                     |
| `@bmesh/finance` | Finance cells and column builders.                         |

### Optional adapters

| Package                                       | Purpose                                                           |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `@bmesh/adapter-kit`                          | Adapter authoring kit + `createCallbackAdapter` + contract suite. |
| `@bmesh/adapter-rest`                         | Generic REST adapter, built on the kit.                           |
| `@bmesh/adapter-devextreme-datasource-loader` | DevExtreme DataSourceLoader (loadOptions-over-HTTP) adapter.      |

### Optional integrations

| Package               | Purpose                                             |
| --------------------- | --------------------------------------------------- |
| `@bmesh/editing`      | Editing cells, new items above the list, and paste. |
| `@bmesh/export-excel` | Excel (XLSX) export via ExcelJS.                    |
| `@bmesh/i18n-i18next` | i18next bridge for messages and locale.             |
| `@bmesh/multi-grid`   | Linked tables: column layout and horizontal scroll. |

## Getting started

```sh
npm install @bmesh/core @bmesh/react react react-dom
```

```tsx
import { BMesh, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";

interface Payment {
  id: string;
  payee: string;
  due: string;
  amount: string; // money as a decimal text: no float on the way
}

const rows: readonly Payment[] = [
  { id: "p1", payee: "Northwind", due: "2027-01-08", amount: "1250.00" },
  { id: "p2", payee: "Fabrikam", due: "2027-01-15", amount: "80.10" },
  { id: "p3", payee: "Contoso", due: "2027-02-01", amount: "19.90" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "due", type: "date", header: "Due", width: 140 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    <BMesh
      adapter={adapter}
      columns={columns}
      getRowId={getRowId}
      aria-label="Payments"
      style={{ height: 400 }}
    />
  );
};
```

The grid takes its height from `style` or from its container, and new `rows` are shown as changes: the selection
and the scroll stay. Next, one page per task: [a server](https://valascus.github.io/bmesh/server-data/),
[select, filter, group and total](https://valascus.github.io/bmesh/select-and-total/),
[edit a cell](https://valascus.github.io/bmesh/edit-a-cell/) and
[everything together](https://valascus.github.io/bmesh/everything-together/). Start at
[Getting started](https://valascus.github.io/bmesh/getting-started/).

Add optional batteries (`@bmesh/themes`, `@bmesh/base-ui`, adapters, integrations) as you need them. See the [documentation](https://valascus.github.io/bmesh/).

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
- [ADR-0007: finance readiness and deferred features](./docs/adr/0007-finance-readiness-and-deferred-features.md)
- [ADR-0025: Editing seams and the editing package](./docs/adr/0025-editing-seams-and-the-editing-package.md)
- [Releasing & versioning](./docs/RELEASING.md)
