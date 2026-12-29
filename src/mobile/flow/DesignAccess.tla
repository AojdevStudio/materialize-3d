---------------------------- MODULE DesignAccess ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES closing, sheet, list, pending, count, held, library
vars == <<closing, sheet, list, pending, count, held, library>>

Init == /\ closing = FALSE /\ sheet = FALSE /\ list = 0
        /\ pending = FALSE /\ count = "unknown" /\ held = TRUE /\ library = FALSE

Open == /\ ~sheet /\ (~closing \/ Mutant = "forget")
        /\ sheet' = TRUE /\ UNCHANGED <<closing, list, pending, count, held, library>>

Close == /\ sheet /\ sheet' = FALSE
         /\ UNCHANGED <<closing, list, pending, count, held, library>>

Forget == /\ ~sheet /\ ~closing /\ closing' = TRUE
          /\ UNCHANGED <<sheet, list, pending, count, held, library>>

\* The first list has no part count. The next list supplies a newer count.
List == /\ ~closing /\ list < 2 /\ list' = list + 1
        /\ held' = (Mutant = "wait" /\ list = 0)
        /\ pending' = (pending \/ list = 0)
        /\ count' = IF list = 0 THEN "unknown" ELSE "new"
        /\ UNCHANGED <<closing, sheet, library>>

Files(result) == /\ pending /\ pending' = FALSE
                 /\ count' = IF ~closing /\ (list = 1 \/ Mutant = "late") THEN result ELSE count
                 /\ UNCHANGED <<closing, sheet, list, held, library>>

VisitLibrary == /\ ~closing /\ ~sheet /\ list > 0 /\ ~library
                /\ library' = TRUE
                /\ UNCHANGED <<closing, sheet, list, pending, count, held>>

Grid == CASE count = "none" -> "empty"
          [] count \in {"old", "new"} -> "model"
          [] count = "unknown" /\ Mutant = "empty" -> "empty"
          [] OTHER -> IF pending THEN "loading" ELSE "retry"

Next == Open \/ Close \/ Forget \/ List \/ VisitLibrary
        \/ (\E result \in {"old", "none", "unknown"} : Files(result))
Spec == Init /\ [][Next]_vars
ConfirmedEmpty == library /\ ~closing /\ Grid = "empty" => count = "none"
NoOpenDuringForget == closing => ~sheet
RolesReleaseSend == list > 0 => ~held
NewestCount == list = 2 => count = "new"
=============================================================================
