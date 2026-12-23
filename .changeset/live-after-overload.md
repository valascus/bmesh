---
"@bmesh/core": patch
---

Live changes go on after a pause for too many of them. Before, a sort, a filter, or stop and start could come during that pause, most likely in a tab in the background, and then no live change showed any more. During the pause the queue does not grow either.
