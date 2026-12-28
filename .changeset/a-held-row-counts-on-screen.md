---
"@bmesh/core": patch
---

A flat list follows a shift only when more than half of the rows on screen have it. A saved row that is drawn while no loaded page has it counts as one of them now, so the view no longer moves by a place when just half of the rows did.
