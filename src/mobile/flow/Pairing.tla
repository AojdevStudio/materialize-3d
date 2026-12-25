------------------------------- MODULE Pairing -------------------------------
EXTENDS Naturals

\* A person can close the scanner, choose Photos instead, cancel while
\* connecting, and try a second code. Reads and grants can finish late.
\* The window calls `pair` before it has drawn "connecting", so a tap can land
\* between the two. Rust checks the generation under one lock for Cancel, for
\* the send and for the save. A save that wins is already paired. The Mac lists
\* a phone as soon as it takes the code, and the phone cannot take that back,
\* so Cancel says so when the code has left.
CONSTANT Mutant
ASSUME Mutant \in {"none", "late-read", "late-save", "late-screen", "silent-cancel"}

VARIABLES screen, ticket, reads, grants, generation, cancelled, saved, sent, listed, told
vars == <<screen, ticket, reads, grants, generation, cancelled, saved, sent, listed, told>>

Init ==
  /\ screen = "pair"
  /\ ticket = 0
  /\ reads = {}
  /\ grants = {}
  /\ generation = 0
  /\ cancelled = {}
  /\ saved = 0
  /\ sent = {}
  /\ listed = {}
  /\ told = {}

Start ==
  /\ screen = "pair" /\ ticket < 3
  /\ screen' \in {"scan", "photo"}
  /\ ticket' = ticket + 1
  /\ reads' = reads \cup {ticket + 1}
  /\ UNCHANGED <<grants, generation, cancelled, saved, sent, listed, told>>

\* A code is read, and the window calls `pair` with the generation it holds.
Read ==
  \E id \in reads :
    /\ reads' = reads \ {id}
    /\ IF (screen \in {"scan", "photo"} /\ id = ticket) \/ Mutant = "late-read"
         THEN grants' = grants \cup {[id |-> id, gen |-> generation]}
         ELSE UNCHANGED grants
    /\ UNCHANGED <<screen, ticket, generation, cancelled, saved, sent, listed, told>>

\* The screen draws "connecting" some time after the call.
Show ==
  /\ screen \in {"scan", "photo"}
  /\ \E grant \in grants : grant.id = ticket
  /\ screen' = "connecting"
  /\ UNCHANGED <<ticket, reads, grants, generation, cancelled, saved, sent, listed, told>>

\* The code leaves the phone. Rust refuses to send one that was cancelled.
Send ==
  \E grant \in grants :
    /\ grant.gen = generation /\ grant.id \notin sent
    /\ sent' = sent \cup {grant.id}
    /\ UNCHANGED <<screen, ticket, reads, grants, generation, cancelled, saved, listed, told>>

\* The Mac takes a code that reached it, even after the phone gave up.
Take ==
  \E id \in sent \ listed :
    /\ listed' = listed \cup {id}
    /\ UNCHANGED <<screen, ticket, reads, grants, generation, cancelled, saved, sent, told>>

\* Choosing Photos while scanning closes the scanner before starting the read.
Cancel ==
  /\ screen \in {"scan", "photo", "connecting"}
  /\ LET held == {grant \in grants : grant.id = ticket}
         \* The window reaches Rust from the moment it calls `pair`, drawn or not.
         reaches == held # {} /\ (Mutant # "late-screen" \/ screen = "connecting")
     IN /\ generation' = IF reaches /\ Mutant # "late-save" THEN generation + 1 ELSE generation
        /\ told' = IF reaches /\ ticket \in sent /\ Mutant # "silent-cancel" THEN told \cup {ticket} ELSE told
  /\ cancelled' = cancelled \cup {ticket}
  /\ screen' = "pair"
  /\ UNCHANGED <<ticket, reads, grants, saved, sent, listed>>

Reply ==
  \E grant \in grants, accepted \in BOOLEAN :
    /\ accepted => grant.id \in listed
    /\ grants' = grants \ {grant}
    /\ IF grant.gen = generation
         THEN IF accepted
                THEN /\ saved' = grant.id /\ generation' = generation + 1 /\ screen' = "paired"
                ELSE /\ screen' = "pair" /\ UNCHANGED <<saved, generation>>
         ELSE UNCHANGED <<screen, generation, saved>>
    /\ UNCHANGED <<ticket, reads, cancelled, sent, listed, told>>

Spec == Init /\ [][Start \/ Read \/ Show \/ Send \/ Take \/ Cancel \/ Reply]_vars

NoStaleRead == \A g \in grants : g.gen = generation => g.id = ticket /\ g.id \notin cancelled
NoLateSave == saved = 0 \/ (saved = ticket /\ saved \notin cancelled /\ screen = "paired")
CanFinish == screen = "connecting" => \E g \in grants : g.id = ticket /\ g.gen = generation
\* After a Cancel, the Mac never lists a phone that was not told it might.
NoSilentListing == (listed \cap cancelled) \subseteq told
NoFalseWord == told \subseteq sent
=============================================================================
