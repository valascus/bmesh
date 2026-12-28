---
"@bmesh/core": patch
"@bmesh/react": patch
---

A total of one currency has the symbol of its column, as the cells do: "€1,269.90" where the footer said "1,269.90" and a group row "EUR 1,269.90". A negative total keeps its minus, U+2212. With several currencies in one total nothing changes, and neither where the column has a `formatValue` or no `currency`. `renderTotal` and `formatTotal` give the lines that they gave, without a symbol. An aggregation of your own on a summed column is shown as an amount in the group rows, not as "1269.90".
