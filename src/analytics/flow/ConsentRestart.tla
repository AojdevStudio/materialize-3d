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
(* posthog-js keeps the random id the same way: in localStorage, or in    *)
(* memory for the whole launch. Don't share makes a new id.                *)
(*                                                                         *)
(* An event passes only while the answer is Share. This model is about the *)
(* saved answer and id across launches. It does not model events already   *)
(* being sent when the person turns it off.                                *)
(***************************************************************************)

CONSTANT Mutant   \* "none" is the code. "memory-only" keeps a saved Share, "keep-id" keeps the saved id.

Mutants == {"none", "memory-only", "keep-id"}
ASSUME Mutant \in Mutants

Answers == {"none", "share", "deny"}

VARIABLES
  saved,   \* the key in localStorage
  memory,  \* the answer posthog-js keeps in memory this launch
  store,   \* "local" or "memory": where posthog-js keeps the answer this launch
  full,    \* the device's storage is full
  denied,  \* the last answer the person gave is Don't share
  oldSaved,  \* the id in localStorage was in use before the last Don't share
  oldId      \* the id in use this launch was in use before the last Don't share

vars == <<saved, memory, store, full, denied, oldSaved, oldId>>

\* The answer posthog-js reads.
Answer == IF store = "local" THEN saved ELSE memory

Init ==
  /\ saved = "none"
  /\ memory = "none"
  /\ store = "local"
  /\ full = FALSE
  /\ denied = FALSE
  /\ oldSaved = FALSE
  /\ oldId = FALSE

Fill == /\ ~full /\ full' = TRUE /\ UNCHANGED <<saved, memory, store, denied, oldSaved, oldId>>

Free == /\ full /\ full' = FALSE /\ UNCHANGED <<saved, memory, store, denied, oldSaved, oldId>>

\* With localStorage the launch reads the saved id. In memory it makes a fresh one.
Launch ==
  /\ store' = IF full THEN "memory" ELSE "local"
  /\ memory' = "none"
  /\ oldId' = (~full /\ oldSaved)
  /\ UNCHANGED <<saved, full, denied, oldSaved>>

\* A write to a full localStorage fails, and posthog-js logs it and goes on.
Share ==
  /\ IF store = "local"
       THEN /\ saved' = IF full THEN saved ELSE "share"
            /\ UNCHANGED memory
       ELSE /\ memory' = "share"
            /\ UNCHANGED saved
  /\ denied' = FALSE
  /\ UNCHANGED <<store, full, oldSaved, oldId>>

\* `choose(false)`: the app removes the saved answer and id, which works on a full quota. Then reset() makes a new id
\* and removes the answer from the store posthog-js picked, and opt_out_capturing() writes Don't share there. In
\* memory, the id on disk is one an earlier launch used, so it is old once this answer is given.
Deny ==
  /\ IF store = "local"
       THEN /\ saved' = IF full THEN "none" ELSE "deny"
            /\ oldSaved' = FALSE
            /\ UNCHANGED memory
       ELSE /\ memory' = "deny"
            /\ saved' = IF Mutant = "memory-only" THEN saved ELSE "none"
            /\ oldSaved' = (Mutant # "none")
  /\ oldId' = FALSE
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
  /\ oldSaved \in BOOLEAN
  /\ oldId \in BOOLEAN

\* After Don't share, no event passes, through any launch, until the person picks Share again.
NoEventAfterDeny == denied => Answer # "share"

\* An event after a new Share never carries an id from before Don't share.
NoOldIdAfterShare == Answer = "share" => ~oldId

=============================================================================
