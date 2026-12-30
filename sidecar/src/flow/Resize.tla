---------------------------- MODULE Resize ----------------------------
EXTENDS Naturals, FiniteSets

\* One design, two applies and a chat. Preparing includes attachment writes
\* before Pi sees the run. A failed turn waiting for a retry may resume,
\* and an update restart reconciles an outdated running turn before rebuilds.
CONSTANT Mutant
VARIABLES chat, jobs, params, model, published, reconcile, retryDuringJob
vars == <<chat, jobs, params, model, published, reconcile, retryDuringJob>>
Builders == {1, 2}
Active == {i \in Builders : jobs[i] \in {"building", "checked", "cancelled"}}
Free == [i \in Builders |-> "idle"]

Init == /\ chat = "idle"
        /\ jobs = Free
        /\ params = 0 /\ model = 0 /\ published = 0
        /\ reconcile = "done"
        /\ retryDuringJob = FALSE

Send == /\ chat = "idle"
        /\ jobs = Free \/ Mutant = "send"
        /\ chat' = "preparing"
        /\ UNCHANGED <<jobs, params, model, published, reconcile, retryDuringJob>>

\* A retry from the window or a phone (#continue) refuses while a rebuild is reserved or active.
Retry == /\ chat = "waiting"
         /\ jobs = Free \/ Mutant = "retry"
         /\ chat' = "running"
         /\ retryDuringJob' = (retryDuringJob \/ jobs /= Free)
         /\ UNCHANGED <<jobs, params, model, published, reconcile>>

ChatStep ==
    /\ \/ /\ chat = "preparing" /\ chat' = "running"
       \/ /\ chat = "running" /\ reconcile = "done" /\ chat' \in {"idle", "waiting"}
    /\ UNCHANGED <<jobs, params, model, published, reconcile, retryDuringJob>>

\* After an app update restart, reconcile aborts an outdated running turn, then records its wait.
ReconcileAbort ==
    /\ reconcile = "aborting"
    /\ chat = "running"
    /\ chat' = "idle"
    /\ reconcile' = "recording"
    /\ UNCHANGED <<jobs, params, model, published, retryDuringJob>>

ReconcileRecord ==
    /\ reconcile = "recording"
    /\ chat' = "waiting"
    /\ reconcile' = "done"
    /\ UNCHANGED <<jobs, params, model, published, retryDuringJob>>

Reserve(i) ==
    /\ jobs[i] = "idle"
    /\ reconcile = "done" \/ Mutant = "reconcile"
    /\ jobs = Free \/ Mutant = "double"
    /\ chat /= "preparing" \/ Mutant = "early"
    /\ jobs' = [jobs EXCEPT ![i] = "reserved"]
    /\ UNCHANGED <<chat, params, model, published, reconcile, retryDuringJob>>

\* The single Pi commit sees either a running turn or its wait, also on retry.
Build(i) ==
    /\ jobs[i] = "reserved"
    /\ chat \notin {"running", "waiting"} \/ Mutant = "live"
    /\ jobs' = [jobs EXCEPT ![i] = "building"]
    /\ UNCHANGED <<chat, params, model, published, reconcile, retryDuringJob>>

Stage(i) ==
    /\ jobs[i] \in {"building", "checked"}
    /\ jobs' = [jobs EXCEPT ![i] = IF @ = "building" THEN "checked" ELSE "cancelled"]
    /\ UNCHANGED <<chat, params, model, published, reconcile, retryDuringJob>>

\* Failure, refusal or stop. No staged file is live.
Drop(i) ==
    /\ jobs[i] /= "idle"
    /\ jobs' = [jobs EXCEPT ![i] = "idle"]
    /\ UNCHANGED <<chat, params, model, published, reconcile, retryDuringJob>>

Swap(i) ==
    /\ jobs[i] = "checked" \/ (Mutant = "stopped" /\ jobs[i] = "cancelled")
    /\ jobs' = [jobs EXCEPT ![i] = "idle"]
    /\ params' = i
    /\ model' = IF Mutant = "split" THEN model ELSE i
    /\ published' = IF jobs[i] = "checked" THEN i ELSE published
    /\ UNCHANGED <<chat, reconcile, retryDuringJob>>

\* A crash discards only private work. Pi can resume a committed turn, or an update restart reconciles it.
Crash == /\ jobs' = Free
         /\ chat' = IF chat = "preparing" THEN "idle" ELSE chat
         /\ reconcile' \in IF chat = "running" THEN {"done", "aborting"} ELSE {"done"}
         /\ UNCHANGED <<params, model, published, retryDuringJob>>

Next == Send \/ Retry \/ ChatStep \/ ReconcileAbort \/ ReconcileRecord \/ Crash \/
        (\E i \in Builders : Reserve(i) \/ Build(i) \/ Stage(i) \/ Drop(i) \/ Swap(i))
Spec == Init /\ [][Next]_vars
Exclusive == Active = {} \/ (chat = "idle" /\ reconcile = "done" /\ Cardinality(Active) = 1)
NoRetryDuringRebuild == ~retryDuringJob
Whole == params = model /\ model = published
=======================================================================
