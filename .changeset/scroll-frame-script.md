---
"@bmesh/react": patch
---

A vertical scroll takes about a quarter less script per frame. A frame looks for nested tab stops in the row that enters, and in the whole grid once the scroll rests or when Tab is pressed. Rows that stay or leave are no longer written.
