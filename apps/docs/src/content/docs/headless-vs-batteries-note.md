---
title: Headless vs batteries-included
summary: Which packages to take, in a few lines.
group: concepts
order: 5
---

| Question       | Headless                                                 | Batteries-included                                                                                  |
| -------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Packages       | `@bmesh/core`, `@bmesh/react`                            | also `@bmesh/base-ui` (with `@base-ui/react`) and `@bmesh/themes`                                   |
| You get        | The grid, its keyboard, sorting by header, slots, events | `<DataGrid>`: header menus, filters, the selection bar, the context menu, the confirm dialog, looks |
| You draw       | Every control, in your own design system                 | Nothing, until you want one part your way                                                           |
| Choose it when | The app has its own controls and styles                  | The page should work today                                                                          |

It is not a choice for ever: each part of `<DataGrid>` can be `false` or your own function ([Parts](../data-grid/#parts)),
and the controls of `@bmesh/base-ui` can be used one by one. Both are compared live on the
[headless vs batteries-included](../headless-vs-batteries/) page.
