---- MODULE Probe ----
\* A probe model for the pr-kit Flow gate. Never merged.
EXTENDS Naturals
CONSTANT Limit
VARIABLE x
Init == x = 0
Next == x < 3 /\ x' = x + 1
Spec == Init /\ [][Next]_x
Small == x < Limit
====
