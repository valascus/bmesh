---
title: Request scheduler
summary: One app-owned RequestScheduler shared by every grid on a route, with priorities and per-owner cancellation.
group: reference
order: 31
---

`@bmesh/core` owns the `RequestScheduler`; `@bmesh/adapter-kit` re-exports it. The app creates one
instance per route and shares it across grids and its own grid-adjacent fetches, so a single
concurrency cap holds for the whole page (D-8).

## Rules

- At most `maxConcurrent` tasks run at once.
- Queued tasks start in `FetchPriority` order: `visible`, `interactive`, `group-expand`,
  `overscan`, `prefetch`, `aux`.
- Within one priority, owners are served round-robin (`fairness: "round-robin-by-owner"`, the
  default). `fairness: "fifo"` keeps plain arrival order.
- A queued task whose `signal` aborts is removed without taking a slot, and its promise rejects
  with `SchedulerCancelledError`.
- `cancelOwner(owner)` rejects that owner's queued tasks with `SchedulerCancelledError` and aborts
  its running tasks. A running task that ignores the abort frees its slot when it settles.
- The scheduler uses no timers. Tasks queued in one synchronous turn start together in one
  microtask, ordered by priority and fairness; later completions refill slots immediately.
- Never call `schedule()` from inside a scheduled task: at the cap it deadlocks.

## Two grids sharing one scheduler

Grid wiring (`createGrid({ requestScheduler })`) lands with the fetch policy; the scheduler itself
works on its own today.

```ts
import {
  createRequestScheduler,
  SchedulerCancelledError,
  type FetchPriority,
  type RequestScheduler,
  type ScheduleOptions,
} from "@bmesh/adapter-kit";

// One cap for the whole route: both panes and the app's aux fetches share it.
const requestScheduler: RequestScheduler = createRequestScheduler({
  maxConcurrent: 5,
  fairness: "round-robin-by-owner",
});

// Each grid passes its own owner token; the scheduler cancels and balances by owner.
const paneA = {};
const paneB = {};

const fetchBlock = async (owner: object, priority: FetchPriority, url: string) => {
  const controller = new AbortController();
  const options: ScheduleOptions = { owner, priority, signal: controller.signal, label: url };
  try {
    return await requestScheduler.schedule(async (signal) => {
      const response = await fetch(url, { signal });
      return response.json();
    }, options);
  } catch (error) {
    if (error instanceof SchedulerCancelledError) {
      return undefined; // dropped before it started: not an error state
    }
    throw error;
  }
};

// Pane A expands 200 groups while pane B scrolls: B's visible blocks start before A's
// queued group-expand tasks.
void fetchBlock(paneA, "group-expand", "/api/pane-a/group/1");
void fetchBlock(paneB, "visible", "/api/pane-b/block/0");

// Unmounting pane A drops its queued tasks and aborts its running ones; pane B is unaffected.
requestScheduler.cancelOwner(paneA);

console.log(requestScheduler.getMetrics()); // { running, queued, maxConcurrent }
```
