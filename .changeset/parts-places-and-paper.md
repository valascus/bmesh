---
"@bmesh/base-ui": patch
"@bmesh/react": patch
---

The column menu offers "Clear all sorts" only when the adapter sorts. The confirm dialog and the filter popover go into `portalContainer` and read the direction of their grid; a right-to-left dialog stands in the middle. When a filter chip goes away with the focus in it, the grid gets the focus. Print leaves out the toolbar, the select-all banner and the buttons of the header. New class `bmesh-selection-room` keeps the line of the bulk bar and the banner at one height.
