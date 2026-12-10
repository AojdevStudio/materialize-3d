--------------------------- MODULE BlenderSession ---------------------------
(***************************************************************************)
(* One project's Blender sessions, as sidecar/src/blender/session.ts keeps *)
(* them, and the manager that hands each call to the project's session.    *)
(*                                                                         *)
(* Each action is one step of the module:                                  *)
(*   Open    BlenderSessions.of(project) makes a session when none is the  *)
(*           project's.                                                    *)
(*   Begin   a call, or the model's `rebuild`, takes the session's turn.   *)
(*           Calls run one at a time, and each holds the turn until it     *)
(*           ends.                                                         *)
(*   Rebuild `rebuild` ends the session's Blender, and waits until it is   *)
(*           gone, so the Start that follows rebuilds from the files.      *)
(*   Start   a call finds no pair and starts a Blender with its server.    *)
(*           One started after the call's stop is ended at once (`own`).   *)
(*   Settle  the new pair's rebuild settles. The pair becomes the          *)
(*           session's, or is ended when the session closed meanwhile. A   *)
(*           signalled Blender can still settle before it dies, and stays  *)
(*           signalled.                                                    *)
(*   Throw   the rebuild throws or its script fails: the pair is ended.   *)
(*   Crash   a Blender or its server dies, at any time.                    *)
(*   Detect  the next call finds its pair dead and ends it.                *)
(*   Send    the call sends its request to the session's Blender, and      *)
(*           waits for the answer. A signalled Blender can still answer    *)
(*           until it dies.                                                *)
(*   End     the call ends without a stop: an answer, an error, or the     *)
(*           rebuild's note.                                               *)
(*   Stop    the call's turn stops: every Blender of the session is        *)
(*           signalled at once, one still starting, as after a crash,     *)
(*           included.                                                     *)
(*   Unwind  a stopped call ends once its Blenders are gone, the published *)
(*           one dropped, and throws the stop.                             *)
(*   Close   the chat closes: every Blender of the session is signalled at *)
(*           once, one still starting or rebuilding included.              *)
(*   Die     a signalled Blender is gone. It runs until then.              *)
(*   Done    every Blender of a closing session is gone: the manager lets  *)
(*           go of the session.                                            *)
(* A pair is one Blender and the server bound to it, which live and die    *)
(* together.                                                               *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
  MaxSessions,  \* sessions the project can have over time
  MaxStarts,    \* Blenders that can be started over time
  Mutant        \* "none" is the code. The others are broken variants.

Mutants == {"none", "early-unregister", "publish-before-rebuild", "close-spares-start", "stop-spares-start", "send-after-stop", "rebuild-keeps-old", "rebuild-after-close"}
ASSUME Mutant \in Mutants

Sessions == 1..MaxSessions
Ids == 1..MaxStarts
NoOne == 0

VARIABLES
  status,      \* session -> "none", "open", "closing", or "closed"
  registered,  \* the session the manager hands calls to, or NoOne
  owner,       \* Blender -> the session that started it, or NoOne
  life,        \* Blender -> "none", "starting", "ready", "stopping", or "dead"
  published,   \* session -> the Blender its calls go to, or NoOne
  settled,     \* the Blenders whose scene was rebuilt from the script
  next,        \* the next Blender id
  call,        \* session -> "none", or the call that holds its turn: "call", "sent" once it sent its request,
               \* "rebuild", or "rebuilt" once `rebuild` ended the old Blender
  stopped,     \* session -> whether that call's turn has stopped
  sentStopped  \* whether a stopped call ever reached a Blender

vars == <<status, registered, owner, life, published, settled, next, call, stopped, sentStopped>>
calls == <<call, stopped, sentStopped>>

Alive(i) == life[i] \in {"starting", "ready", "stopping"}

Init ==
  /\ status = [s \in Sessions |-> "none"]
  /\ registered = NoOne
  /\ owner = [i \in Ids |-> NoOne]
  /\ life = [i \in Ids |-> "none"]
  /\ published = [s \in Sessions |-> NoOne]
  /\ settled = {}
  /\ next = 1
  /\ call = [s \in Sessions |-> "none"]
  /\ stopped = [s \in Sessions |-> FALSE]
  /\ sentStopped = FALSE

Open(s) ==
  /\ registered = NoOne /\ status[s] = "none"
  /\ status' = [status EXCEPT ![s] = "open"]
  /\ registered' = s
  /\ UNCHANGED <<owner, life, published, settled, next, calls>>

Begin(s, kind) ==
  /\ registered = s /\ status[s] = "open" /\ call[s] = "none"
  /\ call' = [call EXCEPT ![s] = kind]
  /\ UNCHANGED <<status, registered, owner, life, published, settled, next, stopped, sentStopped>>

\* The drop is awaited before the start, so the old Blender is gone, not only signalled. A dead one is dropped too.
Rebuild(s) ==
  /\ call[s] = "rebuild"
  /\ life' = IF published[s] = NoOne \/ Mutant = "rebuild-keeps-old" THEN life ELSE [life EXCEPT ![published[s]] = "dead"]
  /\ published' = [published EXCEPT ![s] = NoOne]
  /\ call' = [call EXCEPT ![s] = "rebuilt"]
  /\ UNCHANGED <<status, registered, owner, settled, next, stopped, sentStopped>>

\* Calls go to the registered session one at a time, so it starts one pair at most. A start that fails, or was ended
\* by a stop, is awaited until its Blender is gone, so no start follows one still dying.
\* Nothing starts once the session closes, a rebuild that waited for its old Blender while the close came included.
Start(s) ==
  /\ registered = s /\ published[s] = NoOne /\ call[s] \in {"call", "rebuilt"}
  /\ \/ status[s] = "open"
     \/ Mutant = "rebuild-after-close" /\ status[s] = "closing" /\ call[s] = "rebuilt"
  /\ ~\E i \in Ids : owner[i] = s /\ life[i] \in {"starting", "stopping"}
  /\ next <= MaxStarts
  /\ owner' = [owner EXCEPT ![next] = s]
  /\ life' = [life EXCEPT ![next] = IF stopped[s] THEN "stopping" ELSE "starting"]
  /\ published' = IF Mutant = "publish-before-rebuild" THEN [published EXCEPT ![s] = next] ELSE published
  /\ next' = next + 1
  /\ UNCHANGED <<status, registered, settled, calls>>

Settle(i) ==
  /\ life[i] \in {"starting", "stopping"} /\ i \notin settled
  /\ settled' = settled \cup {i}
  /\ IF status[owner[i]] = "open"
     THEN /\ life' = [life EXCEPT ![i] = IF life[i] = "starting" THEN "ready" ELSE "stopping"]
          /\ published' = [published EXCEPT ![owner[i]] = i]
     ELSE /\ life' = [life EXCEPT ![i] = "dead"]
          /\ UNCHANGED published
  /\ UNCHANGED <<status, registered, owner, next, calls>>

Throw(i) ==
  /\ life[i] = "starting"
  /\ life' = [life EXCEPT ![i] = IF Mutant = "publish-before-rebuild" THEN "ready" ELSE "dead"]
  /\ UNCHANGED <<status, registered, owner, published, settled, next, calls>>

Crash(i) ==
  /\ Alive(i)
  /\ life' = [life EXCEPT ![i] = "dead"]
  /\ UNCHANGED <<status, registered, owner, published, settled, next, calls>>

Detect(s) ==
  /\ published[s] /= NoOne /\ life[published[s]] = "dead"
  /\ published' = [published EXCEPT ![s] = NoOne]
  /\ UNCHANGED <<status, registered, owner, life, settled, next, calls>>

Close(s) ==
  /\ status[s] = "open"
  /\ status' = [status EXCEPT ![s] = "closing"]
  /\ life' = [i \in Ids |->
       IF owner[i] = s /\ life[i] \in {"starting", "ready"} /\ (Mutant /= "close-spares-start" \/ i = published[s]) THEN "stopping" ELSE life[i]]
  /\ published' = [published EXCEPT ![s] = NoOne]
  /\ registered' = IF Mutant = "early-unregister" /\ registered = s THEN NoOne ELSE registered
  /\ UNCHANGED <<owner, settled, next, calls>>

Die(i) ==
  /\ life[i] = "stopping"
  /\ life' = [life EXCEPT ![i] = "dead"]
  /\ UNCHANGED <<status, registered, owner, published, settled, next, calls>>

\* `close` awaits the queue, so the session is let go only once its call has ended.
Done(s) ==
  /\ status[s] = "closing" /\ call[s] = "none"
  /\ \A i \in Ids : owner[i] = s => ~Alive(i)
  /\ status' = [status EXCEPT ![s] = "closed"]
  /\ registered' = IF registered = s THEN NoOne ELSE registered
  /\ UNCHANGED <<owner, life, published, settled, next, calls>>

\* A stopped call never reaches a Blender: callNow checks the stop right before it sends.
Send(s) ==
  /\ call[s] = "call" /\ published[s] /= NoOne /\ life[published[s]] \in {"ready", "stopping"}
  /\ (~stopped[s] \/ Mutant = "send-after-stop")
  /\ sentStopped' = (sentStopped \/ stopped[s])
  /\ call' = [call EXCEPT ![s] = "sent"]
  /\ UNCHANGED <<status, registered, owner, life, published, settled, next, stopped>>

\* A call waits for its start, and for a failed start's Blender to end, so it cannot end while one is starting or dying.
End(s) ==
  /\ call[s] /= "none" /\ ~stopped[s]
  /\ \A i \in Ids : owner[i] = s => life[i] \notin {"starting", "stopping"}
  /\ call' = [call EXCEPT ![s] = "none"]
  /\ UNCHANGED <<status, registered, owner, life, published, settled, next, stopped, sentStopped>>

\* The stop's listener signals every live process of the session, a Blender still starting after a crash included.
Stop(s) ==
  /\ call[s] /= "none" /\ ~stopped[s]
  /\ stopped' = [stopped EXCEPT ![s] = TRUE]
  /\ life' = [i \in Ids |->
       IF owner[i] = s /\ life[i] \in {"starting", "ready"} /\ (Mutant /= "stop-spares-start" \/ i = published[s]) THEN "stopping" ELSE life[i]]
  /\ UNCHANGED <<status, registered, owner, published, settled, next, call, sentStopped>>

\* The stopped call ends once its work has settled, whether it returned or threw: no Blender of the session is starting
\* or dying, and the published one, if it outlived the stop, is dropped and awaited.
Unwind(s) ==
  /\ call[s] /= "none" /\ stopped[s]
  /\ \A i \in Ids : owner[i] = s => life[i] \notin {"starting", "stopping"}
  /\ life' = [i \in Ids |-> IF i = published[s] THEN "dead" ELSE life[i]]
  /\ published' = [published EXCEPT ![s] = NoOne]
  /\ call' = [call EXCEPT ![s] = "none"]
  /\ stopped' = [stopped EXCEPT ![s] = FALSE]
  /\ UNCHANGED <<status, registered, owner, settled, next, sentStopped>>

Next ==
  \/ \E s \in Sessions :
       \/ Open(s) \/ Begin(s, "call") \/ Begin(s, "rebuild") \/ Rebuild(s) \/ Start(s) \/ Detect(s)
       \/ Send(s) \/ End(s) \/ Stop(s) \/ Unwind(s) \/ Close(s) \/ Done(s)
  \/ \E i \in Ids : Settle(i) \/ Throw(i) \/ Crash(i) \/ Die(i)

Spec == Init /\ [][Next]_vars

\* Never two Blenders on one project's files.
OneBlender == Cardinality({i \in Ids : Alive(i)}) <= 1

\* A session publishes only a Blender whose scene was rebuilt after it started, so a call reaches no other.
CallsOnRebuilt == \A s \in Sessions : published[s] /= NoOne => published[s] \in settled

\* A closing session waits for no start: its Blenders end at once.
CloseEndsStarts == \A i \in Ids : owner[i] /= NoOne /\ status[owner[i]] = "closing" => life[i] /= "starting"

\* A stop waits for no start either: a Blender that was starting when the turn stopped, as after a crash, ends at once.
StopEndsStarts == \A i \in Ids : owner[i] /= NoOne /\ stopped[owner[i]] => life[i] /= "starting"

\* A call whose turn stopped never reaches a Blender.
StoppedSendsNothing == ~sentStopped

\* A closed session leaves no Blender running.
ClosedLeavesNothing == \A i \in Ids : owner[i] /= NoOne /\ status[owner[i]] = "closed" => ~Alive(i)

TypeOK ==
  /\ registered \in Sessions \cup {NoOne}
  /\ next \in 1..(MaxStarts + 1)
  /\ \A i \in Ids : life[i] \in {"none", "starting", "ready", "stopping", "dead"}
  /\ call \in [Sessions -> {"none", "call", "sent", "rebuild", "rebuilt"}] /\ stopped \in [Sessions -> BOOLEAN] /\ sentStopped \in BOOLEAN
=============================================================================
