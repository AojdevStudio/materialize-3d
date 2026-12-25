---------------------------- MODULE ShareModel ----------------------------
(***************************************************************************)
(* One visit to Share model. The viewer and the Mac's file list may       *)
(* answer in either order. A different version or a different file is a   *)
(* new selection, even if the two filenames match. Leaving the sheet      *)
(* discards its check. An iOS cancellation or failure permits another tap. *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant
Versions == {1, 2}
None == 0
VARIABLES shown, copy, selected, checked, offered
vars == <<shown, copy, selected, checked, offered>>

Init ==
  /\ shown = 1
  /\ copy = None
  /\ selected = None
  /\ checked = None
  /\ offered = None

Open ==
  /\ selected = None
  /\ selected' = shown
  /\ UNCHANGED <<shown, copy, checked, offered>>

Check ==
  /\ selected # None /\ checked = None
  /\ checked' \in Versions
  /\ UNCHANGED <<shown, copy, selected, offered>>

Loaded ==
  /\ copy = None
  /\ copy' = shown
  /\ UNCHANGED <<shown, selected, checked, offered>>

Replace ==
  /\ offered = None
  /\ shown' \in Versions \ {shown}
  /\ copy' = None
  /\ UNCHANGED <<selected, checked, offered>>

Share ==
  /\ offered = None /\ copy # None /\ selected # None
  /\ (Mutant = "unchecked" \/ checked = selected)
  /\ (Mutant = "switched" \/ shown = selected)
  /\ offered' = copy
  /\ UNCHANGED <<shown, copy, selected, checked>>

Dismiss ==
  /\ offered # None
  /\ offered' = None
  /\ UNCHANGED <<shown, copy, selected, checked>>

Close ==
  /\ selected # None /\ offered = None
  /\ selected' = None /\ checked' = None
  /\ UNCHANGED <<shown, copy, offered>>

Spec == Init /\ [][Open \/ Check \/ Loaded \/ Replace \/ Share \/ Dismiss \/ Close]_vars

RightCopy == offered # None => offered = selected /\ offered = checked /\ offered = shown
==============================================================================
