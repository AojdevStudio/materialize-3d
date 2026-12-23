----------------------------- MODULE SlicerLook -----------------------------
(***************************************************************************)
(* The looks for Bambu Studio (findSlicer in src/studio/store.ts). Several *)
(* screens start one, and the answers can land in any order, also after    *)
(* the screen that asked closed. The banner over the chat and every screen *)
(* read the one answer the store holds.                                    *)
(*                                                                         *)
(*   Look        launch or the end of setup looks. The last answer stays   *)
(*               until this one lands.                                     *)
(*   ScreenLook  Settings, setup's check, or its summary looks. The store  *)
(*               shows it as being checked meanwhile.                      *)
(*   Answer      a look on its way answers, found, not found, or failed.   *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "own-answer" is the bug of a screen that kept its look's answer from the store.
                  \* "stale-answer" lets an older look replace a newer one.

ASSUME Mutant \in {"none", "own-answer", "stale-answer"}

MaxLooks == 4

VARIABLES
  looks,    \* looks started, so the newest is number `looks`
  flying,   \* the looks on their way
  screens,  \* the looks a screen started
  held      \* the look whose answer the store holds, 0 while it shows none

vars == <<looks, flying, screens, held>>

Init == looks = 0 /\ flying = {} /\ screens = {} /\ held = 0

Start == looks < MaxLooks /\ looks' = looks + 1 /\ flying' = flying \cup {looks + 1}

Look == Start /\ UNCHANGED <<screens, held>>

ScreenLook ==
  /\ Start /\ screens' = screens \cup {looks + 1}
  /\ held' = IF Mutant = "own-answer" THEN held ELSE 0

Lands(look) ==
  /\ look = looks \/ Mutant = "stale-answer"
  /\ ~(Mutant = "own-answer" /\ look \in screens)

Answer ==
  /\ \E look \in flying :
       /\ flying' = flying \ {look}
       /\ held' = IF Lands(look) THEN look ELSE held
  /\ UNCHANGED <<looks, screens>>

Next == Look \/ ScreenLook \/ Answer

Spec == Init /\ [][Next]_vars

TypeOK == looks \in 0..MaxLooks /\ flying \subseteq 1..MaxLooks /\ screens \subseteq 1..MaxLooks /\ held \in 0..MaxLooks

\* Once every look answered, the store holds the newest one's answer, whichever screen asked.
HoldsNewest == flying = {} => held = looks

\* An older look that answers while a newer one is on its way changes nothing, so no stale banner shows meanwhile.
OnlyNewestLands == [][held' # held => held' \in {0, looks}]_vars
=============================================================================
