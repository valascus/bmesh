---
"@bmesh/core": minor
"@bmesh/finance": patch
"@bmesh/react": patch
---

Negative money has one sign, the minus U+2212 of `formatMoney`: the default text of a `currency` column and the money and variance cells of `@bmesh/finance` had a hyphen. What leaves the page as data is as before: the clipboard without `cellCopy()` and a file with `values: "formatted"` get a hyphen, which a spreadsheet reads. A test of yours that looks for "-£5.00" on screen looks for "−£5.00" now.
