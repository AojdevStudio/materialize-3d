---------------------------- MODULE ShareModel ----------------------------
(***************************************************************************)
(* One visit to Share model. The viewer and the Mac's file list may       *)
(* answer in either order. A different version or a different file is a   *)
(* new selection, even if the two filenames match. Leaving the sheet      *)
(* discards its check. An iOS cancellation or failure permits another tap. *)
(* A check counts only for the connection that answered it, a share does   *)
(* not start while the link is down, and one system sheet is asked for at  *)
(* a time.                                                                  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant
Versions == {1, 2}
None == 0
Connections == {1, 2}
VARIABLES shown, copy, selected, checked, offered,
          online, conn, checkedOn,  \* the link, its connection number, and the connection that answered
          asked,                    \* calls to the system sheet that have not returned
          blind                     \* a share started without a check on the live connection
link == <<online, conn, checkedOn>>
vars == <<shown, copy, selected, checked, offered, link, asked, blind>>

Init ==
  /\ shown = 1
  /\ copy = None
  /\ selected = None
  /\ checked = None
  /\ offered = None
  /\ online = TRUE /\ conn = 1 /\ checkedOn = None
  /\ asked = 0 /\ blind = FALSE

Open ==
  /\ selected = None
  /\ selected' = shown
  /\ UNCHANGED <<shown, copy, checked, offered, link, asked, blind>>

Check ==
  /\ online /\ selected # None /\ asked = 0
  /\ (checked = None \/ checkedOn # conn)
  /\ checked' \in Versions
  /\ checkedOn' = conn
  /\ UNCHANGED <<shown, copy, selected, offered, online, conn, asked, blind>>

Drop ==
  /\ online
  /\ online' = FALSE
  /\ UNCHANGED <<shown, copy, selected, checked, offered, conn, checkedOn, asked, blind>>

Return ==
  /\ ~online /\ conn + 1 \in Connections
  /\ online' = TRUE /\ conn' = conn + 1
  /\ UNCHANGED <<shown, copy, selected, checked, offered, checkedOn, asked, blind>>

Loaded ==
  /\ copy = None
  /\ copy' = shown
  /\ UNCHANGED <<shown, selected, checked, offered, link, asked, blind>>

Replace ==
  /\ offered = None
  /\ shown' \in Versions \ {shown}
  /\ copy' = None
  /\ UNCHANGED <<selected, checked, offered, link, asked, blind>>

Share ==
  /\ (Mutant = "double" /\ asked = 1) \/ (asked = 0 /\ offered = None)
  /\ copy # None /\ selected # None
  /\ (Mutant = "unchecked" \/ checked = selected)
  /\ (Mutant = "switched" \/ shown = selected)
  /\ (Mutant = "stale" \/ (online /\ checkedOn = conn))
  /\ offered' = copy
  /\ asked' = asked + 1
  /\ blind' = (blind \/ ~online \/ checkedOn # conn)
  /\ UNCHANGED <<shown, copy, selected, checked, link>>

Dismiss ==
  /\ offered # None
  /\ offered' = None /\ asked' = 0
  /\ UNCHANGED <<shown, copy, selected, checked, link, blind>>

Close ==
  /\ selected # None /\ offered = None
  /\ selected' = None /\ checked' = None /\ checkedOn' = None
  /\ UNCHANGED <<shown, copy, offered, online, conn, asked, blind>>

Spec == Init /\ [][Open \/ Check \/ Drop \/ Return \/ Loaded \/ Replace \/ Share \/ Dismiss \/ Close]_vars

RightCopy == offered # None => offered = selected /\ offered = checked /\ offered = shown
NoBlindShare == ~blind
OneSheet == asked <= 1
==============================================================================
