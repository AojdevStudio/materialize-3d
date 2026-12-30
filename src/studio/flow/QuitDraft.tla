----------------------------- MODULE QuitDraft -----------------------------
\* drafts.ts, quit.rs: quit with unsaved text, an open picker and an optional paste.
\* Assume writes succeed. The deadline can arrive while either operation is pending.
CONSTANT Mutant
VARIABLES phase, picker, paste, saved
vars == <<phase, picker, paste, saved>>

Init == phase = "flush" /\ picker = "open" /\ paste \in {"none", "pending"} /\ saved = {}

Draft == {"text"} \cup (IF picker = "chosen" THEN {"file"} ELSE {})
                  \cup (IF paste = "ready" THEN {"picture"} ELSE {})

Flush ==
  /\ phase = "flush"
  /\ saved' = IF picker = "open" /\ Mutant = "wait-first" THEN saved ELSE Draft
  /\ phase' = IF picker = "open" \/ paste = "pending" THEN "wait" ELSE "done"
  /\ UNCHANGED <<picker, paste>>

Wake(otherPending) ==
  IF phase = "wait" /\ Mutant = "skip-second" THEN "done"
  ELSE IF phase = "wait" /\ Mutant = "wait-all" /\ otherPending THEN "wait"
  ELSE "flush"

Finish(result) ==
  /\ picker = "open" /\ phase \in {"flush", "wait"}
  /\ picker' = result
  /\ phase' = Wake(paste = "pending")
  /\ UNCHANGED <<paste, saved>>

PasteLands ==
  /\ paste = "pending" /\ phase \in {"flush", "wait"}
  /\ paste' = "ready"
  /\ phase' = Wake(picker = "open")
  /\ UNCHANGED <<picker, saved>>

Timeout ==
  /\ phase = "wait" /\ phase' = "exit"
  /\ UNCHANGED <<picker, paste, saved>>

Next == Flush \/ PasteLands \/ Finish("chosen") \/ Finish("cancelled") \/ Timeout
Spec == Init /\ [][Next]_vars

TextSurvivesTimeout == phase = "exit" => "text" \in saved
SelectionSaved == phase \in {"done", "exit"} /\ picker = "chosen" => "file" \in saved
PasteSaved == phase \in {"done", "exit"} /\ paste = "ready" => "picture" \in saved
=============================================================================
