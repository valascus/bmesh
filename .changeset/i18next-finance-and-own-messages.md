---
"@bmesh/i18n-i18next": minor
---

`bindGridToI18next` keeps the `messages` that an app gave the grid. Before, it replaced them with the English defaults where i18next had no translation. Such a text is now what is shown for a key that i18next does not have.

New option `catalog`: more texts to translate, with their defaults. `catalog: financeProgressMessages` translates the cells of `@bmesh/finance`, which stayed English before.
