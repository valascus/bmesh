---
"@bmesh/core": patch
---

Three rare faults of the selection while rows change. A Shift-range upwards that the limit ends inside a group left out the row nearest to it, and took one farther away, when a row came into that group while the range was read: it is an error now, and nothing is selected. A Shift-range whose first row left the cache while it was read, and whose rows changed, ticked the clicked row alone as if the anchor were stale: it is an error too, and the anchor stays for another try. And a row that was unticked under a select-all or in a ticked group, and that a live value took out of the filter, was taken off the count once more, which was said to be exact.
