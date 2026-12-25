----------------------------- MODULE Reply --------------------------------
EXTENDS Naturals

\* One phone reply, one Mac entry, and a possible older entry with the same
\* words. The event and the read after acceptance both merge by entry id.
\* In outbox.ts the sender keeps the local copy through acceptance. The
\* screen omits it as soon as missingReplies finds the new entry.
CONSTANT Mutant
VARIABLES box, sent, copies, local, prior, hadDraft

vars == <<box, sent, copies, local, prior, hadDraft>>

Init ==
  /\ box = "empty"
  /\ sent = 0
  /\ copies = {}
  /\ local = FALSE
  /\ prior \in BOOLEAN
  /\ hadDraft = FALSE

\* An edit or photo can beat a tap on the print prompt still on screen.
Edit ==
  /\ box = "empty"
  /\ box' = "draft"
  /\ hadDraft' = TRUE
  /\ UNCHANGED <<sent, copies, local, prior>>

Tap ==
  /\ sent < 2
  /\ \/ box = "empty"
     \/ (box = "draft" /\ Mutant = "overwrite")
     \/ (box = "sending" /\ Mutant = "double")
  /\ box' = "sending"
  /\ sent' = sent + 1
  /\ local' = TRUE
  /\ UNCHANGED <<prior, copies, hadDraft>>

SendDraft ==
  /\ box = "draft"
  /\ box' = "sending"
  /\ sent' = 1
  /\ local' = TRUE
  /\ hadDraft' = FALSE
  /\ UNCHANGED <<prior, copies>>

LoseAnswer ==
  /\ box = "sending"
  /\ box' = "unconfirmed"
  /\ UNCHANGED <<sent, copies, local, prior, hadDraft>>

Check ==
  /\ box = "unconfirmed"
  /\ box' = "checking"
  /\ sent' = IF Mutant = "resend" THEN sent + 1 ELSE sent
  /\ UNCHANGED <<copies, local, prior, hadDraft>>

Answer ==
  /\ box \in {"sending", "checking"}
  /\ \/ /\ box' = "accepted"
        /\ local' = (Mutant # "drop" /\ copies = {})
     \/ /\ copies = {}
        /\ box' = "restored"
        /\ local' = FALSE
     \/ /\ box = "checking"
        /\ box' = "unconfirmed"
        /\ UNCHANGED local
  /\ UNCHANGED <<sent, copies, prior, hadDraft>>

Land ==
  /\ box \in {"sending", "checking", "unconfirmed", "accepted"}
  /\ copies' = copies \cup {1}
  /\ local' = (box # "accepted")
  /\ UNCHANGED <<box, sent, prior, hadDraft>>

Next == Edit \/ Tap \/ SendDraft \/ LoseAnswer \/ Check \/ Answer \/ Land
Spec == Init /\ [][Next]_vars

ShowLocal == local /\ (copies = {} \/ Mutant = "both") /\ ~(prior /\ Mutant = "old")
ExactlyOne == sent = 1 /\ box # "restored" => ShowLocal = (copies = {})
NoOverwrite == hadDraft => sent = 0
NoResend == sent <= 1
Restored == box = "restored" => ~local /\ copies = {}
===============================================================================
