----------------------------- MODULE PrivacyLink -----------------------------
(***************************************************************************)
(* The Privacy page link (PrivacyLink in src/analytics/UsageViews.tsx).    *)
(* Each tap starts a try to open the page, and tries can answer in any     *)
(* order, also after the person left the screen.                           *)
(*                                                                         *)
(*   Tap         a new try starts, and the error of the last one clears.   *)
(*   Open, Fail  a try on its way answers. A failure shows its error.      *)
(*   Leave       the screen closes, as Back does. What its tries answer    *)
(*               later shows nowhere.                                      *)
(*   Return      the screen opens again, with a new link.                  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "any-try" lets any failed try show its error.

ASSUME Mutant \in {"none", "any-try"}

MaxTries == 3

VARIABLES
  tries,    \* tries this link started, so the latest is number `tries`
  flying,   \* the tries on their way
  shown,    \* the try whose error shows, 0 for none
  open      \* the screen with the link is open

vars == <<tries, flying, shown, open>>

Init == tries = 0 /\ flying = {} /\ shown = 0 /\ open = TRUE

Tap ==
  /\ open /\ tries < MaxTries
  /\ tries' = tries + 1 /\ flying' = flying \cup {tries + 1} /\ shown' = 0
  /\ UNCHANGED open

OpenPage ==
  /\ \E t \in flying : flying' = flying \ {t}
  /\ UNCHANGED <<tries, shown, open>>

\* Only the latest try may show its error. A broken variant lets any try show its own.
Fail ==
  /\ \E t \in flying :
       /\ flying' = flying \ {t}
       /\ shown' = IF open /\ (t = tries \/ Mutant = "any-try") THEN t ELSE shown
  /\ UNCHANGED <<tries, open>>

\* A closed screen shows nothing. Its tries still answer, into nothing.
Leave == open /\ open' = FALSE /\ shown' = 0 /\ UNCHANGED <<tries, flying>>

\* The screen opens with a new link, whose tries start over. The old link's tries answer into nothing.
Return == ~open /\ open' = TRUE /\ tries' = 0 /\ flying' = {} /\ UNCHANGED shown

Next == Tap \/ OpenPage \/ Fail \/ Leave \/ Return

Spec == Init /\ [][Next]_vars

TypeOK == tries \in 0..MaxTries /\ flying \subseteq 1..MaxTries /\ shown \in 0..MaxTries /\ open \in BOOLEAN

\* An error that shows is the latest try's, so a slow failure never hides a later try, and a closed screen shows none.
ShowsOnlyLatest == shown # 0 => (open /\ shown = tries)
=============================================================================
