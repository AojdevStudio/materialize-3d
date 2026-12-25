------------------------------- MODULE Pairing -------------------------------
EXTENDS Naturals

\* A person can close the scanner, choose Photos instead, cancel while
\* connecting, and try a second code. Reads and grants can finish late.
\* The window calls `pair` before it has drawn "connecting", so a tap can land
\* between the two. A Cancel of a code Rust holds is a tap, then later its
\* landing in Rust, which can wait for the pairing lock. Until then the window
\* says it is stopping and offers nothing, and a picture picked meanwhile waits.
\* Rust checks the generation under one lock for Cancel, for the send and for
\* the save. A save that wins is already paired. The Mac lists a phone as soon
\* as it takes the code, and the phone cannot take that back, so Cancel says so
\* when the code has left. Rust keeps that mark per attempt.
CONSTANT Mutant
ASSUME Mutant \in {"none", "late-read", "late-save", "late-screen", "silent-cancel", "open-wait"}

VARIABLES screen, ticket, reads, grants, generation, cancelled, saved, sent, listed, told,
          stopping, held, flag
vars == <<screen, ticket, reads, grants, generation, cancelled, saved, sent, listed, told,
          stopping, held, flag>>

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
  /\ stopping = {}
  /\ held = FALSE
  /\ flag = FALSE

Start ==
  /\ screen = "pair" /\ ticket < 3
  /\ screen' \in {"scan", "photo"}
  /\ ticket' = ticket + 1
  /\ reads' = reads \cup {ticket + 1}
  /\ UNCHANGED <<grants, generation, cancelled, saved, sent, listed, told, stopping, held, flag>>

\* A code is read, and the window calls `pair` with the attempt it holds.
\* `flag` is the old mark, one for all attempts, which each new one cleared.
Read ==
  \E id \in reads :
    /\ reads' = reads \ {id}
    /\ IF (screen \in {"scan", "photo"} /\ id = ticket) \/ Mutant = "late-read"
         THEN grants' = grants \cup {[id |-> id, gen |-> generation]} /\ flag' = FALSE
         ELSE UNCHANGED <<grants, flag>>
    /\ UNCHANGED <<screen, ticket, generation, cancelled, saved, sent, listed, told, stopping, held>>

\* The screen draws "connecting" some time after the call.
Show ==
  /\ screen \in {"scan", "photo"}
  /\ \E grant \in grants : grant.id = ticket
  /\ screen' = "connecting"
  /\ UNCHANGED <<ticket, reads, grants, generation, cancelled, saved, sent, listed, told, stopping, held, flag>>

\* The code leaves the phone. Rust refuses to send one that was cancelled.
Send ==
  \E grant \in grants :
    /\ grant.gen = generation /\ grant.id \notin sent
    /\ sent' = sent \cup {grant.id}
    /\ flag' = TRUE
    /\ UNCHANGED <<screen, ticket, reads, grants, generation, cancelled, saved, listed, told, stopping, held>>

\* The Mac takes a code that reached it, even after the phone gave up.
Take ==
  \E id \in sent \ listed :
    /\ listed' = listed \cup {id}
    /\ UNCHANGED <<screen, ticket, reads, grants, generation, cancelled, saved, sent, told, stopping, held, flag>>

\* Cancel, Back or Escape, and Choose from Photos on the camera. Before the
\* window has called `pair` there is nothing to ask Rust.
Tap ==
  /\ screen \in {"scan", "photo", "connecting"}
  /\ LET live == {grant \in grants : grant.id = ticket}
         \* The window reaches Rust from the moment it calls `pair`, drawn or not.
         reaches == live # {} /\ (Mutant # "late-screen" \/ screen = "connecting")
     IN IF reaches
          THEN /\ screen' = "cancelling"
               /\ stopping' = stopping \cup live
               /\ UNCHANGED cancelled
          ELSE /\ screen' = "pair"
               /\ cancelled' = cancelled \cup {ticket}
               /\ UNCHANGED stopping
  /\ UNCHANGED <<ticket, reads, grants, generation, saved, sent, listed, told, held, flag>>

\* The old window left Cancel live while it waited, and a second tap went
\* straight back to the start, where a new attempt could begin.
SecondTap ==
  /\ Mutant = "open-wait" /\ screen = "cancelling"
  /\ screen' = "pair"
  /\ UNCHANGED <<ticket, reads, grants, generation, cancelled, saved, sent, listed, told, stopping, held, flag>>

\* A picture can arrive while the Cancel is on its way.
Pick ==
  /\ screen = "cancelling" /\ ~held /\ ticket < 3
  /\ held' = TRUE
  /\ UNCHANGED <<screen, ticket, reads, grants, generation, cancelled, saved, sent, listed, told, stopping, flag>>

\* Rust answers the Cancel. The window then reads a held picture, unless the
\* save had won.
Land ==
  \E call \in stopping :
    LET wins == call.gen = generation
        marked == IF Mutant = "open-wait" THEN flag ELSE call.id \in sent
        next == wins /\ held /\ screen = "cancelling"
    IN /\ stopping' = stopping \ {call}
       /\ generation' = IF wins /\ Mutant # "late-save" THEN generation + 1 ELSE generation
       /\ cancelled' = IF wins THEN cancelled \cup {call.id} ELSE cancelled
       /\ told' = IF wins /\ marked /\ Mutant # "silent-cancel" THEN told \cup {call.id} ELSE told
       /\ screen' = IF ~wins /\ saved # 0 THEN "paired"
                    ELSE IF screen # "cancelling" THEN screen
                    ELSE IF next THEN "photo" ELSE "pair"
       /\ ticket' = IF next THEN ticket + 1 ELSE ticket
       /\ reads' = IF next THEN reads \cup {ticket + 1} ELSE reads
       /\ held' = FALSE
       /\ UNCHANGED <<grants, saved, sent, listed, flag>>

\* The window hears an answer only for the attempt it is still waiting on.
Reply ==
  \E grant \in grants, accepted \in BOOLEAN :
    LET heard == grant.id = ticket /\ screen \in {"scan", "photo", "connecting"}
    IN /\ accepted => grant.id \in listed
       /\ grants' = grants \ {grant}
       /\ IF grant.gen = generation
            THEN IF accepted
                   THEN /\ saved' = grant.id /\ generation' = generation + 1
                        /\ screen' = IF heard THEN "paired" ELSE screen
                   ELSE /\ screen' = IF heard THEN "pair" ELSE screen
                        /\ UNCHANGED <<saved, generation>>
            ELSE UNCHANGED <<screen, generation, saved>>
       /\ UNCHANGED <<ticket, reads, cancelled, sent, listed, told, stopping, held, flag>>

Spec == Init /\ [][Start \/ Read \/ Show \/ Send \/ Take \/ Tap \/ SecondTap \/ Pick \/ Land \/ Reply]_vars

NoStaleRead == \A g \in grants : g.gen = generation => g.id = ticket /\ g.id \notin cancelled
\* A save is shown, and is never one the person cancelled or has since replaced.
NoLateSave == saved = 0 \/ (saved = ticket /\ saved \notin cancelled /\ screen \in {"paired", "cancelling"})
\* No older Cancel takes the pairing away from the attempt on screen.
CanFinish == screen = "connecting" => \E g \in grants : g.id = ticket /\ g.gen = generation
\* After a Cancel, the Mac never lists a phone that was not told it might.
NoSilentListing == (listed \cap cancelled) \subseteq told
NoFalseWord == told \subseteq sent
=============================================================================
