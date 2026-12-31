---------------------------- MODULE Versions ----------------------------
EXTENDS Naturals, FiniteSets

\* Saved versions: saving after a turn or local resize, going back with auto-save
\* of unsaved work, atomic staging and swap, agent restore notice, print-file
\* mtime preservation, and crashes at every step.
CONSTANT Mutant
VARIABLES
  chat,          \* "idle" | "preparing" | "running" | "waiting"
  rebuild,       \* "idle" | "building"
  verOp,         \* "idle" | "saving" | "restoreSave" | "restoreStage"
  live,          \* current live design state in 1..3
  saved,         \* subset of 1..3 published as complete immutable versions
  partial,       \* TRUE if a crash exposed an incomplete version or half-swap
  target,        \* target version during restore (0 when none)
  currentVer,    \* current.json pointer (0..3)
  restoredNote,  \* whether .m3d/restored is on disk for the next chat turn
  mustNotify,    \* whether a restore occurred since the last committed chat turn
  printValid,    \* whether live print-file timestamps still satisfy madeBefore
  overlap,       \* TRUE if version op overlapped a chat turn or rebuild
  lostWork,      \* TRUE if going back or a turn could overwrite unsaved live work
  missedNote     \* TRUE if a chat turn committed without seeing a pending restore

vars == <<chat, rebuild, verOp, live, saved, partial, target, currentVer,
          restoredNote, mustNotify, printValid, overlap, lostWork, missedNote>>

States == {1, 2, 3}

Init ==
  /\ chat = "idle"
  /\ rebuild = "idle"
  /\ verOp = "idle"
  /\ live = 1
  /\ saved = {1}
  /\ partial = FALSE
  /\ target = 0
  /\ currentVer = 1
  /\ restoredNote = FALSE
  /\ mustNotify = FALSE
  /\ printValid = TRUE
  /\ overlap = FALSE
  /\ lostWork = FALSE
  /\ missedNote = FALSE

\* --- Chat turn lifecycle ---

SendPrepare ==
  /\ chat = "idle"
  /\ rebuild = "idle"
  /\ verOp = "idle"
  /\ chat' = "preparing"
  \* The agent may rewrite the live part, so a part no version holds is saved first (`#keepBeforeTurn`).
  /\ saved' = IF Mutant = "sendWithoutSave" THEN saved ELSE saved \union {live}
  /\ currentVer' = IF live \in saved' THEN live ELSE currentVer
  \* Bug mutant: clearing restore note before commit loses it on crash.
  /\ restoredNote' = IF Mutant = "earlyClearNote" THEN FALSE ELSE restoredNote
  /\ UNCHANGED <<rebuild, verOp, live, partial, target,
                 mustNotify, printValid, overlap, lostWork, missedNote>>

SendCommit ==
  /\ chat = "preparing"
  /\ chat' = "running"
  /\ missedNote' = (missedNote \/ (mustNotify /\ ~restoredNote))
  /\ restoredNote' = FALSE
  /\ mustNotify' = FALSE
  \* From here the agent can overwrite the live part.
  /\ lostWork' = (lostWork \/ live \notin saved)
  /\ UNCHANGED <<rebuild, verOp, live, saved, partial, target, currentVer,
                 printValid, overlap>>

\* Turn modifies live part to a new state and finishes (or pauses on error/login). A turn that only talked saves none.
ChatFinish ==
  /\ chat = "running"
  /\ \E next \in States :
       /\ live' = next
       /\ chat' \in {"idle", "waiting"}
       /\ saved' = IF chat' = "idle" /\ next /= live THEN saved \union {next} ELSE saved
       /\ currentVer' = IF chat' = "idle" /\ next /= live THEN next ELSE currentVer
       /\ printValid' = TRUE
  /\ UNCHANGED <<rebuild, verOp, partial, target, restoredNote, mustNotify,
                 overlap, lostWork, missedNote>>

\* A stop, or a problem the person leaves, keeps a half-changed part that no version holds.
ChatStop ==
  /\ chat \in {"running", "waiting"}
  /\ chat' = "idle"
  /\ \E next \in States : live' = IF chat = "running" THEN next ELSE live
  /\ UNCHANGED <<rebuild, verOp, saved, partial, target, currentVer,
                 restoredNote, mustNotify, printValid, overlap, lostWork, missedNote>>

ChatRetry ==
  /\ chat = "waiting"
  /\ rebuild = "idle"
  /\ verOp = "idle"
  /\ chat' = "running"
  /\ UNCHANGED <<rebuild, verOp, live, saved, partial, target, currentVer,
                 restoredNote, mustNotify, printValid, overlap, lostWork, missedNote>>

\* --- Local size rebuild ---

RebuildStart ==
  /\ rebuild = "idle"
  /\ chat = "idle"
  /\ verOp = "idle"
  /\ rebuild' = "building"
  /\ UNCHANGED <<chat, verOp, live, saved, partial, target, currentVer,
                 restoredNote, mustNotify, printValid, overlap, lostWork, missedNote>>

RebuildFinish ==
  /\ rebuild = "building"
  /\ \E next \in States :
       /\ next /= live
       /\ live' = next
       /\ rebuild' = "idle"
       /\ printValid' = TRUE
  /\ UNCHANGED <<chat, verOp, saved, partial, target, currentVer,
                 restoredNote, mustNotify, overlap, lostWork, missedNote>>

\* --- Save as a new version ---

SaveStart ==
  /\ verOp = "idle"
  /\ chat = "idle"
  /\ rebuild = "idle" \/ Mutant = "overlapRebuild"
  /\ live \notin saved
  /\ verOp' = "saving"
  /\ overlap' = (overlap \/ rebuild /= "idle")
  /\ UNCHANGED <<chat, rebuild, live, saved, partial, target, currentVer,
                 restoredNote, mustNotify, printValid, lostWork, missedNote>>

SaveCommit ==
  /\ verOp = "saving"
  /\ verOp' = "idle"
  /\ saved' = saved \union {live}
  /\ currentVer' = live
  /\ UNCHANGED <<chat, rebuild, live, partial, target, restoredNote, mustNotify,
                 printValid, overlap, lostWork, missedNote>>

\* --- Going back (restore) ---

RestoreStart ==
  /\ verOp = "idle"
  /\ (chat = "idle" \/ Mutant = "overlapChat")
  /\ (rebuild = "idle" \/ Mutant = "overlapRebuild")
  /\ \E t \in saved :
       /\ t /= live
       /\ target' = t
       /\ overlap' = (overlap \/ chat /= "idle" \/ rebuild /= "idle")
       /\ IF live \notin saved /\ Mutant /= "skipSaveBeforeRestore"
          THEN verOp' = "restoreSave"
          ELSE verOp' = "restoreStage"
  /\ UNCHANGED <<chat, rebuild, live, saved, partial, currentVer,
                 restoredNote, mustNotify, printValid, lostWork, missedNote>>

\* Save unsaved live state before staging the restore.
RestoreSaveCommit ==
  /\ verOp = "restoreSave"
  /\ saved' = saved \union {live}
  /\ currentVer' = live
  /\ verOp' = "restoreStage"
  /\ UNCHANGED <<chat, rebuild, live, partial, target, restoredNote, mustNotify,
                 printValid, overlap, lostWork, missedNote>>

\* Atomic exchange of staged target version + current.json + .m3d/restored + saved mtimes.
RestoreSwap ==
  /\ verOp = "restoreStage"
  /\ target \in saved
  /\ lostWork' = (lostWork \/ (live \notin saved))
  /\ live' = target
  /\ currentVer' = target
  /\ verOp' = "idle"
  /\ target' = 0
  /\ restoredNote' = IF Mutant = "dropRestoreNote" THEN FALSE ELSE TRUE
  /\ mustNotify' = TRUE
  /\ printValid' = IF Mutant = "clobberMtime" THEN FALSE ELSE TRUE
  /\ UNCHANGED <<chat, rebuild, saved, partial, overlap, missedNote>>

\* --- Crash at any point ---
\* Private staging folders (.tmp-v-*, .m3d-rebuild-*) are swept on restart.
\* Only a mutant that writes in place without atomic rename exposes partial state.

Crash ==
  /\ partial' = (partial \/ (Mutant = "publishPartial" /\ verOp \in {"saving", "restoreSave", "restoreStage"}))
  /\ verOp' = "idle"
  /\ target' = 0
  /\ rebuild' = "idle"
  /\ chat' = IF chat = "preparing" THEN "idle" ELSE chat
  /\ UNCHANGED <<live, saved, currentVer, restoredNote, mustNotify,
                 printValid, overlap, lostWork, missedNote>>

Next ==
  \/ SendPrepare
  \/ SendCommit
  \/ ChatFinish
  \/ ChatStop
  \/ ChatRetry
  \/ RebuildStart
  \/ RebuildFinish
  \/ SaveStart
  \/ SaveCommit
  \/ RestoreStart
  \/ RestoreSaveCommit
  \/ RestoreSwap
  \/ Crash

Spec == Init /\ [][Next]_vars

Exclusive == ~overlap
NeverLoseWork == ~lostWork
CompleteOrAbsent == ~partial
AgentLearnsRestore == ~missedNote
PrintRuleHolds == printValid
========================================================================
