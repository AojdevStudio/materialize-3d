----------------------------- MODULE Reply --------------------------------
EXTENDS Naturals

\* One phone reply, one Mac entry, and a possible older entry with the same
\* words. The event and the read after acceptance both merge by entry id.
\* In outbox.ts the sender keeps the local copy through acceptance. The
\* screen omits it as soon as missingReplies finds the new entry. It can tell
\* a new entry from an older one only when the chat was on screen at the tap,
\* and it keeps what it saw with the sent revision, so a relaunch can too.
\* Otherwise the local copy stays until the Mac says it holds the message,
\* and the read after that brings the entry.
\* `seen` is that the chat was on screen at the tap, `known` that the sender
\* still knows which entry was last then.
CONSTANT Mutant
VARIABLES box, sent, copies, local, prior, known, seen, hadDraft

vars == <<box, sent, copies, local, prior, known, seen, hadDraft>>

Init ==
  /\ box = "empty"
  /\ sent = 0
  /\ copies = {}
  /\ local = FALSE
  /\ prior \in BOOLEAN
  /\ known = TRUE
  /\ seen = TRUE
  /\ hadDraft = FALSE

\* An edit or photo can beat a tap on the print prompt still on screen.
Edit ==
  /\ box = "empty"
  /\ box' = "draft"
  /\ hadDraft' = TRUE
  /\ UNCHANGED <<sent, copies, local, prior, known, seen>>

Tap ==
  /\ sent < 2
  /\ \/ box = "empty"
     \/ (box = "draft" /\ Mutant = "overwrite")
     \/ (box = "sending" /\ Mutant = "double")
  /\ box' = "sending"
  /\ sent' = sent + 1
  /\ local' = TRUE
  /\ known' \in BOOLEAN
  /\ seen' = known'
  /\ UNCHANGED <<prior, copies, hadDraft>>

SendDraft ==
  /\ box = "draft"
  /\ box' = "sending"
  /\ sent' = 1
  /\ local' = TRUE
  /\ known' \in BOOLEAN
  /\ seen' = known'
  /\ hadDraft' = FALSE
  /\ UNCHANGED <<prior, copies>>

LoseAnswer ==
  /\ box = "sending"
  /\ box' = "unconfirmed"
  /\ UNCHANGED <<sent, copies, local, prior, known, seen, hadDraft>>

\* iOS ends the app, and the next launch reads the draft and its revision.
Relaunch ==
  /\ box \in {"sending", "unconfirmed", "checking"}
  /\ box' = "unconfirmed"
  /\ known' = (known /\ Mutant # "forget")
  /\ UNCHANGED <<sent, copies, local, prior, seen, hadDraft>>

Check ==
  /\ box = "unconfirmed"
  /\ box' = "checking"
  /\ sent' = IF Mutant = "resend" THEN sent + 1 ELSE sent
  /\ UNCHANGED <<copies, local, prior, known, seen, hadDraft>>

Answer ==
  /\ box \in {"sending", "checking"}
  /\ \/ /\ box' = "accepted"
        /\ local' = (Mutant # "drop" /\ copies = {} /\ known)
     \/ /\ copies = {}
        /\ box' = "restored"
        /\ local' = FALSE
     \/ /\ box = "checking"
        /\ box' = "unconfirmed"
        /\ UNCHANGED local
  /\ UNCHANGED <<sent, copies, prior, known, seen, hadDraft>>

Land ==
  /\ box \in {"sending", "checking", "unconfirmed", "accepted"}
  /\ copies' = copies \cup {1}
  /\ local' = (box # "accepted")
  /\ UNCHANGED <<box, sent, prior, known, seen, hadDraft>>

Next == Edit \/ Tap \/ SendDraft \/ LoseAnswer \/ Relaunch \/ Check \/ Answer \/ Land
Spec == Init /\ [][Next]_vars

\* An entry that looks like this reply: its own, or an older one with the same words once nobody knows which is new.
Matched == copies # {} \/ (prior /\ ~known)
ShowLocal == local /\ IF known \/ Mutant = "old" THEN ~Matched \/ Mutant = "both" ELSE TRUE
ExactlyOne == seen /\ sent = 1 /\ box # "restored" => ShowLocal = (copies = {})
\* While nobody knows whether it arrived, the person can still read it.
NeverGone == box \in {"sending", "unconfirmed", "checking"} => ShowLocal \/ copies # {}
NoOverwrite == hadDraft => sent = 0
NoResend == sent <= 1
Restored == box = "restored" => ~local /\ copies = {}
===============================================================================
