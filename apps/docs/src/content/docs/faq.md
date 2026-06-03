---
title: FAQ
summary: Common questions about scope, batteries, adapters, and accessibility.
group: start
order: 2
---

## Is hbfs-grid usable without any styling?

Yes. `@hbfs-grid/core` + `@hbfs-grid/react` render a fully functional grid with structural CSS only.
See the [headless example](./headless-vs-batteries).

## Do I have to use BaseUI?

No. `@hbfs-grid/base-ui` is an optional battery. `@hbfs-grid/react` never imports BaseUI.

## How do I connect my own backend?

Implement the `Adapter` contract from `@hbfs-grid/core`, or use `@hbfs-grid/adapter-kit` to do the
plumbing. The shipped `@hbfs-grid/adapter-rest` and `@hbfs-grid/adapter-devextreme-datasource-loader`
adapters are built on the kit.

## Is the grid accessible?

The shell implements the WAI-ARIA Data Grid pattern and is verified with `@axe-core/playwright`
in CI on every example fixture.
