----------------------------- MODULE QuitDraft -----------------------------
\* drafts.ts, quit.rs: a normal quit begins with unsaved text and Attach open.
\* Assume writes succeed. The picker can outlast Rust's 60-second hold.
CONSTANT Mutant
VARIABLES phase, picker, saved
vars == <<phase, picker, saved>>

Init == phase = "flush" /\ picker = "open" /\ saved = "none"

Flush ==
  /\ phase = "flush"
  /\ saved' = IF picker = "open" /\ Mutant = "wait-first" THEN saved
              ELSE IF picker = "chosen" THEN "text+file" ELSE "text"
  /\ phase' = IF picker = "open" THEN "wait" ELSE "done"
  /\ UNCHANGED picker

Finish(result) ==
  /\ picker = "open" /\ phase \in {"flush", "wait"}
  /\ picker' = result
  /\ phase' = IF phase = "wait" /\ Mutant = "skip-second" THEN "done" ELSE "flush"
  /\ UNCHANGED saved

Timeout ==
  /\ phase = "wait" /\ phase' = "exit"
  /\ UNCHANGED <<picker, saved>>

Next == Flush \/ Finish("chosen") \/ Finish("cancelled") \/ Timeout
Spec == Init /\ [][Next]_vars

TextSurvivesTimeout == phase = "exit" => saved = "text"
SelectionSaved == phase = "done" /\ picker = "chosen" => saved = "text+file"
=============================================================================
