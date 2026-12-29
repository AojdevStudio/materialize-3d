---------------------------- MODULE DesignAccess ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES closing, sheet, list, pending, count, held
vars == <<closing, sheet, list, pending, count, held>>

Init == /\ closing = FALSE /\ sheet = FALSE /\ list = 0
        /\ pending = FALSE /\ count = "unknown" /\ held = TRUE

Open == /\ ~sheet /\ (~closing \/ Mutant = "forget")
        /\ sheet' = TRUE /\ UNCHANGED <<closing, list, pending, count, held>>

Close == /\ sheet /\ sheet' = FALSE
         /\ UNCHANGED <<closing, list, pending, count, held>>

Forget == /\ ~sheet /\ ~closing /\ closing' = TRUE
          /\ UNCHANGED <<sheet, list, pending, count, held>>

\* The first list has no part count. The next list supplies a newer count.
List == /\ ~closing /\ list < 2 /\ list' = list + 1
        /\ held' = (Mutant = "wait" /\ list = 0)
        /\ pending' = (pending \/ list = 0)
        /\ count' = IF list = 0 THEN "unknown" ELSE "new"
        /\ UNCHANGED <<closing, sheet>>

Files == /\ pending /\ pending' = FALSE
         /\ count' = IF ~closing /\ (list = 1 \/ Mutant = "late") THEN "old" ELSE count
         /\ UNCHANGED <<closing, sheet, list, held>>

Spec == Init /\ [][Open \/ Close \/ Forget \/ List \/ Files]_vars
NoOpenDuringForget == closing => ~sheet
RolesReleaseSend == list > 0 => ~held
NewestCount == list = 2 => count = "new"
=============================================================================
