---------------------------- MODULE StartDesign ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Mutant
VARIABLES box, saved, rev, received, paired, visible, words
vars == <<box, saved, rev, received, paired, visible, words>>

Init == /\ box = "draft" /\ saved = 0 /\ rev = 0 /\ received = {}
        /\ paired = TRUE /\ visible = TRUE /\ words = TRUE

Toggle == /\ visible' = ~visible
          /\ words' = IF Mutant = "discard" /\ visible THEN FALSE ELSE words
          /\ UNCHANGED <<box, saved, rev, received, paired>>

Make == /\ visible /\ words /\ box = "draft" /\ rev < 2
        /\ box' = "saving" /\ rev' = rev + 1
        /\ UNCHANGED <<saved, received, paired, visible, words>>

Save == /\ box = "saving"
        /\ saved' = IF Mutant = "unsaved" THEN 0 ELSE rev
        /\ box' = "sending"
        /\ UNCHANGED <<rev, received, paired, visible, words>>

\* Each revision names one design on the Mac (PhoneRequests.tla).
Accept == /\ box = "sending" /\ (paired \/ Mutant = "revoked")
          /\ received' = received \cup {rev} /\ box' = "answer"
          /\ UNCHANGED <<saved, rev, paired, visible, words>>

\* A refusal may follow creation. Another tap reuses the same saved revision.
Refuse == /\ box = "sending" /\ box' = "refused"
          /\ UNCHANGED <<saved, rev, received, paired, visible, words>>

Retry == /\ visible /\ box = "refused" /\ box' = "sending"
         /\ UNCHANGED <<saved, rev, received, paired, visible, words>>

Lose == /\ box \in {"sending", "answer"}
        /\ box' = "checking"
        /\ UNCHANGED <<saved, rev, received, paired, visible, words>>

\* A proxy answers 409 after acceptance. Losing the saved revision here
\* lets a restart turn the accepted message back into a fresh draft.
Conflict == /\ box = "answer" /\ box' = "checking"
            /\ saved' = IF Mutant = "conflict" THEN 0 ELSE saved
            /\ UNCHANGED <<rev, received, paired, visible, words>>

Restart == /\ box \in {"sending", "answer", "checking"}
           /\ box' = IF saved = 0 THEN "draft" ELSE "checking"
           /\ UNCHANGED <<saved, rev, received, paired, visible, words>>

Recover == /\ box = "checking"
           /\ box' = IF Mutant = "another" THEN "draft" ELSE "sending"
           /\ UNCHANGED <<saved, rev, received, paired, visible, words>>

Revoke == /\ paired /\ paired' = FALSE
          /\ UNCHANGED <<box, saved, rev, received, visible, words>>

Done == /\ box = "answer" /\ box' = "done" /\ words' = FALSE /\ saved' = 0
        /\ UNCHANGED <<rev, received, paired, visible>>

Spec == Init /\ [][Toggle \/ Make \/ Save \/ Accept \/ Refuse \/ Retry \/ Lose \/ Conflict \/ Restart \/ Recover \/ Revoke \/ Done]_vars
Authorized == [][~paired => UNCHANGED received]_vars
OneDesign == Cardinality(received) <= 1
Kept == box = "done" \/ words
=============================================================================
