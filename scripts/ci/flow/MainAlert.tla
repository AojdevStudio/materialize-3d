----------------------------- MODULE MainAlert -----------------------------
(* Two pushes to one workflow can finish in either order. A completion      *)
(* replaces any waiting event. A running check keeps its snapshot until     *)
(* it writes the issue, then the next check reads the runs again.           *)
EXTENDS Naturals

CONSTANT Mutant
Runs == {1, 2}
VARIABLES result, waiting, check, issueOpen
vars == <<result, waiting, check, issueOpen>>

Init ==
  /\ result = [i \in Runs |-> "pending"]
  /\ waiting = 0
  /\ check = "idle"
  /\ issueOpen = FALSE

Finish(i) ==
  /\ result[i] = "pending"
  /\ \E outcome \in {"success", "failure", "cancelled"} :
       result' = [result EXCEPT ![i] = outcome]
  /\ waiting' = i
  /\ UNCHANGED <<check, issueOpen>>

Deciding ==
  IF Mutant = "Event" THEN waiting
  ELSE IF result[2] # "pending" /\ ~(Mutant = "Cancelled" /\ result[2] = "cancelled") THEN 2
  ELSE IF result[1] \in {"failure", "success"} THEN 1 ELSE 0

Read ==
  /\ waiting # 0 /\ check = "idle"
  /\ check' = IF Deciding = 0 \/ result[Deciding] = "success" THEN "close" ELSE "open"
  /\ waiting' = 0
  /\ UNCHANGED <<result, issueOpen>>

Write ==
  /\ check # "idle"
  /\ issueOpen' = (check = "open")
  /\ check' = "idle"
  /\ UNCHANGED <<result, waiting>>

Spec == Init /\ [][(\E i \in Runs : Finish(i)) \/ Read \/ Write]_vars

ReportsLatest ==
  (\A i \in Runs : result[i] # "pending") /\ waiting = 0 /\ check = "idle"
    => (issueOpen <=> result[2] # "success")
==============================================================================
