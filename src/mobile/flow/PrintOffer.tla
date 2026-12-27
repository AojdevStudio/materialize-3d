----------------------------- MODULE PrintOffer ----------------------------
EXTENDS Naturals

\* The phone offers to ask for a print file while the Mac has none (the print
\* offer in ChatScreen.tsx). A turn on the Mac can make one. The chat's view
\* and its file list reach the phone apart, so the list it holds can be older
\* than the turn end on screen. `listed` is the turn that list was read after.
CONSTANT Mutant
VARIABLES running, turn, made, listed, listHas

vars == <<running, turn, made, listed, listHas>>

Init ==
  /\ running = FALSE
  /\ turn = 0
  /\ made = FALSE
  /\ listed = 0
  /\ listHas = FALSE

Start ==
  /\ ~running /\ turn < 2
  /\ running' = TRUE
  /\ UNCHANGED <<turn, made, listed, listHas>>

End ==
  /\ running
  /\ running' = FALSE
  /\ turn' = turn + 1
  /\ made' \in {made, TRUE}
  /\ UNCHANGED <<listed, listHas>>

\* The screen reads the list once it shows a turn's end, and drops an older read.
Read ==
  /\ ~running /\ listed # turn
  /\ listed' = turn
  /\ listHas' = made
  /\ UNCHANGED <<running, turn, made>>

Next == Start \/ End \/ Read
Spec == Init /\ [][Next]_vars

Offer == ~running /\ ~listHas /\ (Mutant = "anyList" \/ listed = turn)
NeverAskedTwice == Offer => ~made
===============================================================================
