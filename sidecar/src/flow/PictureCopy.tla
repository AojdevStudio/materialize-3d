---------------------------- MODULE PictureCopy ----------------------------
EXTENDS Naturals
CONSTANT Replace
VARIABLES copying, reading, file
vars == <<copying, reading, file>>

\* Both sends of one revision saw an empty destination before starting their
\* asynchronous copies. Each part has a different file identity.
Init == /\ copying = {1, 2}
        /\ reading = {}
        /\ file = 0

Finish(i) ==
    /\ i \in copying
    /\ copying' = copying \ {i}
    /\ file' = IF Replace \/ file = 0 THEN i ELSE file
    /\ reading' = reading \cup {file'}

Read(i) ==
    /\ i \in reading
    /\ reading' = reading \ {i}
    /\ UNCHANGED <<copying, file>>

Next == \E i \in {1, 2}: Finish(i) \/ Read(i)
Spec == Init /\ [][Next]_vars
StableWhileReading == reading \subseteq {file}
=============================================================================
