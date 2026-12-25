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
(*   Hear    the next event reaches the phone, in the order sent.          *)
(***************************************************************************)
EXTENDS Naturals, Sequences

\* "none" is the code. "trust-answer" lets an answer undo an event newer than it. "event-only" reads nothing after an
\* event, so the row never learns what the turn made.
CONSTANT Mutant

ASSUME Mutant \in {"none", "trust-answer", "event-only"}

MaxTurns == 4
MaxReads == 8

VARIABLES
  mac,      \* the design on the Mac: whether a turn runs, and how many files it has
  turns,    \* turns begun and ended so far
  events,   \* events on their way, each whether a turn runs
  row,      \* what the phone shows
  heard,    \* the newest event heard, and how many reads were asked before it
  asked,    \* reads asked so far. The first is the one a new link starts.
  applied,  \* the newest read whose answer was taken
  flying    \* reads asked and not landed: their number, and the Mac's answer once it gave one

vars == <<mac, turns, events, row, heard, asked, applied, flying>>

Status == [run : BOOLEAN, files : 0..MaxTurns]
Read(n) == [n |-> n, answered |-> FALSE, said |-> [run |-> FALSE, files |-> 0]]

\* The row starts as the last launch kept it, right or wrong, with the new link's read on its way.
Init ==
  /\ mac \in [run : BOOLEAN, files : {0}]
  /\ row \in [run : BOOLEAN, files : {0}]
  /\ turns = 0 /\ events = <<>> /\ heard = [run |-> FALSE, at |-> 0]
  /\ asked = 1 /\ applied = 0 /\ flying = {Read(1)}

Turn ==
  /\ turns < MaxTurns
  /\ mac' = [run |-> ~mac.run, files |-> IF mac.run THEN mac.files + 1 ELSE mac.files]
  /\ turns' = turns + 1 /\ events' = Append(events, ~mac.run)
  /\ UNCHANGED <<row, heard, asked, applied, flying>>

Answer ==
  /\ \E r \in flying :
       /\ ~r.answered
       /\ flying' = (flying \ {r}) \cup {[r EXCEPT !.answered = TRUE, !.said = mac]}
  /\ UNCHANGED <<mac, turns, events, row, heard, asked, applied>>

\* An event heard after a read was asked stands against that read's answer, and one more read brings the files, unless
\* a read asked after the event is on its way already.
Land ==
  /\ \E r \in flying :
       /\ r.answered
       /\ LET newer == r.n > applied
              late == Mutant # "trust-answer" /\ heard.at >= r.n /\ heard.run # r.said.run
              again == newer /\ late /\ heard.at = asked /\ asked < MaxReads
          IN /\ row' = IF ~newer THEN row ELSE IF late THEN [r.said EXCEPT !.run = heard.run] ELSE r.said
             /\ applied' = IF newer THEN r.n ELSE applied
             /\ asked' = IF again THEN asked + 1 ELSE asked
             /\ flying' = (flying \ {r}) \cup (IF again THEN {Read(asked + 1)} ELSE {})
  /\ UNCHANGED <<mac, turns, events, heard>>

Hear ==
  /\ events # <<>>
  /\ LET run == Head(events)
         read == row.run # run /\ Mutant # "event-only" /\ asked < MaxReads
     IN /\ row' = [row EXCEPT !.run = run]
        /\ heard' = [run |-> run, at |-> asked]
        /\ asked' = IF read THEN asked + 1 ELSE asked
        /\ flying' = IF read THEN flying \cup {Read(asked + 1)} ELSE flying
  /\ events' = Tail(events)
  /\ UNCHANGED <<mac, turns, applied>>

Next == Turn \/ Answer \/ Land \/ Hear

Spec == Init /\ [][Next]_vars

TypeOK == row \in Status /\ mac \in Status /\ asked \in 1..MaxReads /\ applied \in 0..MaxReads

\* The bound on reads is never what stops one, so it hides nothing.
ReadsLeft == asked < MaxReads

\* Once every event and answer landed, the row says what the Mac holds.
EndsRight == (events = <<>> /\ flying = {}) => row = mac
=============================================================================
