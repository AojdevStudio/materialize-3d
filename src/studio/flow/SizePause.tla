----------------------------- MODULE SizePause -----------------------------
\* sizeSession.ts, versionsSession.ts, StudioApp.tsx: a size change waits for a short pause before the part is rebuilt.
\* Meanwhile the person can quit, start an update or go back to a version, and a phone can send a message.
\* `settle` builds the change first. A phone's message cannot be held, so the window says the change was dropped.
CONSTANT Mutant
VARIABLES
  edit,    \* "none" | "waiting" | "building": the person's last change
  disk,    \* "old" | "new" | "version": what the project folder holds
  next,    \* "none" | "leave" | "restore": what the person asked for and has not happened yet
  phase,   \* "open" | "left" | "turn"
  kept,    \* the change reached the disk, where going back saves it as a version first
  told     \* the window said the change was dropped
vars == <<edit, disk, next, phase, kept, told>>

Init == edit = "none" /\ disk = "old" /\ next = "none" /\ phase = "open" /\ kept = FALSE /\ told = FALSE

Change == /\ phase = "open" /\ edit = "none" /\ next = "none" /\ disk = "old" /\ ~kept
          /\ edit' = "waiting" /\ UNCHANGED <<disk, next, phase, kept, told>>

\* The pause ends, or something that must wait for the change ends it early.
Build == /\ phase = "open" /\ edit = "waiting" /\ edit' = "building" /\ UNCHANGED <<disk, next, phase, kept, told>>
Built == /\ edit = "building" /\ edit' = "none" /\ disk' = "new" /\ kept' = TRUE /\ UNCHANGED <<next, phase, told>>

Ask(what) == /\ phase = "open" /\ next = "none" /\ next' = what /\ UNCHANGED <<edit, disk, phase, kept, told>>

\* A quit or an update that restarts the app.
Leave == /\ next = "leave" /\ (edit = "none" \/ Mutant = "leave-at-once")
         /\ phase' = "left" /\ next' = "none" /\ UNCHANGED <<edit, disk, kept, told>>

\* The sidecar refuses to go back during a rebuild, so only a change that waits can be overtaken.
Restore == /\ next = "restore" /\ (edit = "none" \/ (edit = "waiting" /\ Mutant = "restore-at-once"))
           /\ disk' = "version" /\ next' = "none" /\ UNCHANGED <<edit, phase, kept, told>>

\* The sidecar refuses a message during a rebuild.
PhoneSends == /\ phase = "open" /\ edit # "building" /\ next = "none"
              /\ phase' = "turn" /\ told' = (edit = "waiting" /\ Mutant # "drop-silently")
              /\ UNCHANGED <<edit, disk, next, kept>>

Next == Change \/ Build \/ Built \/ Ask("leave") \/ Ask("restore") \/ Leave \/ Restore \/ PhoneSends
Spec == Init /\ [][Next]_vars

NeverLostOnLeave == phase = "left" => edit = "none"
\* A change made before going back never lands on the version.
VersionStays == disk = "version" => edit = "none"
DropIsTold == phase = "turn" /\ edit = "waiting" => told
=============================================================================
