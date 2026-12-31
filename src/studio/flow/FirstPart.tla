------------------------------- MODULE FirstPart -------------------------------
(***************************************************************************)
(* When the desktop's usage data bar may ask: once a project holds a part. *)
(* src/studio/StudioApp.tsx reads that from the sidecar's project status   *)
(* (`parts` in sidecar/src/folder.ts), which the window reads at launch    *)
(* and each time a turn starts or ends, and keeps it in localStorage       *)
(* (`m3d.analytics.partBuilt`). Steps can land in any order.               *)
(*                                                                         *)
(*   Build      the agent writes an STL in chat A, and no print file.      *)
(*   ReadStatus a status read lands with what the folders hold now.        *)
(*   ReadFiles  the open chat's file list lands. Only chat A's shows the   *)
(*              part. A list for a chat the person left is dropped.        *)
(*   Switch     the person opens another chat or the start screen.         *)
(*   Remember   the window saves that a part was built.                    *)
(*   Relaunch   the app starts again on the start screen.                  *)
(*                                                                         *)
(* The bar stays until the person answers. This model ends before that.    *)
(* While the open chat's turn runs the bar waits, which only delays it.    *)
(***************************************************************************)

CONSTANT Mutant   \* "none" is the code. "view" is the code before: the open chat's files, or a print file.
                  \* "unsaved" is a Remember that saves nothing.

Mutants == {"none", "view", "unsaved"}
ASSUME Mutant \in Mutants

Screens == {"start", "A", "B"}

VARIABLES
  part,    \* chat A's folder holds the STL
  status,  \* the last status read this launch saw a part
  files,   \* the open chat's file list, as it landed, shows the part
  screen,  \* what is on screen
  saved,   \* localStorage says a part was built
  remembered \* the window ran Remember in this launch or an earlier one

vars == <<part, status, files, screen, saved, remembered>>

\* Whether the bar asks.
Asks ==
  \/ saved
  \/ IF Mutant = "view" THEN screen = "A" /\ files ELSE status

Init ==
  /\ part = FALSE
  /\ status = FALSE
  /\ files = FALSE
  /\ screen = "start"
  /\ saved = FALSE
  /\ remembered = FALSE

Build == /\ ~part /\ part' = TRUE /\ UNCHANGED <<status, files, screen, saved, remembered>>

ReadStatus == /\ status' = part /\ UNCHANGED <<part, files, screen, saved, remembered>>

ReadFiles == /\ screen = "A" /\ files' = part /\ UNCHANGED <<part, status, screen, saved, remembered>>

Switch ==
  /\ screen' \in Screens \ {screen}
  /\ files' = FALSE
  /\ UNCHANGED <<part, status, saved, remembered>>

\* Storage takes the save here. When it refuses, the window keeps it for this launch only, and the next launch asks after its first status read.
Remember == /\ Asks /\ ~saved /\ saved' = (Mutant # "unsaved") /\ remembered' = TRUE /\ UNCHANGED <<part, status, files, screen>>

Relaunch ==
  /\ screen' = "start"
  /\ status' = FALSE
  /\ files' = FALSE
  /\ UNCHANGED <<part, saved, remembered>>

Next == Build \/ ReadStatus \/ ReadFiles \/ Switch \/ Remember \/ Relaunch

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ part \in BOOLEAN
  /\ status \in BOOLEAN
  /\ files \in BOOLEAN
  /\ screen \in Screens
  /\ saved \in BOOLEAN
  /\ remembered \in BOOLEAN

\* Once a status read after the part lands, the bar asks, whatever is on screen. Once the window remembered it, the bar
\* asks in every later launch too, before that launch's first status read.
NoMissedAsk == ((part /\ status) \/ remembered) => Asks

\* The bar never asks before a part exists.
NoEarlyAsk == Asks => part

=============================================================================
