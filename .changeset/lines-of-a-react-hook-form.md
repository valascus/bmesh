---
"@bmesh/editing": minor
---

`linesOf` of the new entry `@bmesh/editing/react-hook-form` connects a list of a react-hook-form to row mode. It takes
the form, the place of the list ("invoice.lines" too), the field that is the key of a line and the fields to check; the
types come from the form. It listens to the form only while a grid shows the lines. `react-hook-form` (7.90 or later) is
an optional peer dependency: the other entries do not need it.
