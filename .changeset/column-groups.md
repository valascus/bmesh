---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/themes": minor
"@bmesh/editing": patch
---

New: headers over groups of columns. `columnGroups: columnGroups([{ id: "bank", header: "Bank", columns: ["date", "ref", "amount"] }])` puts a row above the column headers, with a header over each unbroken run of the visible columns of a group. Users move, hide, pin and resize each column as before. The option follows its prop and reads no rows, `renderLabel` draws a label of your own, and the arrow keys and screen readers reach the groups. A grid without the option looks and works as it did, and does not bundle the code.
