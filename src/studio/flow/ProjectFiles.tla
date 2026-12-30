---------------------------- MODULE ProjectFiles ----------------------------
(***************************************************************************)
(* The open project's file list in the window, as src/studio/projectFiles.ts *)
(* keeps it and src/studio/store.ts drives it.                             *)
(*                                                                         *)
(* Each action is one step of the module or of the project folder:         *)
(*   Open     open(project), from show(project). Null is the start screen. *)
(*   Refresh  refresh(), from the store's effect: when a project opens,    *)
(*            when its turn starts or ends, and every 1.5 s while it runs. *)
(*   Write    the agent writes a file into a project's folder.             *)
(*   Answer   a studio.files list lands. Fail: it fails.                   *)
(*   Close    close(), from reset() when the window closes or opens again. *)
(* A list carries the folder as it was when the list started, abstracted   *)
(* to how many files the agent wrote by then.                              *)
(* For a DesignTile, Open mounts the tile and Close filters it away.       *)
(* Refresh starts when it reaches the viewport. A status change cancels   *)
(* the previous read but keeps the last picture until the next answer.    *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
  Projects,   \* the projects a person can open
  MaxLists,   \* how far the list counter can go
  MaxWrites,  \* files the agent writes per project
  Mutant      \* "none" is the code. The others are broken variants.

Mutants == {"none", "stale-answer", "failure-lands", "switch-keeps-lists", "stale-error"}
None == "none"
NoScreen == [of |-> None, at |-> 0, seen |-> -1, inspecting |-> FALSE]
ASSUME Mutant \in Mutants /\ None \notin Projects

VARIABLES
  open,      \* the project on screen, or None
  lists,     \* the module's list counter
  landed,    \* the newest list that showed its files, or the switch or close after it
  reads,     \* studio.files lists still out: [of, at, seen]
  screen,    \* the store's files: [of, at, seen, inspecting], NoScreen until a list shows
  error,     \* the project whose failed list the error banner names, or None. show() clears it on a switch.
  written,   \* project -> files the agent wrote so far
  afterBuild, \* last list started before the open project finished a write
  since,     \* the counter at the newest switch, so a list after it is this project's
  answered   \* the newest folder any list since the switch answered with, -1 for none

vars == <<open, lists, landed, reads, screen, error, written, afterBuild, since, answered>>

Max(a, b) == IF a > b THEN a ELSE b

Init ==
  /\ open = None
  /\ lists = 0
  /\ landed = 0
  /\ reads = {}
  /\ screen = NoScreen
  /\ error = None
  /\ written = [p \in Projects |-> 0]
  /\ afterBuild = 0
  /\ since = 0
  /\ answered = -1

Switch(p) ==
  /\ lists < MaxLists
  /\ lists' = lists + 1
  /\ landed' = IF Mutant = "switch-keeps-lists" THEN landed ELSE lists + 1
  /\ open' = p
  /\ afterBuild' = lists
  /\ since' = lists + 1
  /\ screen' = NoScreen
  /\ error' = None
  /\ answered' = -1
  /\ UNCHANGED <<reads, written>>

Open(p) == Switch(p)

Close == Switch(None)

InvalidatePreview ==
  /\ open /= None /\ since < lists
  /\ since' = lists
  /\ landed' = IF Mutant = "switch-keeps-lists" THEN landed ELSE lists
  /\ UNCHANGED <<open, lists, reads, screen, error, written, afterBuild, answered>>

Refresh ==
  /\ open /= None /\ lists < MaxLists
  /\ lists' = lists + 1
  /\ reads' = reads \cup {[of |-> open, at |-> lists + 1, seen |-> written[open]]}
  /\ UNCHANGED <<open, landed, screen, error, written, afterBuild, since, answered>>

Write(p) ==
  /\ written[p] < MaxWrites
  /\ afterBuild' = IF open = p THEN lists ELSE afterBuild
  /\ written' = [written EXCEPT ![p] = @ + 1]
  /\ UNCHANGED <<open, lists, landed, reads, screen, error, since, answered>>

\* The first write makes a model. The next adds a newer guide or drawing.
\* A page can open first, but a refresh keeps a model already being inspected.
Show(r) ==
  [of |-> r.of, at |-> r.at, seen |-> r.seen, inspecting |-> r.seen = 1 \/ (r.seen > 1 /\ screen.inspecting)]

PickTab ==
  /\ screen.seen > 1
  /\ screen' = [screen EXCEPT !.inspecting = ~@]
  /\ UNCHANGED <<open, lists, landed, reads, error, written, afterBuild, since, answered>>

Answer(r) ==
  /\ reads' = reads \ {r}
  /\ answered' = IF r.at > since THEN Max(answered, r.seen) ELSE answered
  /\ IF r.at > landed \/ Mutant = "stale-answer"
     THEN landed' = r.at /\ screen' = Show(r)
     ELSE UNCHANGED <<landed, screen>>
  /\ UNCHANGED <<open, lists, error, written, afterBuild, since>>

\* A failure shows no files, and the screen keeps its files. The code raises an error only when r.at > landed.
Fail(r) ==
  /\ reads' = reads \ {r}
  /\ landed' = IF Mutant = "failure-lands" /\ r.at > landed THEN r.at ELSE landed
  /\ error' = IF r.at > landed \/ Mutant = "stale-error" THEN r.of ELSE error
  /\ UNCHANGED <<open, lists, screen, written, afterBuild, since, answered>>

Next ==
  \/ \E p \in Projects \cup {None} : Open(p)
  \/ Close
  \/ InvalidatePreview
  \/ PickTab
  \/ Refresh
  \/ \E p \in Projects : Write(p)
  \/ \E r \in reads : Answer(r) \/ Fail(r)

Spec == Init /\ [][Next]_vars

\* The screen shows only the open project's files.
FilesOfOpenProject == screen.of \in {None, open}

\* An error banner from a failed list names only the open project's files.
ErrorOfOpenProject == error \in {None, open}

\* Once a list for the open project answered, the screen shows the newest folder any of its lists answered with. An
\* older list never puts back files a newer one showed, and a failure never hides an older list's answer.
NewestShown == answered = -1 \/ (screen.of = open /\ screen.seen = answered)

\* A cancelled read cannot populate a blank tile before its replacement answers.
NoCancelledPreview == answered = -1 => screen = NoScreen

\* An arriving list cannot switch inspection to a page. Picking the page explicitly still can.
KeepInspection == [][(screen.inspecting /\ landed' > landed /\ screen'.seen > 0) => screen'.inspecting]_vars

\* For the print offer the second write represents a turn that adds a 3MF.
\* Only a list started after that turn can enable the button again.
Offer == screen.inspecting /\ screen.seen = 1 /\ screen.at > afterBuild
NoStaleOffer == Offer => written[open] = 1

TypeOK ==
  /\ open \in Projects \cup {None}
  /\ lists \in 0..MaxLists
  /\ landed \in 0..MaxLists
  /\ screen.seen \in -1..MaxWrites
=============================================================================
