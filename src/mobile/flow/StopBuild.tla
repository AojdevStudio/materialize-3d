----------------------------- MODULE StopBuild -----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES active, shown, pending, refused, wrong
vars == <<active, shown, pending, refused, wrong>>

\* The phone follows one project. The Mac can start a second work ID
\* while a stop for the first is still in flight.
Init == /\ active = 1 /\ shown = 1 /\ pending = {}
        /\ refused = 0 /\ wrong = FALSE

NextBuild == /\ active = 1 /\ active' = 2
             /\ UNCHANGED <<shown, pending, refused, wrong>>

\* A new work ID remounts StopBuild, clearing any refusal.
Hear == /\ shown # active /\ shown' = active /\ refused' = 0
        /\ UNCHANGED <<active, pending, wrong>>

Tap == /\ shown \notin pending /\ pending' = pending \cup {shown}
       /\ refused' = 0 /\ UNCHANGED <<active, shown, wrong>>

\* A successful stop does not mark the chat idle on its own. A rejection
\* or lost answer can re-enable Stop only for the same work.
Answer(n) ==
  /\ n \in pending /\ pending' = pending \ {n}
  /\ UNCHANGED <<active, shown>>
  /\ \/ /\ n = active \/ Mutant = "anyWork"
        /\ wrong' = (wrong \/ n # active) /\ UNCHANGED refused
     \/ /\ refused' = IF shown = n \/ Mutant = "late" THEN n ELSE refused
        /\ UNCHANGED wrong

Next == NextBuild \/ Hear \/ Tap \/ (\E n \in 1..2 : Answer(n))
Spec == Init /\ [][Next]_vars
RightBuild == ~wrong
CurrentRefusal == refused = 0 \/ refused = shown
=============================================================================
