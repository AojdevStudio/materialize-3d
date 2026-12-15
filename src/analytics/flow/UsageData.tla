------------------------------ MODULE UsageData ------------------------------
(***************************************************************************)
(* Usage data (src/analytics/analytics.ts). A send starts at once but      *)
(* reaches PostHog later, and the device's copy of the answer can fail to  *)
(* save, so an answer or a relaunch can come between them.                 *)
(*                                                                         *)
(*   Track       the app tracks an event. Only Share starts a send, with   *)
(*               the id of this run of sharing.                            *)
(*   Arrive      a send on its way reaches PostHog. Abort can stop only a  *)
(*               send PostHog has not taken yet, so a send that arrived    *)
(*               before an off counts as sent while sharing was on.        *)
(*   Choose      the person answers. Off deletes the id and aborts every   *)
(*               send on its way. The device's copy may fail to save.      *)
(*   Kill        the app stops, and its web view's network stops with it,  *)
(*               so a send on its way has arrived already or never will.   *)
(*   Launch      the app starts with the answer the device kept.           *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. The others are broken variants.

Mutants == {"none", "no-abort", "write-first"}
ASSUME Mutant \in Mutants

MaxIds == 3   \* runs of sharing the search makes ids for

VARIABLES
  consent,     \* the answer in memory: "unasked", "shared", or "declined"
  kept,        \* the device's copy, which the next launch reads
  id,          \* the id of this run of sharing, 0 for none
  made,        \* how many ids were made
  flying,      \* the ids of the sends on their way
  running,     \* the app runs
  leaked       \* a send reached PostHog while off, or with an id that was deleted

vars == <<consent, kept, id, made, flying, running, leaked>>

Init ==
  /\ consent = "unasked" /\ kept = "unasked"
  /\ id = 0 /\ made = 0 /\ flying = {}
  /\ running = TRUE /\ leaked = FALSE

Track ==
  /\ running /\ consent = "shared"
  /\ IF id = 0
       THEN /\ made < MaxIds
            /\ made' = made + 1
            /\ id' = made + 1
            /\ flying' = flying \cup {made + 1}
       ELSE /\ flying' = flying \cup {id}
            /\ UNCHANGED <<made, id>>
  /\ UNCHANGED <<consent, kept, running, leaked>>

Arrive ==
  /\ \E r \in flying :
       /\ flying' = flying \ {r}
       /\ leaked' = (leaked \/ consent # "shared" \/ r # id)
  /\ UNCHANGED <<consent, kept, id, made, running>>

\* Off removes the device's copy first, before the id and before it writes "declined", so an off that fails or stops
\* after any of its writes still leaves it off. A broken variant changes the copy last, so a failed write or a stop
\* before it leaves the old copy.
ChooseShare ==
  /\ consent' = "shared"
  /\ kept' \in {"shared", kept}
  /\ UNCHANGED <<id, flying>>

ChooseOff ==
  /\ consent' = "declined"
  /\ kept' \in IF Mutant = "write-first" THEN {"declined", kept} ELSE {"declined", "unasked"}
  /\ id' = 0
  /\ flying' = IF Mutant = "no-abort" THEN flying ELSE {}

Choose ==
  /\ running
  /\ (ChooseShare \/ ChooseOff)
  /\ UNCHANGED <<made, running, leaked>>

Kill ==
  /\ running
  /\ running' = FALSE
  /\ flying' = {}
  /\ UNCHANGED <<consent, kept, id, made, leaked>>

\* A new launch reads the device's copy. A shared answer keeps its id, which the device keeps beside it.
Launch ==
  /\ ~running
  /\ running' = TRUE
  /\ consent' = kept
  /\ id' = IF kept = "shared" THEN id ELSE 0
  /\ UNCHANGED <<kept, made, flying, leaked>>

Next == Track \/ Arrive \/ Choose \/ Kill \/ Launch

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ consent \in {"unasked", "shared", "declined"} /\ kept \in {"unasked", "shared", "declined"}
  /\ id \in 0..MaxIds /\ made \in 0..MaxIds /\ flying \subseteq 1..MaxIds
  /\ running \in BOOLEAN /\ leaked \in BOOLEAN

\* No send reaches PostHog while sharing is off, or with an id that turning it off deleted.
NothingAfterOff == ~leaked

\* Off keeps no id and has no send on its way.
OffHoldsNothing == consent # "shared" => (id = 0 /\ flying = {})

\* An off stays off at the next launch, even when the device failed to save it.
OffOutlivesLaunch == consent = "declined" => kept # "shared"
=============================================================================
