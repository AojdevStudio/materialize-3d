---------------------------- MODULE PictureCopy ----------------------------
EXTENDS Naturals
CONSTANT Replace
VARIABLES copying, reading, file, first
vars == <<copying, reading, file, first>>

\* Both sends of one revision saw an empty destination before starting their
\* asynchronous copies. Each part has a different file identity.
Init == /\ copying = {1, 2}
        /\ reading = {}
        /\ file = 0
        /\ first = 0

Finish(i) ==
    /\ i \in copying
    /\ copying' = copying \ {i}
    /\ first' = IF first = 0 THEN i ELSE first
    /\ file' = IF file = 0 \/ Replace = "always" \/ (Replace = "after-read" /\ reading = {}) THEN i ELSE file
    /\ reading' = reading \cup {file'}

Read(i) ==
    /\ i \in reading
    /\ reading' = reading \ {i}
    /\ UNCHANGED <<copying, file, first>>

Next == \E i \in {1, 2}: Finish(i) \/ Read(i)
Spec == Init /\ [][Next]_vars
FirstCopyKept == file = first
StableWhileReading == reading \subseteq {file}
=============================================================================
