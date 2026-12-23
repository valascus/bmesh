# @bmesh/i18n-i18next

**Tier: Optional integration.** A thin bridge between
[i18next](https://www.i18next.com/) and a `@bmesh/core` grid. It resolves the core
message catalog (`BMESH_MESSAGE_KEYS`) through an i18next instance, pushes the
resolved strings into the grid with `GridApi.setMessages`, maps the active i18next
language to a BCP-47 locale with `GridApi.setLocale`, and keeps both in sync as the
user switches languages — without recreating the grid.

`i18next` is a **peer dependency** of this package only; `@bmesh/core`,
`@bmesh/react`, and `@bmesh/base-ui` never import it.

## Install

```sh
bun add @bmesh/i18n-i18next i18next
```

## Usage

```ts
import i18next from "i18next";
import { createGrid } from "@bmesh/core";
import { bindGridToI18next } from "@bmesh/i18n-i18next";

await i18next.init({
  lng: "de",
  resources: {
    de: { translation: { "grid.loading": "Zeilen werden geladen" } },
  },
});

const grid = createGrid({ adapter, getRowId });

// Push messages + locale now, then re-sync on every i18next `languageChanged`.
const dispose = bindGridToI18next(grid, i18next);

// Later, when the component unmounts:
dispose();
```

On bind, the grid receives every catalog key resolved through `i18next.t(key)`
and a locale derived from `i18next.language`. Flat keys become flat strings;
count-bearing keys become core CLDR variant records (see [Plurals](#plurals)).
On `languageChanged`, the bridge re-resolves the catalog and re-applies the new
locale. Mounted cells re-format imperatively via the core format-epoch fan-out.

Each lookup passes the core English default as i18next's `defaultValue`, so a key
your i18next resources do not define falls back to the `@bmesh/core` catalog
default instead of leaking the raw key string into the grid.

If `i18next.language` is still undefined when you bind (e.g. before `init()`
resolves), the bridge defaults the locale to `en-US` and re-syncs once the first
`languageChanged` fires — it does not throw.

## API

### `bindGridToI18next(api, i18n, opts?) => () => void`

Binds `api` to the i18next instance `i18n`. Returns a dispose function that
detaches the `languageChanged` listener.

| Option                | Type                           | Default               | Description                                                                   |
| --------------------- | ------------------------------ | --------------------- | ----------------------------------------------------------------------------- |
| `namespace`           | `string`                       | none                  | Read keys as `${namespace}:${key}`.                                           |
| `keyPrefix`           | `string`                       | none                  | Prefix keys as `${keyPrefix}.${key}` (applied before the namespace).          |
| `syncLocale`          | `boolean`                      | `true`                | When `false`, only messages are pushed; the grid locale is left untouched.    |
| `mapLanguageToLocale` | `(language: string) => string` | `mapLanguageToLocale` | Override how an i18next language is mapped to a BCP-47 locale.                |
| `catalog`             | `BMeshMessages`                | none                  | More texts to translate, with their defaults, e.g. `financeProgressMessages`. |

The catalogue of core does not hold the texts of `@bmesh/finance`. Hand them over, and they are read from i18next
too, under their own keys (`finance.value.none`, …):

```ts
import { financeProgressMessages } from "@bmesh/finance";

bindGridToI18next(grid, i18next, { catalog: financeProgressMessages });
```

The `messages` that you gave the grid stay: such a text is used where i18next has none for its key, and a key that
only your `messages` have is looked up as well. That also holds for a later `setMessages`, from the next language
change on.

### `mapLanguageToLocale(language: string): string`

Maps a bare language to a default-region BCP-47 tag (e.g. `"de"` → `"de-DE"`,
`"en"` → `"en-US"`). Already-regioned tags pass through unchanged
(e.g. `"pt-BR"` → `"pt-BR"`).

### `I18nextLike`

The minimal structural slice of an i18next instance the bridge reads
(`language`, `t`, `on`, optional `off`). Its `t` is typed as
`i18next`'s `TFunction` **or** a simpler `(key, options?) => string` wrapper, so
a full i18next instance is directly assignable — you can pass `i18next` straight
to `bindGridToI18next(grid, i18next)`. If you prefer not to expose the whole
instance, a hand-rolled slice or thin wrapper around `t`/`on`/`off` satisfies the
contract just as well.

## Plurals

Count-bearing keys (`grid.loadedRows`, `grid.selectedRows`, `grid.rangeSelected`,
`grid.copiedCells`, `grid.copiedCellsWithSkipped`, `grid.bulkActionRun`) ship in
`@bmesh/core` as CLDR variant records. Rather than flattening them with a single
`i18next.t(key)` call — which would permanently collapse every plural to one
form and defeat core's `Intl.PluralRules` resolution — the bridge resolves each
CLDR category active for the locale (via `Intl.PluralRules`) through
`i18next.t(key, { count })` and assembles a core variant record
(`{ one?, few?, many?, other, … }`). Placeholder tokens (`{rowCount}` etc.) are
**not** interpolated by the bridge: `count` selects the plural form while the
token survives for `@bmesh/core` to interpolate at announcement time.

The result keeps core's `Intl.PluralRules` path active, so both i18next users and
non-i18next consumers (which read the pushed variant records directly via
`resolveMessage`) get the correct plural form. Shops that do not use i18next at
all can instead store core CLDR variant records via `setMessages` directly.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[i18n](https://valascus.github.io/bmesh/i18n/) guide.
