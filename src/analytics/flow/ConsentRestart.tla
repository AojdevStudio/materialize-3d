---------------------------- MODULE ConsentRestart ----------------------------
(***************************************************************************)
(* The usage data answer across launches, when the device's storage can    *)
(* fill up. src/analytics/analytics.ts keeps the answer with posthog-js     *)
(* under `m3d.analytics.consent` in localStorage. At launch posthog-js      *)
(* tests localStorage once. When the test write fails, it keeps the answer  *)
(* in memory for that whole launch and never reads the saved key.           *)
(*                                                                         *)
(*   Fill     the device's storage fills up.                               *)
(*   Free     space frees again, such as when a smaller chat list is saved. *)
(*   Launch   the app starts. posthog-js picks localStorage, or memory     *)
(*            when the storage is full.                                    *)
(*   Share    the person picks Share.                                      *)
(*   Deny     the person picks Don't share, or turns the switch off.       *)
(*                                                                         *)
(* An event passes only while the answer is Share. This model is about the *)
(* saved answer across launches. It does not model events already being    *)
(* sent when the person turns it off.                                      *)
(***************************************************************************)

CONSTANT Mutant   \* "none" is the code. "memory-only" is the code before the fix.

Mutants == {"none", "memory-only"}
ASSUME Mutant \in Mutants

Answers == {"none", "share", "deny"}

VARIABLES
  saved,   \* the key in localStorage
  memory,  \* the answer posthog-js keeps in memory this launch
  store,   \* "local" or "memory": where posthog-js keeps the answer this launch
  full,    \* the device's storage is full
  denied   \* the last answer the person gave is Don't share

vars == <<saved, memory, store, full, denied>>

\* The answer posthog-js reads.
Answer == IF store = "local" THEN saved ELSE memory

Init ==
  /\ saved = "none"
  /\ memory = "none"
  /\ store = "local"
  /\ full = FALSE
  /\ denied = FALSE

Fill == /\ ~full /\ full' = TRUE /\ UNCHANGED <<saved, memory, store, denied>>

Free == /\ full /\ full' = FALSE /\ UNCHANGED <<saved, memory, store, denied>>

Launch ==
  /\ store' = IF full THEN "memory" ELSE "local"
  /\ memory' = "none"
  /\ UNCHANGED <<saved, full, denied>>

\* A write to a full localStorage fails, and posthog-js logs it and goes on.
Share ==
  /\ IF store = "local"
       THEN /\ saved' = IF full THEN saved ELSE "share"
            /\ UNCHANGED memory
       ELSE /\ memory' = "share"
            /\ UNCHANGED saved
  /\ denied' = FALSE
  /\ UNCHANGED <<store, full>>

\* `choose(false)`: the app removes the saved key, which works on a full quota. Then reset() removes it from the
\* store posthog-js picked, and opt_out_capturing() writes Don't share there.
Deny ==
  /\ IF store = "local"
       THEN /\ saved' = IF full THEN "none" ELSE "deny"
            /\ UNCHANGED memory
       ELSE /\ memory' = "deny"
            /\ saved' = IF Mutant = "memory-only" THEN saved ELSE "none"
  /\ denied' = TRUE
  /\ UNCHANGED <<store, full>>

Next == Fill \/ Free \/ Launch \/ Share \/ Deny

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ saved \in Answers
  /\ memory \in Answers
  /\ store \in {"local", "memory"}
  /\ full \in BOOLEAN
  /\ denied \in BOOLEAN

\* After Don't share, no event passes, through any launch, until the person picks Share again.
NoEventAfterDeny == denied => Answer # "share"

=============================================================================
