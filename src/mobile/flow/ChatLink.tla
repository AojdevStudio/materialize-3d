------------------------------ MODULE ChatLink ------------------------------
(***************************************************************************)
(* The open chat on a phone whose link to the Mac comes and goes.          *)
(* paired.ts hears the link at once. ChatScreen.tsx follows when it        *)
(* redraws, so a drop, a return and news can all come before that. Each    *)
(* connection starts with a whole read, kept by src/studio/openChat.ts.    *)
(* A change is its number, so a chat with no gap is 1..n.                  *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS MaxChanges, MaxLinks, Mutant
ASSUME Mutant \in {"none", "keeps-listening"}

VARIABLES
  sent,       \* changes the Mac made so far
  up,         \* the link is up
  links,      \* times the link came up, as paired.ts counts them
  opened,     \* the count the screen last opened the chat for, 0 for none
  listening,  \* the open chat hears news
  read,       \* the whole read still out: the changes it holds, or -1
  early,      \* news that waits for the read
  shown       \* the changes on screen

vars == <<sent, up, links, opened, listening, read, early, shown>>

Init ==
  /\ sent = 1 /\ up = FALSE /\ links = 0 /\ opened = 0
  /\ listening = FALSE /\ read = -1 /\ early = {} /\ shown = {}

Change ==
  /\ sent < MaxChanges
  /\ sent' = sent + 1
  /\ IF ~up \/ ~listening THEN UNCHANGED <<early, shown>>
     ELSE IF read = -1 THEN shown' = shown \cup {sent'} /\ UNCHANGED early
     ELSE early' = early \cup {sent'} /\ UNCHANGED shown
  /\ UNCHANGED <<up, links, opened, listening, read>>

Drop ==
  /\ up /\ up' = FALSE
  /\ UNCHANGED <<sent, links, opened, listening, read, early, shown>>

Return ==
  /\ ~up /\ links < MaxLinks
  /\ up' = TRUE
  /\ links' = links + 1
  /\ listening' = (Mutant = "keeps-listening" /\ listening)
  /\ UNCHANGED <<sent, opened, read, early, shown>>

Redraw ==
  /\ IF up THEN opened # links ELSE opened # 0
  /\ opened' = IF up THEN links ELSE 0
  /\ listening' = up
  /\ read' = IF up THEN sent ELSE -1
  /\ early' = {}
  /\ UNCHANGED <<sent, up, links, shown>>

Land ==
  /\ read # -1
  /\ shown' = 1..read \cup early
  /\ read' = -1 /\ early' = {}
  /\ UNCHANGED <<sent, up, links, opened, listening>>

\* A read that fails keeps the news waiting for Try again, so only a new read lands.
Next == Change \/ Drop \/ Return \/ Redraw \/ Land

Spec == Init /\ [][Next]_vars

TypeOK == sent \in 1..MaxChanges /\ links \in 0..MaxLinks /\ read \in -1..MaxChanges /\ shown \subseteq 1..MaxChanges
NoGap == \A n \in shown : 1..n \subseteq shown
NothingLost == (up /\ opened = links /\ read = -1) => shown = 1..sent
=============================================================================
