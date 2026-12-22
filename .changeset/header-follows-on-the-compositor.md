---
"@bmesh/core": patch
"@bmesh/react": patch
---

Horizontal scrolling is cheaper: in browsers with scroll-driven animations the header follows the body
without script, and a horizontal scroll no longer plans or projects rows. Without a theme the grid now has
an opaque `Canvas` background, like its rows already had; any background you set on `.bmesh` wins.
Development warnings are dropped from production bundles.
