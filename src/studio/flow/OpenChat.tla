----------------------------- MODULE OpenChat -----------------------------
(***************************************************************************)
(* The open project's chat in the window: its loads and the changes heard  *)
(* for it, as src/studio/openChat.ts keeps them and src/studio/store.ts    *)
(* drives them.                                                            *)
(*                                                                         *)
(* Each action is one step of the module:                                  *)
(*   Open    open(project), from show(project). Null is the start screen.  *)
(*   Reopen  reopen(), the open project picked again after a failed load.  *)
(*   Reload  reload(), from heardReady when the engine started again.      *)
(*   Heard   heard(change), from heardChat for a chat event.               *)
(*   Answer  a chat.open read lands. Fail: it fails.                       *)
(*   Close   close(), from reset() when the window closes or opens again.  *)
(* A read carries the chat as the sidecar had it when the read started.    *)
(* A chat is abstracted to how many changes it holds, and merge keeps the  *)
(* larger count, as chatView.ts's merge keeps the newer seq.               *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
  Projects,    \* the chats a person can open
  MaxLoads,    \* how far the load counter can go
  MaxChanges,  \* changes per chat
  Mutant       \* "none" is the code. The others are broken variants.

Mutants == {"none", "stale-answer", "early-dropped", "reload-merges-stale", "close-keeps-load"}
None == "none"
NoScreen == [of |-> None, seen |-> 0]
ASSUME Mutant \in Mutants /\ None \notin Projects

VARIABLES
  open,     \* the project whose chat is on screen, or None
  loads,    \* the module's load counter
  reads,    \* chat.open reads still out: [of, at, seen]
  view,     \* the module's view as a change count, or -1 while a load is out
  early,    \* the newest change heard while a load is out, 0 for none
  failed,   \* the newest load failed
  screen,   \* the store's view: [of, seen], NoScreen when it shows none
  heard     \* project -> changes the sidecar sent so far

vars == <<open, loads, reads, view, early, failed, screen, heard>>

Max(a, b) == IF a > b THEN a ELSE b

Init ==
  /\ open = None
  /\ loads = 0
  /\ reads = {}
  /\ view = -1
  /\ early = 0
  /\ failed = FALSE
  /\ screen = NoScreen
  /\ heard = [p \in Projects |-> 0]

\* load(of): bumps the counter, and the read takes the chat as it is now. Each caller also clears `failed`, as load does.
Load(of, by) ==
  /\ loads' = by + 1
  /\ reads' = reads \cup {[of |-> of, at |-> by + 1, seen |-> heard[of]]}

Open(p) ==
  /\ loads < MaxLoads - 1
  /\ open' = p
  /\ view' = -1
  /\ early' = 0
  /\ failed' = FALSE
  /\ screen' = NoScreen
  /\ IF p = None THEN loads' = loads + 1 /\ UNCHANGED reads ELSE Load(p, loads + 1)
  /\ UNCHANGED heard

Reopen ==
  /\ open /= None /\ failed /\ loads < MaxLoads
  /\ failed' = FALSE
  /\ Load(open, loads)
  /\ UNCHANGED <<open, view, early, screen, heard>>

Reload ==
  /\ open /= None /\ loads < MaxLoads
  /\ view' = IF Mutant = "reload-merges-stale" THEN view ELSE -1
  /\ early' = 0
  /\ failed' = FALSE
  /\ Load(open, loads)
  /\ UNCHANGED <<open, screen, heard>>

Heard(p) ==
  /\ heard[p] < MaxChanges
  /\ heard' = [heard EXCEPT ![p] = @ + 1]
  /\ IF p /= open THEN UNCHANGED <<view, early, screen>>
     ELSE IF view = -1 THEN early' = heard[p] + 1 /\ UNCHANGED <<view, screen>>
     ELSE /\ view' = Max(view, heard[p] + 1)
          /\ screen' = [of |-> p, seen |-> view']
          /\ UNCHANGED early
  /\ UNCHANGED <<open, loads, reads, failed>>

Answer(r) ==
  /\ reads' = reads \ {r}
  /\ IF r.at = loads \/ Mutant = "stale-answer"
     THEN /\ view' = IF Mutant = "early-dropped" THEN r.seen ELSE Max(r.seen, early)
          /\ early' = 0
          /\ screen' = [of |-> r.of, seen |-> view']
     ELSE UNCHANGED <<view, early, screen>>
  /\ UNCHANGED <<open, loads, failed, heard>>

Fail(r) ==
  /\ reads' = reads \ {r}
  /\ failed' = IF r.at = loads THEN TRUE ELSE failed
  /\ UNCHANGED <<open, loads, view, early, screen, heard>>

\* reset() closes the module, and the window's store starts empty.
Close ==
  /\ loads < MaxLoads
  /\ loads' = IF Mutant = "close-keeps-load" THEN loads ELSE loads + 1
  /\ open' = None
  /\ view' = -1
  /\ early' = 0
  /\ failed' = FALSE
  /\ screen' = NoScreen
  /\ UNCHANGED <<reads, heard>>

Next ==
  \/ \E p \in Projects \cup {None} : Open(p)
  \/ Reopen
  \/ Reload
  \/ \E p \in Projects : Heard(p)
  \/ \E r \in reads : Answer(r) \/ Fail(r)
  \/ Close

Spec == Init /\ [][Next]_vars

\* The screen shows only the open project's chat.
ScreenOnOpenChat == screen.of \in {None, open}

\* Once a load lands, the chat holds every change the sidecar sent for it.
NoChangeLost == open /= None /\ view /= -1 => view = heard[open]

TypeOK ==
  /\ open \in Projects \cup {None}
  /\ loads \in 0..MaxLoads
  /\ view \in -1..MaxChanges
  /\ early \in 0..MaxChanges
=============================================================================
