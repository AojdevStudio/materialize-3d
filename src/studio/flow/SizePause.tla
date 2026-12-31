----------------------------- MODULE SizePause -----------------------------
\* sizeSession.ts, versionsSession.ts, StudioApp.tsx, update/store.ts: a size change waits for a short pause before the
\* part is rebuilt. Meanwhile the person can quit, start an update or go back to a version, a phone can send a message,
\* and the engine can stop. `settle` builds the change first. A rebuild can be refused, and an update then does not
\* start until the person asks again. A change that is dropped is always told. Usage data counts a change once the
\* sidecar has rebuilt the part, and never a change that was refused or dropped.
EXTENDS Naturals
CONSTANT Mutant
VARIABLES
  edit,    \* "none" | "waiting" | "building": the person's last change
  disk,    \* "old" | "new" | "version": what the project folder holds
  next,    \* "none" | "quit" | "update" | "restore": what the person asked for and has not happened yet
  phase,   \* "open" | "quit" | "updated" | "turn"
  refused, \* the rebuild that what the person asked for waits on was refused
  dropped, \* the last change never reached the disk
  told,    \* the window said so
  counted  \* how many size changes usage data has counted
vars == <<edit, disk, next, phase, refused, dropped, told, counted>>

Init == /\ edit = "none" /\ disk = "old" /\ next = "none" /\ phase = "open"
        /\ refused = FALSE /\ dropped = FALSE /\ told = FALSE /\ counted = 0

Change == /\ phase = "open" /\ edit = "none" /\ next = "none" /\ disk = "old"
          /\ edit' = "waiting" /\ refused' = FALSE /\ dropped' = FALSE /\ told' = FALSE
          /\ UNCHANGED <<disk, next, phase, counted>>

\* The pause ends, or something that must wait for the change ends it early.
Build == /\ phase = "open" /\ edit = "waiting" /\ edit' = "building"
         /\ counted' = IF Mutant = "count-when-asked" THEN counted + 1 ELSE counted
         /\ UNCHANGED <<disk, next, phase, refused, dropped, told>>
Built == /\ edit = "building" /\ edit' = "none" /\ disk' = "new"
         /\ counted' = IF Mutant = "count-when-asked" THEN counted ELSE counted + 1
         /\ UNCHANGED <<next, phase, refused, dropped, told>>
\* The part's own checks can refuse a size. An engine that stops during a rebuild ends it the same way.
Refuse == /\ edit = "building" /\ edit' = "none" /\ dropped' = TRUE /\ told' = TRUE /\ refused' = (next # "none")
          /\ UNCHANGED <<disk, next, phase, counted>>
\* The engine stops while the change still waits for its pause.
EngineStops == /\ phase = "open" /\ edit = "waiting" /\ edit' = "none" /\ dropped' = TRUE
               /\ told' = (Mutant # "stop-silently")
               /\ UNCHANGED <<disk, next, phase, refused, counted>>

Ask(what) == /\ phase = "open" /\ next = "none" /\ next' = what
             /\ UNCHANGED <<edit, disk, phase, refused, dropped, told, counted>>

\* A quit goes on after a refusal, as there is nothing left to build.
Quit == /\ next = "quit" /\ (edit = "none" \/ Mutant = "leave-at-once")
        /\ phase' = "quit" /\ next' = "none" /\ UNCHANGED <<edit, disk, refused, dropped, told, counted>>
Update == /\ next = "update" /\ (edit = "none" \/ Mutant = "leave-at-once")
          /\ (~refused \/ Mutant = "update-over-refusal")
          /\ phase' = "updated" /\ next' = "none" /\ UNCHANGED <<edit, disk, refused, dropped, told, counted>>
\* The update strip says why it did not install. Try again asks anew, and nothing waits any more.
CallOff == /\ next = "update" /\ edit = "none" /\ refused /\ Mutant # "update-over-refusal"
           /\ next' = "none" /\ refused' = FALSE /\ UNCHANGED <<edit, disk, phase, dropped, told, counted>>

\* The sidecar refuses to go back during a rebuild, so only a change that waits can be overtaken.
Restore == /\ next = "restore" /\ (edit = "none" \/ (edit = "waiting" /\ Mutant = "restore-at-once"))
           /\ disk' = "version" /\ next' = "none" /\ refused' = FALSE /\ UNCHANGED <<edit, phase, dropped, told, counted>>

\* The sidecar refuses a message during a rebuild.
PhoneSends == /\ phase = "open" /\ edit # "building" /\ next = "none"
              /\ phase' = "turn" /\ edit' = "none"
              /\ dropped' = (dropped \/ edit = "waiting")
              /\ told' = (told \/ (edit = "waiting" /\ Mutant # "drop-silently"))
              /\ UNCHANGED <<disk, next, refused, counted>>

Next == \/ Change \/ Build \/ Built \/ Refuse \/ EngineStops
        \/ Ask("quit") \/ Ask("update") \/ Ask("restore")
        \/ Quit \/ Update \/ CallOff \/ Restore \/ PhoneSends
Spec == Init /\ [][Next]_vars

NeverLostOnLeave == phase \in {"quit", "updated"} => edit = "none"
NoUpdateOverRefusal == phase = "updated" => ~refused
\* A change made before going back never lands on the version.
VersionStays == disk = "version" => edit = "none"
DropIsTold == dropped => told
\* `Change` needs the old part, so a run rebuilds it at most once.
CountedOnceBuilt == /\ disk = "old" => counted = 0
                    /\ disk = "new" => counted = 1
                    /\ counted <= 1
=============================================================================
