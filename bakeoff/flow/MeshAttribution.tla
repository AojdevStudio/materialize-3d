------------------------- MODULE MeshAttribution -------------------------
EXTENDS FiniteSets

CONSTANTS Serialize, RejectAmbiguous
VARIABLES writer, phase, mesh, startHash, changed, credit

Tools == {"run", "blender"}
vars == <<writer, phase, mesh, startHash, changed, credit>>

Init ==
    /\ writer \in Tools
    /\ phase = [tool \in Tools |-> "waiting"]
    /\ mesh = FALSE
    /\ startHash = [tool \in Tools |-> FALSE]
    /\ changed = {}
    /\ credit = "pending"

Start(tool) ==
    /\ phase[tool] = "waiting"
    /\ Serialize => ~\E other \in Tools : phase[other] = "running"
    /\ phase' = [phase EXCEPT ![tool] = "running"]
    /\ startHash' = [startHash EXCEPT ![tool] = mesh]
    /\ UNCHANGED <<writer, mesh, changed, credit>>

Write ==
    /\ phase[writer] = "running"
    /\ ~mesh
    /\ mesh' = TRUE
    /\ UNCHANGED <<writer, phase, startHash, changed, credit>>

Finish(tool) ==
    /\ phase[tool] = "running"
    /\ tool = writer => mesh
    /\ phase' = [phase EXCEPT ![tool] = "done"]
    /\ changed' = IF startHash[tool] # mesh THEN changed \cup {tool} ELSE changed
    /\ UNCHANGED <<writer, mesh, startHash, credit>>

Score ==
    /\ \A tool \in Tools : phase[tool] = "done"
    /\ credit = "pending"
    /\ credit' = IF "blender" \in changed /\ ~(RejectAmbiguous /\ "run" \in changed)
                 THEN "blender" ELSE "run"
    /\ UNCHANGED <<writer, phase, mesh, startHash, changed>>

Next ==
    \/ \E tool \in Tools : Start(tool) \/ Finish(tool)
    \/ Write
    \/ Score

Spec == Init /\ [][Next]_vars

CorrectAttribution == credit = "pending" \/ credit = writer
=============================================================================
