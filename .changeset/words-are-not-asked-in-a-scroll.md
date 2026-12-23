---
"@bmesh/react": patch
---

A scroll frame no longer asks every row with actions, and every header cell, whether the language changed: they listen to a channel that only tells of another locale or other messages.
