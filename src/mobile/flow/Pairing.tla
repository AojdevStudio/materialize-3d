------------------------------- MODULE Pairing -------------------------------
EXTENDS Naturals

\* A person can close the scanner, choose Photos instead, cancel while
\* connecting, and try a second code. Reads and grants can finish late.
\* The window owns the read ticket. Rust checks the generation under the
\* same lock for Cancel and save. A save that wins is already paired.
CONSTANT Mutant
ASSUME Mutant \in {"none", "late-read", "late-save"}

VARIABLES screen, ticket, reads, grants, generation, cancelled, saved
vars == <<screen, ticket, reads, grants, generation, cancelled, saved>>

Init ==
  /\ screen = "pair"
  /\ ticket = 0
  /\ reads = {}
  /\ grants = {}
  /\ generation = 0
  /\ cancelled = {}
  /\ saved = 0

Start ==
  /\ screen = "pair" /\ ticket < 3
  /\ screen' \in {"scan", "photo"}
  /\ ticket' = ticket + 1
  /\ reads' = reads \cup {ticket + 1}
  /\ UNCHANGED <<grants, generation, cancelled, saved>>

\* Choosing Photos while scanning closes the scanner before starting the read.
Cancel ==
  /\ screen \in {"scan", "photo", "connecting"}
  /\ cancelled' = cancelled \cup {ticket}
  /\ screen' = "pair"
  /\ generation' = IF screen = "connecting" /\ Mutant # "late-save" THEN generation + 1 ELSE generation
  /\ UNCHANGED <<ticket, reads, grants, saved>>

Read ==
  \E id \in reads :
    /\ reads' = reads \ {id}
    /\ IF (screen \in {"scan", "photo"} /\ id = ticket) \/ Mutant = "late-read"
         THEN /\ screen' = "connecting"
              /\ grants' = grants \cup {[id |-> id, gen |-> generation]}
         ELSE UNCHANGED <<screen, grants>>
    /\ UNCHANGED <<ticket, generation, cancelled, saved>>

Reply ==
  \E grant \in grants, accepted \in BOOLEAN :
    /\ grants' = grants \ {grant}
    /\ IF grant.gen = generation
         THEN IF accepted
                THEN /\ saved' = grant.id /\ generation' = generation + 1 /\ screen' = "paired"
                ELSE /\ screen' = "pair" /\ UNCHANGED <<saved, generation>>
         ELSE UNCHANGED <<screen, generation, saved>>
    /\ UNCHANGED <<ticket, reads, cancelled>>

Spec == Init /\ [][Start \/ Cancel \/ Read \/ Reply]_vars

NoStaleRead == \A g \in grants : g.gen = generation => g.id = ticket /\ g.id \notin cancelled
NoLateSave == saved = 0 \/ (saved = ticket /\ saved \notin cancelled /\ screen = "paired")
CanFinish == screen = "connecting" => \E g \in grants : g.id = ticket /\ g.gen = generation
=============================================================================
