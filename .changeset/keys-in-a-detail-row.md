---
"@bmesh/react": patch
---

What has the focus in a detail row keeps its keys: Enter, Space, Home, End and the arrows acted on the grid's focused cell from an element with a `tabindex`, a `<summary>` or a text edited in place. The grid also no longer pulls the focus out of a detail row when its rows change, so a live update does not end the typing in a field there. A grid in a detail row keeps its cells to itself. Ctrl+C on an element there no longer copies the grid's cells.
