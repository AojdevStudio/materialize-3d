---------------------------- MODULE IdleRelease ----------------------------
(***************************************************************************)
(* One project's Blender calls and the release that ends its Blender once  *)
(* no call runs, as sidecar/src/blender/idle.ts runs them.                 *)
(*                                                                         *)
(* Each action is one step of `during` or of the release's timer:          *)
(*   Begin    a call cancels the armed release and counts itself.         *)
(*   Proceed  it waits out a release under way, then runs in Blender.     *)
(*   Finish   it ends. The last call to end arms the release.             *)
(*   Fire     the armed release finds no call counted and starts to end   *)
(*            the project's Blender.                                       *)
(*   Ended    the Blender is gone. The next call starts a new one.        *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
  Calls,    \* the calls that can overlap
  MaxRuns,  \* how many times each call can run
  Mutant    \* "none" is the code. The others are broken variants.

Mutants == {"none", "no-wait", "keep-timer"}
ASSUME Mutant \in Mutants

VARIABLES
  pc,       \* call -> "idle", "waiting", or "running"
  runs,     \* call -> how many times it ran
  calls,    \* the calls counted
  armed,    \* whether the release's timer is armed
  closing   \* whether the release is ending the Blender

vars == <<pc, runs, calls, armed, closing>>

Init ==
  /\ pc = [c \in Calls |-> "idle"]
  /\ runs = [c \in Calls |-> 0]
  /\ calls = 0
  /\ armed = FALSE
  /\ closing = FALSE

\* "keep-timer": a call leaves an armed release armed.
Begin(c) ==
  /\ pc[c] = "idle" /\ runs[c] < MaxRuns
  /\ pc' = [pc EXCEPT ![c] = "waiting"]
  /\ calls' = calls + 1
  /\ armed' = IF Mutant = "keep-timer" THEN armed ELSE FALSE
  /\ UNCHANGED <<runs, closing>>

\* "no-wait": a call runs without waiting out the release.
Proceed(c) ==
  /\ pc[c] = "waiting"
  /\ Mutant = "no-wait" \/ ~closing
  /\ pc' = [pc EXCEPT ![c] = "running"]
  /\ runs' = [runs EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<calls, armed, closing>>

Finish(c) ==
  /\ pc[c] = "running"
  /\ pc' = [pc EXCEPT ![c] = "idle"]
  /\ calls' = calls - 1
  /\ armed' = (calls - 1 = 0)
  /\ UNCHANGED <<runs, closing>>

\* "keep-timer" also drops the count check, as a timer that ignores the calls would.
Fire ==
  /\ armed /\ ~closing
  /\ Mutant = "keep-timer" \/ calls = 0
  /\ armed' = FALSE
  /\ closing' = TRUE
  /\ UNCHANGED <<pc, runs, calls>>

Ended ==
  /\ closing
  /\ closing' = FALSE
  /\ UNCHANGED <<pc, runs, calls, armed>>

Next ==
  \/ \E c \in Calls : Begin(c) \/ Proceed(c) \/ Finish(c)
  \/ Fire
  \/ Ended

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pc \in [Calls -> {"idle", "waiting", "running"}]
  /\ runs \in [Calls -> 0..MaxRuns]
  /\ calls \in 0..Cardinality(Calls)
  /\ armed \in BOOLEAN /\ closing \in BOOLEAN

\* A release never ends a Blender a call runs in.
NoCallCutOff == closing => \A c \in Calls : pc[c] # "running"

\* The count is the calls between Begin and Finish.
Counted == calls = Cardinality({c \in Calls : pc[c] # "idle"})
=============================================================================
