----------------------------- MODULE LocalProof -----------------------------
(* A push can reach Actions before its status. A second commit or a base
   change can race with publication. CI decides once, on its own snapshot. *)
EXTENDS Naturals
CONSTANT Mutant
VARIABLES head, passed, published, changedBase, decision
vars == <<head, passed, published, changedBase, decision>>
Init == /\ head = 1 /\ passed = 0 /\ published = 0
        /\ changedBase = FALSE /\ decision = "pending"
Pass == /\ passed = 0 /\ passed' = head
        /\ UNCHANGED <<head, published, changedBase, decision>>
Publish == /\ passed # 0 /\ published = 0 /\ published' = passed
           /\ UNCHANGED <<head, passed, changedBase, decision>>
Push == /\ head = 1 /\ head' = 2
        /\ UNCHANGED <<passed, published, changedBase, decision>>
Base == /\ ~changedBase /\ changedBase' = TRUE
        /\ UNCHANGED <<head, passed, published, decision>>
Read == /\ decision' = IF (published = head \/ (Mutant = "Stale" /\ published # 0))
                         /\ (~changedBase \/ Mutant = "Base")
                       THEN "credit" ELSE "run"
        /\ UNCHANGED <<head, passed, published, changedBase>>
Spec == Init /\ [][decision = "pending" /\ (Pass \/ Publish \/ Push \/ Base \/ Read)]_vars
Exact == decision = "credit" => (passed = head /\ published = head /\ ~changedBase)
=============================================================================
