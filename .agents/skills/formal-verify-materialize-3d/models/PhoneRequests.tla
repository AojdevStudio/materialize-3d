--------------------------- MODULE PhoneRequests ---------------------------
(***************************************************************************)
(* What a paired phone can start, stop, retry, and mark on the computer.   *)
(*                                                                         *)
(* One draft, the design it starts, and the work that runs in that design. *)
(* Each action is one indivisible step in the code it names:               *)
(*   sidecar/src/mobile.ts   a request arrives, and its token is read      *)
(*   sidecar/src/store.ts    the commit that makes a draft's project, the  *)
(*                           printed mark, and forgetting a phone          *)
(*   sidecar/src/chat.ts     the commits that send, retry, and stop, and   *)
(*                           the abort that carries out a saved stop       *)
(* A request can wait anywhere between two steps, its answer can get lost, *)
(* the phone can ask again, the computer can forget the phone, and the     *)
(* sidecar can restart. A restart drops every request and every abort in   *)
(* flight, and keeps what a commit saved.                                  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
  Reqs,         \* requests that can be in flight at once
  Phones,       \* every phone that knows the address
  Paired,       \* the phones the computer paired
  MaxAsks,      \* requests in all, repeats included
  MaxWork,      \* pieces of work in the design
  MaxRestarts,  \* sidecar restarts
  Mutant        \* "none" is the code. The others are broken variants.

Mutants == {"none", "token-once", "made-unrecorded", "message-again",
            "stop-unnamed", "stop-unsaved", "stop-twice", "stop-forgotten",
            "retry-unnamed", "retry-split", "words-twice",
            "any-turn-counts"}
ASSUME Mutant \in Mutants /\ Paired \subseteq Phones

Mac == "mac"    \* the computer's own window, which needs no pairing
Askers == Phones \cup {Mac}
Kinds == {"start", "stop", "retry", "mark"}

VARIABLES
  paired,     \* phones the store lists now
  req,        \* request -> what it asks, for whom, and where it is
  asks,       \* requests made so far
  restarts,   \* restarts so far
  up,         \* the sidecar runs and takes requests
  recorded,   \* the store knows which project the draft made
  message,    \* the draft's message is in its chat
  taken,      \* the person at the computer edited or sent a cut-off start's words
  work,       \* the id of the newest work, 0 before the first
  phase,      \* that work: "none", "running", "failed", or "ended"
  stopping,   \* the work a saved stop still has to end, or 0
  recover,    \* a restart's own finish of a saved stop: "none", "abort", or "clear"
  \* What happened, for the rules only. No action reads these.
  designs,    \* projects the draft made
  jobs,       \* times the draft's message started work
  reruns,     \* work -> times a retry that named it ran it again
  intruded,   \* a phone that was not paired saved a change
  overreach,  \* a stop or a retry acted on work it did not name
  misled      \* a start was answered yes with its words still unsent

vars == <<paired, req, asks, restarts, up, recorded, message, work, phase,
          stopping, recover, taken, designs, jobs, reruns, intruded, overreach,
          misled>>

Free == [kind |-> "none", who |-> Mac, work |-> 0, at |-> "free"]

Init ==
  /\ paired = Paired
  /\ req = [r \in Reqs |-> Free]
  /\ asks = 0
  /\ restarts = 0
  /\ up = TRUE
  /\ recorded = FALSE
  /\ message = FALSE
  /\ work = 0
  /\ phase = "none"
  /\ stopping = 0
  /\ recover = "none"
  /\ designs = 0
  /\ jobs = 0
  /\ reruns = [w \in 1..MaxWork |-> 0]
  /\ intruded = FALSE
  /\ overreach = FALSE
  /\ taken = FALSE
  /\ misled = FALSE

----------------------------------------------------------------------------
Known(who) == who = Mac \/ who \in paired
(* The check inside a commit. The broken variant trusts the token read when *)
(* the request arrived.                                                     *)
Allowed(who) == Known(who) \/ Mutant = "token-once"
Saves(who) == intruded' = (intruded \/ ~Known(who))
Goto(r, at) == req' = [req EXCEPT ![r].at = at]
Done(r) == req' = [req EXCEPT ![r] = Free]
Refuse(r) ==
  /\ Done(r)
  /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

(* A request names the work its sender saw, which may be old by now. A     *)
(* repeat after a lost answer is one more request for the same thing.      *)
Ask(r) ==
  /\ up /\ req[r].at = "free" /\ asks < MaxAsks
  /\ \E k \in Kinds, who \in Askers, w \in 0..work :
       /\ (k \in {"stop", "retry"}) = (w > 0)
       /\ req' = [req EXCEPT ![r] = [kind |-> k, who |-> who, work |-> w, at |-> "arrived"]]
  /\ asks' = asks + 1
  /\ UNCHANGED <<paired, restarts, up, recorded, message, work, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

ReadToken(r) ==
  /\ up /\ req[r].at = "arrived"
  /\ IF Known(req[r].who) THEN Goto(r, "known") ELSE Done(r)
  /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

(* Start, first commit: the draft's project, found or made.                *)
MakeDesign(r) ==
  /\ up /\ req[r].kind = "start" /\ req[r].at = "known"
  /\ IF ~Allowed(req[r].who) THEN Refuse(r)
     ELSE
       /\ IF recorded THEN UNCHANGED <<recorded, designs, intruded>>
          ELSE /\ designs' = designs + 1
               /\ recorded' = (Mutant /= "made-unrecorded")
               /\ Saves(req[r].who)
       /\ Goto(r, "made")
       /\ UNCHANGED <<paired, asks, restarts, up, message, work, phase,
                      stopping, jobs, reruns, overreach>>

(* The broken variant records the project in a commit of its own.          *)
RecordDesign(r) ==
  /\ Mutant = "made-unrecorded"
  /\ up /\ req[r].at = "made" /\ ~recorded
  /\ recorded' = TRUE
  /\ UNCHANGED <<paired, req, asks, restarts, up, message, work, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

(* Start, second commit: the message and its work. A cut-off start leaves  *)
(* its words at the computer. A repeat is answered yes once they are in    *)
(* the chat or the person there took them over, waits its turn while other *)
(* work runs, and otherwise sends them.                                    *)
SendMessage(r) ==
  /\ up /\ req[r].at = "made" /\ recorded
  /\ IF ~Allowed(req[r].who) THEN Refuse(r) /\ UNCHANGED misled
     ELSE IF \/ (message /\ Mutant /= "message-again")
             \/ (taken /\ Mutant /= "words-twice")
             \/ (work > 0 /\ Mutant = "any-turn-counts")
     THEN Refuse(r) /\ misled' = (misled \/ ~(message \/ taken))
     ELSE IF phase = "running" \/ stopping /= 0 THEN Refuse(r) /\ UNCHANGED misled
     ELSE
       /\ work < MaxWork
       /\ message' = TRUE
       /\ jobs' = jobs + 1
       /\ work' = work + 1
       /\ phase' = "running"
       /\ UNCHANGED misled
       /\ Saves(req[r].who)
       /\ Done(r)
       /\ UNCHANGED <<paired, asks, restarts, up, recorded, stopping, designs,
                      reruns, overreach>>

(* Stop: one commit checks the phone and the work, and saves the stop.     *)
(* While it is saved no new work starts, so the abort, which ends whatever *)
(* the chat runs when it lands, can only meet that work. A second stop of  *)
(* the same work waits for the first one's abort.                          *)
SaveStop(r) ==
  /\ up /\ req[r].kind = "stop" /\ req[r].at = "known"
  /\ IF \/ ~Allowed(req[r].who)
        \/ (phase /= "running" /\ stopping = 0)
        \/ (req[r].work /= work /\ Mutant /= "stop-unnamed")
     THEN Refuse(r)
     ELSE
       /\ IF stopping /= 0 /\ Mutant /= "stop-twice"
          THEN Goto(r, "joined") /\ UNCHANGED <<stopping, intruded>>
          ELSE /\ Goto(r, "aborting")
               /\ stopping' = IF Mutant = "stop-unsaved" THEN 0 ELSE work
               /\ Saves(req[r].who)
       /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work,
                      phase, designs, jobs, reruns, overreach>>

Abort(r) ==
  /\ up /\ req[r].at = "aborting"
  /\ IF phase = "running"
     THEN phase' = "ended" /\ overreach' = (overreach \/ work /= req[r].work)
     ELSE UNCHANGED <<phase, overreach>>
  /\ Goto(r, "aborted")
  /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work, stopping,
                 designs, jobs, reruns, intruded>>

ClearStop(r) ==
  /\ up /\ req[r].at = "aborted"
  /\ stopping' = 0
  /\ Done(r)
  /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work, phase,
                 designs, jobs, reruns, intruded, overreach>>

JoinedStop(r) == up /\ req[r].at = "joined" /\ stopping = 0 /\ Refuse(r)

(* Retry: one commit checks the phone and the work, runs it again, and     *)
(* gives the run a new id. So the old id never waits again.                *)
Retry(r) ==
  /\ up /\ req[r].kind = "retry" /\ req[r].at = "known"
  /\ IF \/ ~Allowed(req[r].who)
        \/ phase /= "failed"
        \/ stopping /= 0
        \/ (req[r].work /= work /\ Mutant /= "retry-unnamed")
     THEN Refuse(r)
     ELSE
       /\ work < MaxWork
       /\ phase' = "running"
       /\ reruns' = [reruns EXCEPT ![req[r].work] = @ + 1]
       /\ overreach' = (overreach \/ work /= req[r].work)
       /\ Saves(req[r].who)
       /\ IF Mutant = "retry-split"
          THEN Goto(r, "rerun") /\ UNCHANGED work
          ELSE Done(r) /\ work' = work + 1
       /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, stopping,
                      designs, jobs>>

(* The broken variant gives the run its id in a commit of its own.         *)
NumberRerun(r) ==
  /\ up /\ req[r].at = "rerun" /\ work < MaxWork
  /\ work' = work + 1
  /\ Done(r)
  /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

Mark(r) ==
  /\ up /\ req[r].kind = "mark" /\ req[r].at = "known"
  /\ IF ~Allowed(req[r].who) THEN Refuse(r)
     ELSE /\ Saves(req[r].who)
          /\ Done(r)
          /\ UNCHANGED <<paired, asks, restarts, up, recorded, message, work,
                         phase, stopping, designs, jobs, reruns, overreach>>

----------------------------------------------------------------------------
(* The rest of the world.                                                  *)
WorkEnds ==
  /\ up /\ phase = "running"
  /\ phase' \in {"failed", "ended"}
  /\ UNCHANGED <<paired, req, asks, restarts, up, recorded, message, work,
                 stopping, designs, jobs, reruns, intruded, overreach>>

SendWordsHere ==
  /\ up /\ recorded /\ ~message /\ ~taken
  /\ phase /= "running" /\ stopping = 0 /\ work < MaxWork
  /\ taken' = TRUE
  /\ work' = work + 1
  /\ phase' = "running"
  /\ jobs' = jobs + 1
  /\ UNCHANGED <<paired, req, asks, restarts, up, recorded, message, stopping,
                 designs, reruns, intruded, overreach>>

(* Any other message in the design, also before the draft's own went out.  *)
NextMessage ==
  /\ up /\ recorded /\ phase /= "running" /\ stopping = 0 /\ work < MaxWork
  /\ work' = work + 1
  /\ phase' = "running"
  /\ UNCHANGED <<paired, req, asks, restarts, up, recorded, message, stopping,
                 designs, jobs, reruns, intruded, overreach>>

Forget(p) ==
  /\ up /\ p \in paired
  /\ paired' = paired \ {p}
  /\ UNCHANGED <<req, asks, restarts, up, recorded, message, work, phase,
                 stopping, designs, jobs, reruns, intruded, overreach>>

Crash ==
  /\ up /\ restarts < MaxRestarts
  /\ up' = FALSE
  /\ restarts' = restarts + 1
  /\ req' = [r \in Reqs |-> Free]
  /\ recover' = "none"
  /\ UNCHANGED <<paired, asks, recorded, message, work, phase, stopping,
                 designs, jobs, reruns, intruded, overreach>>

(* The sidecar takes requests before it has finished a saved stop. Until it *)
(* has, the stop still stands, so no new work starts and a stop joins it.   *)
Boot ==
  /\ ~up
  /\ up' = TRUE
  /\ recover' = IF stopping /= 0 /\ Mutant /= "stop-forgotten" THEN "abort" ELSE "none"
  /\ UNCHANGED <<paired, req, asks, restarts, recorded, message, work, phase,
                 stopping, taken, designs, jobs, reruns, intruded, overreach,
                 misled>>

FinishStop ==
  /\ up
  /\ \/ /\ recover = "abort"
        /\ IF phase = "running"
           THEN phase' = "ended" /\ overreach' = (overreach \/ work /= stopping)
           ELSE UNCHANGED <<phase, overreach>>
        /\ recover' = "clear"
        /\ UNCHANGED stopping
     \/ /\ recover = "clear"
        /\ stopping' = 0
        /\ recover' = "none"
        /\ UNCHANGED <<phase, overreach>>
  /\ UNCHANGED <<paired, req, asks, restarts, up, recorded, message, work,
                 taken, designs, jobs, reruns, intruded, misled>>

Step(r) ==
  /\ \/ SendMessage(r)
     \/ /\ \/ ReadToken(r) \/ MakeDesign(r) \/ RecordDesign(r)
           \/ SaveStop(r) \/ Abort(r) \/ ClearStop(r) \/ JoinedStop(r)
           \/ Retry(r) \/ NumberRerun(r) \/ Mark(r)
        /\ UNCHANGED misled
  /\ UNCHANGED <<recover, taken>>

Next ==
  \/ \E r \in Reqs : Step(r)
  \/ /\ \/ \E r \in Reqs : Ask(r)
        \/ \E p \in Phones : Forget(p)
        \/ WorkEnds \/ NextMessage
     /\ UNCHANGED <<recover, taken, misled>>
  \/ SendWordsHere /\ UNCHANGED <<recover, misled>>
  \/ Crash /\ UNCHANGED <<taken, misled>>
  \/ Boot \/ FinishStop

Spec == Init /\ [][Next]_vars /\ WF_vars(Boot) /\ WF_vars(FinishStop) /\ \A r \in Reqs : WF_vars(Step(r))

----------------------------------------------------------------------------
(* No phone the computer does not list starts, stops, retries, or marks    *)
(* anything, even when it is forgotten while its request runs.             *)
OnlyPairedPhonesChange == ~intruded

(* One draft makes at most one design and starts at most one job.          *)
OneDraftOneDesign == designs <= 1 /\ jobs <= 1

(* A start is answered yes only once its words are in the chat, or the     *)
(* person at the computer took them over.                                  *)
YesMeansSent == ~misled

(* A late stop or retry never touches newer work.                          *)
OnlyTheWorkSeen == ~overreach

(* Failed work runs again at most once, however often a retry is repeated. *)
OneRetryOneRun == \A w \in 1..MaxWork : reruns[w] <= 1

(* A saved stop is always carried out, so it never blocks the chat.        *)
SavedStopEnds == stopping /= 0 ~> stopping = 0
=============================================================================
