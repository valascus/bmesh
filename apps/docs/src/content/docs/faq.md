---
title: FAQ
summary: Common questions about scope, batteries, adapters, and accessibility.
group: start
order: 2
---

## Is bmesh usable without any styling?

Yes. `@bmesh/core` + `@bmesh/react` render a fully functional grid with structural CSS only.
See the [headless example](../headless-vs-batteries/).

## Do I have to use BaseUI?

No. `@bmesh/base-ui` is an optional battery. `@bmesh/react` never imports BaseUI.

## How do I connect my own backend?

Implement the `Adapter` contract from `@bmesh/core`, or use `@bmesh/adapter-kit` to do the
plumbing. The shipped `@bmesh/adapter-rest` and `@bmesh/adapter-devextreme-datasource-loader`
adapters are built on the kit.

## Is the grid accessible?

The shell implements the WAI-ARIA Data Grid pattern and is verified with `@axe-core/playwright`
in CI on every example fixture.
