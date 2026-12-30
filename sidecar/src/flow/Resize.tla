---------------------------- MODULE Resize ----------------------------
EXTENDS Naturals, FiniteSets

\* One design, two applies and a chat. Preparing includes attachment writes
\* before Pi sees the run. A failed turn waiting for a retry may resume.
CONSTANT Mutant
VARIABLES chat, jobs, params, model, published
vars == <<chat, jobs, params, model, published>>
Builders == {1, 2}
Active == {i \in Builders : jobs[i] \in {"building", "checked", "cancelled"}}
Free == [i \in Builders |-> "idle"]

Init == /\ chat = "idle"
        /\ jobs = Free
        /\ params = 0 /\ model = 0 /\ published = 0

Send == /\ chat = "idle"
        /\ jobs = Free \/ Mutant = "send"
        /\ chat' = "preparing"
        /\ UNCHANGED <<jobs, params, model, published>>

ChatStep ==
    /\ \/ /\ chat \in {"preparing", "waiting"} /\ chat' = "running"
       \/ /\ chat = "running" /\ chat' \in {"idle", "waiting"}
    /\ UNCHANGED <<jobs, params, model, published>>

Reserve(i) ==
    /\ jobs[i] = "idle"
    /\ jobs = Free \/ Mutant = "double"
    /\ chat /= "preparing" \/ Mutant = "early"
    /\ jobs' = [jobs EXCEPT ![i] = "reserved"]
    /\ UNCHANGED <<chat, params, model, published>>

\* The single Pi commit sees either a running turn or its wait, also on retry.
Build(i) ==
    /\ jobs[i] = "reserved"
    /\ chat \notin {"running", "waiting"} \/ Mutant = "live"
    /\ jobs' = [jobs EXCEPT ![i] = "building"]
    /\ UNCHANGED <<chat, params, model, published>>

Stage(i) ==
    /\ jobs[i] \in {"building", "checked"}
    /\ jobs' = [jobs EXCEPT ![i] = IF @ = "building" THEN "checked" ELSE "cancelled"]
    /\ UNCHANGED <<chat, params, model, published>>

\* Failure, refusal or stop. No staged file is live.
Drop(i) ==
    /\ jobs[i] /= "idle"
    /\ jobs' = [jobs EXCEPT ![i] = "idle"]
    /\ UNCHANGED <<chat, params, model, published>>

Swap(i) ==
    /\ jobs[i] = "checked" \/ (Mutant = "stopped" /\ jobs[i] = "cancelled")
    /\ jobs' = [jobs EXCEPT ![i] = "idle"]
    /\ params' = i
    /\ model' = IF Mutant = "split" THEN model ELSE i
    /\ published' = IF jobs[i] = "checked" THEN i ELSE published
    /\ UNCHANGED chat

\* A crash discards only private work. Pi can resume a committed turn.
Crash == /\ jobs' = Free
         /\ chat' = IF chat = "preparing" THEN "idle" ELSE chat
         /\ UNCHANGED <<params, model, published>>

Next == Send \/ ChatStep \/ Crash \/
        (\E i \in Builders : Reserve(i) \/ Build(i) \/ Stage(i) \/ Drop(i) \/ Swap(i))
Spec == Init /\ [][Next]_vars
Exclusive == Active = {} \/ (chat = "idle" /\ Cardinality(Active) = 1)
Whole == params = model /\ model = published
=======================================================================
