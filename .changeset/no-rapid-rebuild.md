---
"@bmesh/core": minor
---

Remove `detectRapidRebuild`, `DiagnosticsController.noteRebuild` and the `rapid-rebuild` kind of `DevWarning`: nothing ever gave that warning. `GroupTreeDisplayRow` has no `displayIndex` any more; it was the index that `locate` was asked for.
