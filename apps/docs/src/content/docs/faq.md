---
title: FAQ
summary: Common questions about scope, batteries, adapters, and accessibility.
group: start
order: 2
---

## Is bgrid usable without any styling?

Yes. `@bgrid/core` + `@bgrid/react` render a fully functional grid with structural CSS only.
See the [headless example](./headless-vs-batteries).

## Do I have to use BaseUI?

No. `@bgrid/base-ui` is an optional battery. `@bgrid/react` never imports BaseUI.

## How do I connect my own backend?

Implement the `Adapter` contract from `@bgrid/core`, or use `@bgrid/adapter-kit` to do the
plumbing. The shipped `@bgrid/adapter-rest` and `@bgrid/adapter-devextreme-datasource-loader`
adapters are built on the kit.

## Is the grid accessible?

The shell implements the WAI-ARIA Data Grid pattern and is verified with `@axe-core/playwright`
in CI on every example fixture.
