---
"@bmesh/themes": minor
"@bmesh/base-ui": patch
---

With a theme, the filter button in a column header is a funnel of 24 by 24px instead of the word "Filter", so
narrow columns show their whole title. While a filter is on the column the funnel is full and in the accent
colour (`data-bmesh-filtered` on the button). Its accessible name stays, and without a theme so does the word. The
theming page says how to bring the word back.
