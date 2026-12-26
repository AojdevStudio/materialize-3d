------------------------------ MODULE DesignRow ------------------------------
(***************************************************************************)
(* What a design's row says while its turns start and end                  *)
(* (PairedComputer in src/mobile/paired.ts). The Mac says a turn began or  *)
(* ended in a chat event, which carries no files. A list read answers with *)
(* the whole status, and can land after events newer than it.              *)
(*                                                                         *)
(*   Turn    a turn begins or ends on the Mac, which sends an event. A     *)
(*           turn that ends made one more file.                            *)
(*   Answer  the Mac answers a read with what it holds then.               *)
(*   Land    an answer reaches the phone.                                  *)
(*   Fail    a read fails. The newest one's failure shows an error.        *)
(*   Hear    an event reaches the phone. The Mac numbers each one before   *)
(*           it reads what the event says, so they can come out of order.  *)
(***************************************************************************)
EXTENDS Naturals

\* "none" is the code. "trust-answer" lets an answer undo an event newer than it. "event-only" reads nothing after an
\* event, so the row never learns what the turn made. "forget-failure" lets an older answer take the place of a newer
\* read that failed. "skip-unlisted" reads nothing for a design the phone does not list yet. "any-order" takes an event
\* that comes after a newer one. "drop-late" reads nothing for such an event.
CONSTANT Mutant

ASSUME Mutant \in {"none", "trust-answer", "event-only", "forget-failure", "skip-unlisted", "any-order", "drop-late"}

MaxTurns == 3
MaxReads == 9
MaxFails == 2

VARIABLES
  mac,      \* the design on the Mac: whether a turn runs, and how many files it has
  turns,    \* turns begun and ended so far
  events,   \* events on their way: their number, and whether a turn runs
  row,      \* what the phone shows. `here` is whether it lists the design yet
  error,    \* the phone shows that a read failed, with a button that reads again
  fails,    \* reads failed so far
  heard,    \* the newest event heard, and how many reads were asked before it
  newest,   \* the event with the highest number that reached the phone, and how many reads were asked before it
  changed,  \* how many reads were asked before the newest event that changed what the phone knew
  asked,    \* reads asked so far. The first is the one a new link starts.
  applied,  \* the newest read whose answer was taken
  flying    \* reads asked and not landed: their number, and the Mac's answer once it gave one

vars == <<mac, turns, events, row, error, fails, heard, newest, changed, asked, applied, flying>>

Status == [here : BOOLEAN, run : BOOLEAN, files : 0..MaxTurns]
Absent == [here |-> FALSE, run |-> FALSE, files |-> 0]
Read(n) == [n |-> n, answered |-> FALSE, said |-> Absent]

\* The row starts as the last launch kept it, right or wrong or not at all, with the new link's read on its way. The
\* design may not exist yet, and its first turn makes it.
Init ==
  /\ mac \in {Absent} \cup [here : {TRUE}, run : BOOLEAN, files : {0}]
  /\ row \in {Absent} \cup [here : {TRUE}, run : BOOLEAN, files : {0}]
  /\ row.here => mac.here   \* a row is only kept for a design that was made
  /\ error = FALSE /\ fails = 0 /\ changed = 0
  /\ turns = 0 /\ events = {} /\ heard = [here |-> FALSE, run |-> FALSE, at |-> 0, n |-> 0]
  /\ newest = [run |-> FALSE, at |-> 0, n |-> 0]
  /\ asked = 1 /\ applied = 0 /\ flying = {Read(1)}

Turn ==
  /\ turns < MaxTurns
  /\ mac' = [here |-> TRUE, run |-> ~mac.run, files |-> IF mac.run THEN mac.files + 1 ELSE mac.files]
  /\ turns' = turns + 1 /\ events' = events \cup {[n |-> turns + 1, run |-> ~mac.run]}
  /\ UNCHANGED <<row, error, fails, heard, newest, changed, asked, applied, flying>>

Answer ==
  /\ \E r \in flying :
       /\ ~r.answered
       /\ flying' = (flying \ {r}) \cup {[r EXCEPT !.answered = TRUE, !.said = mac]}
  /\ UNCHANGED <<mac, turns, events, row, error, fails, heard, newest, changed, asked, applied>>

\* An event heard after a read was asked stands against that read's answer. An answer asked for before a change lacks
\* what the turn made, so one more read brings it, unless a newer one is on its way.
Land ==
  /\ \E r \in flying :
       /\ r.answered
       /\ LET newer == r.n > applied
              late == Mutant # "trust-answer" /\ heard.here /\ r.said.here /\ heard.at >= r.n /\ heard.run # r.said.run
              coming == r.n # asked /\ (Mutant = "forget-failure" \/ \E q \in flying : q.n = asked)
              again == newer /\ (late \/ changed >= r.n) /\ ~coming /\ Mutant # "event-only" /\ asked < MaxReads
          IN /\ row' = IF ~newer THEN row ELSE IF late THEN [r.said EXCEPT !.run = heard.run] ELSE r.said
             /\ error' = IF newer THEN FALSE ELSE error
             /\ applied' = IF newer THEN r.n ELSE applied
             /\ asked' = IF again THEN asked + 1 ELSE asked
             /\ flying' = (flying \ {r}) \cup (IF again THEN {Read(asked + 1)} ELSE {})
  /\ UNCHANGED <<mac, turns, events, fails, heard, newest, changed>>

Fail ==
  /\ fails < MaxFails
  /\ \E r \in flying : flying' = flying \ {r} /\ error' = (error \/ r.n = asked)
  /\ fails' = fails + 1
  /\ UNCHANGED <<mac, turns, events, row, heard, newest, changed, asked, applied>>

\* For a design the phone does not list yet, a change is one against the last event, and the first event is one.
Stale(e) == e.n < heard.n /\ Mutant # "any-order"

Take(e) ==
  LET change == IF row.here THEN row.run # e.run ELSE Mutant # "skip-unlisted" /\ (~heard.here \/ heard.run # e.run)
      read == change /\ Mutant # "event-only" /\ asked < MaxReads
  IN /\ row' = IF row.here THEN [row EXCEPT !.run = e.run] ELSE row
     /\ heard' = [here |-> TRUE, run |-> e.run, at |-> asked, n |-> e.n]
     /\ changed' = IF change THEN asked ELSE changed
     /\ asked' = IF read THEN asked + 1 ELSE asked
     /\ flying' = IF read THEN flying \cup {Read(asked + 1)} ELSE flying

\* An event older than one already heard changes nothing shown. One that says otherwise tells of a turn the phone had
\* not heard of, so the list is read again for what that turn made.
Late(e) ==
  LET read == e.run # heard.run /\ Mutant # "drop-late" /\ asked < MaxReads
  IN /\ changed' = IF e.run # heard.run THEN asked ELSE changed
     /\ asked' = IF read THEN asked + 1 ELSE asked
     /\ flying' = IF read THEN flying \cup {Read(asked + 1)} ELSE flying
     /\ UNCHANGED <<row, heard>>

Hear ==
  /\ \E e \in events :
       /\ events' = events \ {e}
       /\ newest' = IF e.n > newest.n THEN [run |-> e.run, at |-> asked, n |-> e.n] ELSE newest
       /\ \/ Stale(e) /\ Late(e)
          \/ ~Stale(e) /\ Take(e)
  /\ UNCHANGED <<mac, turns, error, fails, applied>>

Next == Turn \/ Answer \/ Land \/ Fail \/ Hear

Spec == Init /\ [][Next]_vars

TypeOK == row \in Status /\ mac \in Status /\ asked \in 1..MaxReads /\ applied \in 0..MaxReads

\* The bound on reads is never what stops one, so it hides nothing.
ReadsLeft == asked < MaxReads

\* Unless a list read asked for after it says otherwise, the row says what the newest event said. It never goes back.
NeverBack == (row.here /\ newest.n > 0 /\ newest.at >= applied) => row.run = newest.run

\* Once every event and answer landed, the row says what the Mac holds, or the phone says a read failed.
EndsRight == (events = {} /\ flying = {}) => (row = mac \/ error)
=============================================================================
