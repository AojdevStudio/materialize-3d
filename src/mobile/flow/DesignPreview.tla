---------------------------- MODULE DesignPreview ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES supported, connection, checking, allowed, loading, shown
vars == <<supported, connection, checking, allowed, loading, shown>>

\* The same project appears on both connections. Either, both or neither can offer previews.
Init == /\ supported \in SUBSET {1, 2}
        /\ connection = 1 /\ checking = {1} /\ allowed = 0
        /\ loading = {} /\ shown = 0

Reconnect == /\ connection = 1 /\ connection' = 2 /\ checking' = checking \cup {2}
             /\ allowed' = 0 /\ shown' = 0 /\ UNCHANGED loading

Permission(n) ==
  /\ n \in checking /\ checking' = checking \ {n}
  /\ allowed' = IF n \in supported /\ (n = connection \/ Mutant = "permission")
                THEN connection ELSE allowed
  /\ UNCHANGED <<connection, loading, shown>>

Read == /\ allowed = connection /\ loading' = loading \cup {connection}
        /\ UNCHANGED <<connection, checking, allowed, shown>>

Image(n) == /\ n \in loading /\ loading' = loading \ {n}
            /\ shown' = IF n = connection \/ Mutant = "image" THEN n ELSE shown
            /\ UNCHANGED <<connection, checking, allowed>>

Next == /\ UNCHANGED supported
        /\ (Reconnect \/ Read \/ (\E n \in 1..2 : Permission(n) \/ Image(n)))
Spec == Init /\ [][Next]_vars
AllowedRead == loading \subseteq supported
CurrentImage == shown = 0 \/ shown = connection
=============================================================================
