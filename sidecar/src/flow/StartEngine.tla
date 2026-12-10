---------------------------- MODULE StartEngine ----------------------------
(***************************************************************************)
(* A chat's engine while a start screen retry and a paired phone's send     *)
(* race into it, as `#send` in sidecar/src/chat.ts and `send` in            *)
(* sidecar/src/store.ts run them.                                          *)
(*                                                                         *)
(* An update refused the start screen's first try after it made the        *)
(* project on `made`. Its message never went out, so the chat has none.    *)
(* Each send reads, then commits:                                          *)
(*   DeskRead    the start screen retry, carrying `pick`, reads whether    *)
(*               the chat has a message yet. Without one it runs `pick`,   *)
(*               and otherwise the project's engine.                        *)
(*   DeskCommit  its commit. Before the chat's first message it makes its  *)
(*               engine the project's. Then it goes out only while the     *)
(*               project builds with the engine it read.                    *)
(*   PhoneRead   a phone's send in the chat reads the project's engine.    *)
(*   PhoneCommit its commit goes out only while the project builds with it.*)
(* A commit that does not go out changes nothing.                          *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
  Engines,  \* the engines a chat can build with
  Mutant    \* "none" is the code. The others are broken variants.

Mutants == {"none", "trust-read", "always-first", "check-before-first"}
ASSUME Mutant \in Mutants

VARIABLES
  made,     \* the engine the refused first try made the project on
  pick,     \* the engine the retry carries, picked since
  engine,   \* the engine the project builds with now
  turns,    \* the engines the chat's committed messages ran on, in order
  desk,     \* the retry: "idle", "read", or "done"
  deskRuns, \* the engine the retry read it runs on
  phone,    \* the phone's send: "idle", "read", or "done"
  phoneRuns \* the engine the phone's send read it runs on

vars == <<made, pick, engine, turns, desk, deskRuns, phone, phoneRuns>>

Init ==
  /\ made \in Engines
  /\ pick \in Engines
  /\ engine = made
  /\ turns = <<>>
  /\ desk = "idle" /\ deskRuns = made
  /\ phone = "idle" /\ phoneRuns = made

DeskRead ==
  /\ desk = "idle"
  /\ deskRuns' = IF turns = <<>> THEN pick ELSE engine
  /\ desk' = "read"
  /\ UNCHANGED <<made, pick, engine, turns, phone, phoneRuns>>

DeskCommit ==
  /\ desk = "read"
  /\ desk' = "done"
  /\ LET first == IF Mutant = "always-first" THEN TRUE ELSE turns = <<>>
         now == IF first \/ Mutant = "trust-read" THEN deskRuns ELSE engine
         \* "check-before-first" checks the read engine against the project's before the first message changes it.
         checkedOn == IF Mutant = "check-before-first" THEN engine ELSE now
     IN IF Mutant = "trust-read" \/ checkedOn = deskRuns
        THEN /\ engine' = now
             /\ turns' = Append(turns, deskRuns)
        ELSE UNCHANGED <<engine, turns>>
  /\ UNCHANGED <<made, pick, deskRuns, phone, phoneRuns>>

PhoneRead ==
  /\ phone = "idle"
  /\ phoneRuns' = engine
  /\ phone' = "read"
  /\ UNCHANGED <<made, pick, engine, turns, desk, deskRuns>>

PhoneCommit ==
  /\ phone = "read"
  /\ phone' = "done"
  /\ IF Mutant = "trust-read" \/ engine = phoneRuns
     THEN turns' = Append(turns, phoneRuns)
     ELSE UNCHANGED turns
  /\ UNCHANGED <<made, pick, engine, desk, deskRuns, phoneRuns>>

Next == DeskRead \/ DeskCommit \/ PhoneRead \/ PhoneCommit

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ made \in Engines /\ pick \in Engines /\ engine \in Engines
  /\ desk \in {"idle", "read", "done"} /\ phone \in {"idle", "read", "done"}
  /\ deskRuns \in Engines /\ phoneRuns \in Engines
  /\ \A i \in 1..Len(turns) : turns[i] \in Engines

\* Every message in the chat ran on the engine the project builds with, so the engine never changes after the first.
TurnsOnEngine == \A i \in 1..Len(turns) : turns[i] = engine

\* A retry that commits before the phone's send goes out, and runs the engine it carries.
FirstRunsPick == (desk = "done" /\ phone /= "done") => (Len(turns) > 0 /\ turns[1] = pick)

=============================================================================
