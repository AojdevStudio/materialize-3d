----------------------------- MODULE MainAlert -----------------------------
(* Two pushes to one workflow. The second can come before or after the     *)
(* first run ends, and the runs can finish in either order. GitHub reports *)
(* a run that a newer push cancelled and a run that timed out in the same  *)
(* way. Another workflow can also finish at any time. Each completion      *)
(* replaces any waiting event. A running check keeps its snapshot until it *)
(* writes the issue, then the next check reads the runs again.             *)
EXTENDS Naturals

CONSTANT Mutant
Runs == {1, 2}
Other == 3      \* a completion of another workflow
VARIABLES result, waiting, check, issueOpen
vars == <<result, waiting, check, issueOpen>>

Init ==
  /\ result = <<"pending", "none">>
  /\ waiting = 0
  /\ check = "idle"
  /\ issueOpen = FALSE

Push ==
  /\ result[2] = "none"
  /\ result' = [result EXCEPT ![2] = "pending"]
  /\ UNCHANGED <<waiting, check, issueOpen>>

Finish(i) ==
  /\ result[i] = "pending"
  /\ \E outcome \in {"success", "failure", IF i = 1 /\ result[2] # "none" THEN "superseded" ELSE "timeout"} :
       result' = [result EXCEPT ![i] = outcome]
  /\ waiting' = i
  /\ UNCHANGED <<check, issueOpen>>

OtherFinishes ==
  /\ waiting = 0
  /\ waiting' = Other
  /\ UNCHANGED <<result, check, issueOpen>>

Finished(i) == result[i] \in {"success", "failure", "timeout"}

\* The run that decides, or 0 for none.
Deciding ==
  IF Mutant = "Event" THEN (IF waiting \in Runs THEN waiting ELSE 0)
  ELSE IF Finished(2) /\ ~(Mutant = "Cancelled" /\ result[2] = "timeout") THEN 2
  ELSE IF Finished(1) /\ ~(Mutant = "Timeout" /\ result[1] = "timeout" /\ result[2] # "none") THEN 1 ELSE 0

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

Spec == Init /\ [][Push \/ (\E i \in Runs : Finish(i)) \/ OtherFinishes \/ Read \/ Write]_vars

\* Once every event is handled, the issue is open exactly when the newest finished run did not succeed. So a failure
\* or a timeout stays reported while the next run is still going.
ReportsLatest ==
  waiting = 0 /\ check = "idle"
    => (issueOpen <=> IF Finished(2) THEN result[2] # "success" ELSE result[1] \in {"failure", "timeout"})
==============================================================================
