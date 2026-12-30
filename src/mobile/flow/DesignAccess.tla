---------------------------- MODULE DesignAccess ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES closing, sheet, check, pending, ready
vars == <<closing, sheet, check, pending, ready>>

Init == /\ closing = FALSE /\ sheet = FALSE /\ check = 0
        /\ pending = {} /\ ready = FALSE

\* Opening the sheet or reconnecting invalidates an earlier capability check.
Check == /\ check < 2 /\ (~closing \/ Mutant = "forget")
         /\ sheet' = TRUE /\ check' = check + 1
         /\ pending' = pending \cup {check + 1} /\ ready' = FALSE
         /\ UNCHANGED closing

Close == /\ sheet /\ sheet' = FALSE /\ ready' = FALSE
         /\ UNCHANGED <<closing, check, pending>>

Forget == /\ ~sheet /\ ~closing /\ closing' = TRUE
          /\ UNCHANGED <<sheet, check, pending, ready>>

\* Only the first connection supports starting a design.
Answer(n) == /\ n \in pending /\ pending' = pending \ {n}
             /\ ready' = IF sheet /\ (n = check \/ Mutant = "late") THEN n = 1 ELSE ready
             /\ UNCHANGED <<sheet, closing, check>>

Next == Check \/ Close \/ Forget \/ (\E n \in pending : Answer(n))
Spec == Init /\ [][Next]_vars
NoOpenDuringForget == closing => ~sheet
CurrentPermission == ready => sheet /\ check = 1 /\ check \notin pending
=============================================================================
