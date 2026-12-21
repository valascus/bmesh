---
"@bmesh/finance": minor
"@bmesh/themes": minor
---

Add the Close-summary progress primitives to `@bmesh/finance`: `SegmentBar` (4x80 px, auto/manual/tagged parts, 2 px minimum), `StepBar` (one segment per step, 4 px minimum, no bar above 16 steps), pure caption helpers `matchCaption` (floored %, ">99% matched", OD-7 `countTaggedAsMatched` option, exact `sortValue`) and `signOffCaption`, the Due helpers `resolveDue`/`isOverdue` with an injected clock and `nextMidnight`/`msUntilNextMidnight` for a refresh timer, `MoneyCell`, `VarianceList`, `MatchBarLegend`/`SignOffLegend` with distinct accessible names, and composite `MatchCell`/`SignOffCell`/`DueCell`. Strings go through a finance message catalog with CLDR plurals (`financeProgressMessages`). `@bmesh/themes/finance.css` gains the bar, legend and Due styles.
