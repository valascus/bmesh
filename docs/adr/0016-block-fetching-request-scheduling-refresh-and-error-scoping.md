# Block fetching, request scheduling, refresh and error scoping

Status: Proposed. **Owned by P3** (`docs/plans/2026-12-21-phase-v2-03-fetch-policy-scheduler.md`), which writes the body and moves it to Accepted. Source: master plan `the v2 plan` D-7, D-8, D-27, D-28.

This file exists so that the D-7 amendment below has a home before P3 starts. P3 completes the decisions on block alignment, the request scheduler, refresh scoping and error scoping, and must keep the amendment.

## Amendment 2026-12-21 (council v2-budgets r2, owner sign-off): D-7 prefetch

D-7's "prefetch 1 block in scroll direction" is replaced by:

> prefetch in the scroll direction; one request may span contiguous missing blocks up to the adapter's declared maximum page (default one block), and on a sequential scroll the read-ahead fills one request.

Why: PF-VS (master plan §10.6) requires bmesh to be at least as good as another grid on requests. For a ~1,000-row scroll at 100 ms latency bmesh issued 26 requests and another grid 2, because exact-gap planning issues a small request almost every scroll frame. Strategy for P3:

- block alignment, plus coalescing contiguous missing blocks into one request up to the adapter's declared maximum page;
- speed-scaled read-ahead;
- both hosts get the same page size in the perf harness.

The target is to at least tie on request count (counts may tie) and to win or tie on rows fetched and time to real rows. PF-VS requests gate at P3 exit. Record: `docs/benchmarks/council-v2-budgets/r2-outcome.md`.
