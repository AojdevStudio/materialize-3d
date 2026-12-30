--------------------------- MODULE UpdateRestart ---------------------------
(***************************************************************************)
(* What "Update now" can cut off when it restarts the app.                 *)
(*                                                                         *)
(* Each action is one indivisible step in the code it names:               *)
(*   src-tauri/src/build_gate.rs              BuildGate, OwnedRunning,     *)
(*                                            Closed                       *)
(*   src-tauri/src/updater.rs                 update_install,              *)
(*                                            install_when_idle            *)
(*   src-tauri/src/sidecar.rs                 a slice takes its own pass   *)
(*                                            (take_pass), and the         *)
(*   sidecar/src/busy.ts                      sidecar's work takes a pass  *)
(*   sidecar/src/chat.ts                      (set_busy) before a send's   *)
(*   sidecar/src/app.ts                       first commit and before work *)
(*                                            a crash cut off resumes, and *)
(*                                            drops it once no task is     *)
(*                                            pending or running, after    *)
(*                                            its last commit              *)
(* Tauri's AppHandle::restart from an async command asks the event loop to *)
(* exit, then calls std::process::exit(0), which stops every other thread  *)
(* wherever it is. That is the Exit action.                                *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
  Builds,      \* tasks that each hold at most one build pass at a time
  Slice,       \* the member of Builds that is a slice Rust runs for the sidecar
  Turn,        \* the member of Builds that is the sidecar's work (busy.ts)
  MaxStarts,   \* starts per build task. 0 means no limit.
  MaxUpdates,  \* how many times update_install can run
  Mutant       \* "none" is the code. The others are broken variants.

Mutants == {"none", "drop-offer", "no-timeout", "block-prefetch", "quit-during-update", "update-during-quit", "skip-picker", "ignore-paste", "sample-late", "stale-save", "skip-save", "split-close", "late-subscribe", "ungated-slice",
            "guard-dropped", "guard-leaked", "ungated-turn", "early-release"}
ASSUME Mutant \in Mutants /\ Slice \in Builds /\ Turn \in Builds /\ Turn /= Slice /\ MaxStarts \in Nat

VARIABLES
  quitting,   \* QuitFlush has accepted a normal quit or close
  running,    \* Builds.running in the gate's watch channel
  closed,     \* Builds.closed in the gate's watch channel
  unseen,     \* the updater's watch::Receiver holds a change it has not seen
  build,      \* build task -> "idle", "running", or "writing" (mutant
              \* early-release: the sidecar still committing after its pass
              \* is gone)
  starts,     \* build task -> starts so far, counted only when MaxStarts > 0
  late,       \* reply number of a timed-out draft save that can still finish
  saved,      \* the window finished the save and may restore the project
  upd,        \* where update_install is
  picker,     \* an Attach selection or pasted picture is still pending
  failedPaste, \* latest failure since Click, before or during the final save
  updates     \* update_install runs so far

vars == <<quitting, running, closed, unseen, build, starts, upd, updates, saved, late, picker, failedPaste>>

Waiting == {"top", "check", "close", "mark", "sleep"}
Alive == upd /= "exited"

Init ==
  /\ quitting = FALSE
  /\ picker = FALSE /\ failedPaste = "none"
  /\ running = 0
  /\ closed = FALSE
  /\ unseen = FALSE
  /\ build = [b \in Builds |-> "idle"]
  /\ starts = [b \in Builds |-> 0]
  /\ upd = "idle"
  /\ saved = FALSE /\ late = 0
  /\ updates = 0

----------------------------------------------------------------------------
(* Builds. A slice Rust runs for the sidecar takes its own pass           *)
(* (take_pass, through BuildGate::enter_owned) and holds it until it       *)
(* returns. The sidecar asks for a pass (set_busy) before a send commits   *)
(* and before work a crash cut off resumes, and gives it back once no task *)
(* is pending or running, after its last commit. Turn is that work. A task *)
(* that waits, sleeps, or holds a sign-in wait does none until something   *)
(* wakes it, and it resumes after a restart, so the model has no step for  *)
(* it. A request from a sidecar run that ended takes no pass.              *)

Gated(b) ==
  /\ ~(Mutant = "ungated-slice" /\ b = Slice)
  /\ ~(Mutant = "ungated-turn" /\ b = Turn)

\* Mutant early-release: the sidecar drops its pass before its last commit.
EarlyRelease(b) == Mutant = "early-release" /\ b = Turn

CanStart(b) ==
  /\ Alive
  /\ build[b] = "idle"
  /\ (MaxStarts = 0 \/ starts[b] < MaxStarts)

Started(b) ==
  /\ build' = [build EXCEPT ![b] = "running"]
  /\ starts' = IF MaxStarts = 0 THEN starts ELSE [starts EXCEPT ![b] = @ + 1]

\* BuildGate::enter_owned. One send_if_modified. A refused enter changes nothing.
Enter(b) ==
  /\ CanStart(b) /\ Gated(b) /\ ~closed
  /\ running' = running + 1
  /\ unseen' = TRUE
  /\ Started(b)
  /\ UNCHANGED <<quitting, closed, upd, updates, saved, late, picker, failedPaste>>

\* Mutants ungated-slice and ungated-turn: the task runs without a pass.
StartUngated(b) ==
  /\ CanStart(b) /\ ~Gated(b)
  /\ Started(b)
  /\ UNCHANGED <<quitting, running, closed, unseen, upd, updates, saved, late, picker, failedPaste>>

\* Drop for OwnedRunning. One send_modify, which always notifies.
Leave(b) ==
  /\ Alive /\ build[b] = "running" /\ ~EarlyRelease(b)
  /\ build' = [build EXCEPT ![b] = "idle"]
  /\ IF Gated(b)
       THEN running' = running - 1 /\ unseen' = TRUE
       ELSE UNCHANGED <<running, unseen>>
  /\ UNCHANGED <<quitting, closed, starts, upd, updates, saved, late, picker, failedPaste>>

\* Mutant early-release: the pass drops while the sidecar still has its last
\* commit to make.
ReleaseEarly(b) ==
  /\ Alive /\ build[b] = "running" /\ EarlyRelease(b)
  /\ build' = [build EXCEPT ![b] = "writing"]
  /\ running' = running - 1 /\ unseen' = TRUE
  /\ UNCHANGED <<quitting, closed, starts, upd, updates, saved, late, picker, failedPaste>>

FinishWrite(b) ==
  /\ Alive /\ build[b] = "writing"
  /\ build' = [build EXCEPT ![b] = "idle"]
  /\ UNCHANGED <<quitting, running, closed, unseen, starts, upd, updates, saved, late, picker, failedPaste>>

----------------------------------------------------------------------------
(* update_install. It holds the PendingUpdate lock for the whole run, so   *)
(* only one runs at a time.                                                *)

\* A check runs in the background. Builds can start both during download
\* and while the verified offer waits for a click.
Prefetch ==
  /\ upd = "idle" /\ upd' = "download"
  /\ closed' = IF Mutant = "block-prefetch" THEN TRUE ELSE closed
  /\ UNCHANGED <<quitting, running, unseen, build, starts, updates, saved, late, picker, failedPaste>>

\* No further bytes arrive. The read deadline expires independently of builds.
Stall ==
  /\ upd = "download" /\ upd' = "stalled"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

ReadTimeout ==
  /\ upd = "stalled" /\ Mutant /= "no-timeout" /\ upd' = "idle"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

\* Settings can recheck a verified offer. A failed request must leave it
\* usable. A successful check can also withdraw it (the feed is current).
Recheck ==
  /\ upd \in {"ready", "offline"} /\ upd' = "recheck"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

RecheckFails ==
  /\ upd = "recheck" /\ upd' = "offline"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

NoOffer ==
  /\ upd \in {"download", "recheck"} /\ upd' = "idle"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

Downloaded ==
  /\ upd \in {"download", "recheck"} /\ upd' = "ready"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

Click ==
  /\ (upd = "ready" \/ (upd = "offline" /\ Mutant /= "drop-offer")) /\ updates < MaxUpdates
  /\ upd' = "top" /\ unseen' = FALSE
  /\ updates' = updates + 1 /\ saved' = FALSE /\ failedPaste' = "none"
  /\ UNCHANGED <<quitting, running, closed, build, starts, late, picker>>

\* Loop top: changes.borrow_and_update(). Mutant late-subscribe moves it
\* after the idle check (MarkSeen).
Top ==
  /\ upd = "top" /\ upd' = "check"
  /\ unseen' = IF Mutant = "late-subscribe" THEN unseen ELSE FALSE
  /\ UNCHANGED <<quitting, running, closed, build, starts, updates, saved, late, picker, failedPaste>>

Busy == running > 0 \/ closed

\* The idle check and the close in one send_if_modified.
CheckAndClose ==
  /\ upd = "check" /\ ~Busy /\ Mutant /= "split-close"
  /\ closed' = TRUE /\ unseen' = TRUE /\ upd' = "claim"
  /\ UNCHANGED <<quitting, running, build, starts, updates, saved, late, picker, failedPaste>>

\* Mutant split-close: read running, then close in a second send.
CheckOnly ==
  /\ upd = "check" /\ ~Busy /\ Mutant = "split-close"
  /\ upd' = "close"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

CloseLate ==
  /\ upd = "close"
  /\ closed' = TRUE /\ unseen' = TRUE /\ upd' = "claim"
  /\ UNCHANGED <<quitting, running, build, starts, updates, saved, late, picker, failedPaste>>

\* send_if_modified returned false: no change, no notification.
CheckBusy ==
  /\ upd = "check" /\ Busy
  /\ upd' = IF Mutant = "late-subscribe" THEN "mark" ELSE "sleep"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

MarkSeen ==
  /\ upd = "mark" /\ upd' = "sleep" /\ unseen' = FALSE
  /\ UNCHANGED <<quitting, running, closed, build, starts, updates, saved, late, picker, failedPaste>>

\* changes.changed().await returns once the channel holds an unseen change.
Wake ==
  /\ upd = "sleep" /\ unseen
  /\ upd' = "top" /\ unseen' = FALSE
  /\ UNCHANGED <<quitting, running, closed, build, starts, updates, saved, late, picker, failedPaste>>

\* Drop for Closed on an error return. Mutant guard-leaked never drops it.
Reopen ==
  /\ upd' = "ready" /\ saved' = FALSE
  /\ late' = IF upd = "save" THEN updates ELSE late
  /\ IF Mutant = "guard-leaked"
       THEN UNCHANGED <<closed, unseen>>
       ELSE closed' = FALSE /\ unseen' = TRUE
  /\ UNCHANGED <<quitting, running, build, starts, updates, picker, failedPaste>>

\* QuitFlush serializes the two shutdown paths. A normal quit can be
\* cancelled on save failure. A successful quit does not return to idle.
Committing == upd \in {"save", "install", "restarting", "exited"}
Quit ==
  /\ Alive /\ ~quitting /\ (~Committing \/ Mutant = "quit-during-update")
  /\ quitting' = TRUE
  /\ UNCHANGED <<running, closed, unseen, build, starts, upd, updates, saved, late, picker, failedPaste>>

CancelQuit ==
  /\ quitting /\ quitting' = FALSE
  /\ UNCHANGED <<running, closed, unseen, build, starts, upd, updates, saved, late, picker, failedPaste>>

Claim ==
  /\ upd = "claim"
  /\ IF quitting /\ Mutant /= "update-during-quit"
       THEN Reopen
       ELSE /\ upd' = IF Mutant = "skip-save" THEN "install" ELSE "save"
            /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

\* save_window accepts only this click's successful reply. Failure or timeout reopens the gate.
Saved ==
  /\ ~picker \/ Mutant = "skip-picker"
  /\ failedPaste = "none" \/ Mutant = "ignore-paste" \/ (Mutant = "sample-late" /\ failedPaste = "beforeSave")
  /\ upd = "save" /\ upd' = "install" /\ saved' = TRUE
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, late, picker, failedPaste>>

\* A paste can fail while a build is running, before the window even receives the save request.
PasteFails ==
  /\ upd \in Waiting \cup {"claim", "save"} /\ picker /\ picker' = FALSE
  /\ failedPaste' = IF upd = "save" THEN "duringSave" ELSE "beforeSave"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, upd, updates, saved, late>>

SaveFails == upd = "save" /\ Reopen

\* A delayed write in drafts.ts may finish after cleanup or even during another attempt.
\* The reply must still belong to the active save before writing the resume marker.
LateSave ==
  /\ Alive /\ late > 0
  /\ late' = 0
  /\ saved' = IF Mutant = "stale-save" \/ (upd = "save" /\ late = updates) THEN TRUE ELSE saved
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, upd, updates, picker, failedPaste>>

\* update.install, then install_when_idle returns the Closed guard and
\* update_install binds it to _closed until the restart. Mutant
\* guard-dropped binds it to _, which drops it at once.
InstallOk ==
  /\ upd = "install" /\ upd' = "restarting"
  /\ IF Mutant = "guard-dropped"
       THEN closed' = FALSE /\ unseen' = TRUE
       ELSE UNCHANGED <<closed, unseen>>
  /\ UNCHANGED <<quitting, running, build, starts, updates, saved, late, picker, failedPaste>>

InstallFails == upd = "install" /\ Reopen

\* app.restart() asked the event loop to exit. process::exit(0) follows.
Exit ==
  /\ upd = "restarting" /\ upd' = "exited"
  /\ UNCHANGED <<quitting, running, closed, unseen, build, starts, updates, saved, late, picker, failedPaste>>

----------------------------------------------------------------------------
OpenPicker ==
  /\ ~picker /\ ~Committing
  /\ picker' = TRUE /\ UNCHANGED <<failedPaste, quitting, running, closed, unseen, build, starts, upd, updates, saved, late>>

\* Either cancelled or added to the original draft, which Saved then flushes.
FinishPicker ==
  /\ Alive /\ picker /\ picker' = FALSE /\ UNCHANGED <<failedPaste, quitting, running, closed, unseen, build, starts, upd, updates, saved, late>>

Next ==
  \/ Quit \/ CancelQuit
  \/ Claim
  \/ OpenPicker \/ FinishPicker
  \/ \E b \in Builds : Enter(b) \/ StartUngated(b) \/ Leave(b) \/ ReleaseEarly(b) \/ FinishWrite(b)
  \/ Stall \/ ReadTimeout
  \/ Prefetch \/ Recheck \/ RecheckFails \/ NoOffer \/ Downloaded \/ Click
  \/ Top \/ CheckAndClose \/ CheckOnly \/ CloseLate \/ CheckBusy \/ MarkSeen \/ Wake
  \/ Saved \/ PasteFails \/ SaveFails \/ LateSave \/ InstallOk \/ InstallFails \/ Exit

\* The updater's wait loop and every running build make progress. Nothing
\* forces a build or a click to start.
Fairness ==
  /\ WF_vars(ReadTimeout)
  /\ WF_vars(Top) /\ WF_vars(CheckAndClose) /\ WF_vars(CheckOnly)
  /\ WF_vars(CloseLate) /\ WF_vars(CheckBusy) /\ WF_vars(MarkSeen) /\ WF_vars(Wake)
  /\ \A b \in Builds : WF_vars(Leave(b)) /\ WF_vars(ReleaseEarly(b)) /\ WF_vars(FinishWrite(b))

Spec == Init /\ [][Next]_vars /\ Fairness

----------------------------------------------------------------------------
(* Properties. Each is one check in scripts/check.sh.                      *)

\* The restart never kills a build, a slice, or the sidecar's work, nor cuts
\* its last commit.
NoBuildCutOff == upd = "exited" => \A b \in Builds : build[b] = "idle"

\* From the idle check to the restart, the gate is closed and no build runs.
GateHeldUntilRestart ==
  (upd = "claim" \/ Committing) =>
    closed /\ \A b \in Builds : build[b] = "idle"

PrefetchLeavesGateOpen == upd \in {"download", "ready", "stalled", "recheck", "offline"} => ~closed

OfflineOfferUsable == (upd = "offline" /\ updates < MaxUpdates) => ENABLED Click

StallReleasesCheck == (upd = "stalled") ~> (upd = "idle")

OneShutdown == ~(quitting /\ Committing)

NoStaleResume == saved => upd \in {"install", "restarting", "exited"}

NoPickerCutOff == upd \in {"install", "restarting", "exited"} => ~picker

SavedBeforeInstall == upd \in {"install", "restarting", "exited"} => saved /\ failedPaste = "none"

\* A failed update leaves builds free to start again.
FailedUpdateReopens == upd \in {"idle", "ready"} => ~closed

\* A waiting update goes ahead once the builds let it.
UpdateGoesAhead == (upd \in Waiting) ~> (upd \notin Waiting)
=============================================================================
