----------------------------- MODULE ObserverAppend -----------------------------
EXTENDS Naturals

CONSTANT RequireNewline
VARIABLES bytes, newline, seen
vars == <<bytes, newline, seen>>

Init == /\ bytes = 0
        /\ newline = FALSE
        /\ seen = 0

AppendByte == /\ bytes < 2
              /\ bytes' = bytes + 1
              /\ UNCHANGED <<newline, seen>>

AppendNewline == /\ bytes = 2
                 /\ ~newline
                 /\ newline' = TRUE
                 /\ UNCHANGED <<bytes, seen>>

Read == /\ seen' = IF newline \/ (~RequireNewline /\ bytes > 0) THEN 1 ELSE 0
        /\ UNCHANGED <<bytes, newline>>

Spec == Init /\ [][AppendByte \/ AppendNewline \/ Read]_vars

OnlyCompleteLines == seen = 1 => newline
=================================================================================
