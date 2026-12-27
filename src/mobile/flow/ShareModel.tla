---------------------------- MODULE ShareModel ----------------------------
(***************************************************************************)
(* One visit to Share model. The viewer and the Mac's file list may       *)
(* answer in either order. A different version or a different file is a   *)
(* new selection, even if the two filenames match. Leaving the sheet      *)
(* discards its check. An iOS cancellation or failure permits another tap. *)
(* A check counts only for the connection that answered it, a share does   *)
(* not start while the link is down, and one system sheet is asked for at  *)
(* a time. A check also counts only until the next share sheet closes or   *)
(* the phone's file list is read again, since the Mac can replace a file    *)
(* without news of it, and no request can be made inside the tap.           *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant
Versions == {1, 2}
None == 0
Connections == {1, 2}
VARIABLES shown, copy, selected, checked, offered,
          online, conn, checkedOn,  \* the link, its connection number, and the connection that answered
          asked,                    \* calls to the system sheet that have not returned
          blind,                    \* a share started on a check from before it should count
          fresh                     \* no share sheet closed and no list was read since the last check
link == <<online, conn, checkedOn>>
vars == <<shown, copy, selected, checked, offered, link, asked, blind, fresh>>

Init ==
  /\ shown = 1
  /\ copy = None
  /\ selected = None
  /\ checked = None
  /\ offered = None
  /\ online = TRUE /\ conn = 1 /\ checkedOn = None
  /\ asked = 0 /\ blind = FALSE
  /\ fresh = FALSE

Open ==
  /\ selected = None
  /\ selected' = shown
  /\ UNCHANGED <<shown, copy, checked, offered, link, asked, blind, fresh>>

Check ==
  /\ online /\ selected # None /\ asked = 0
  /\ (checked = None \/ checkedOn # conn \/ ~fresh)
  /\ checked' \in Versions
  /\ checkedOn' = conn
  /\ fresh' = TRUE
  /\ UNCHANGED <<shown, copy, selected, offered, online, conn, asked, blind>>

Drop ==
  /\ online
  /\ online' = FALSE
  /\ UNCHANGED <<shown, copy, selected, checked, offered, conn, checkedOn, asked, blind, fresh>>

Return ==
  /\ ~online /\ conn + 1 \in Connections
  /\ online' = TRUE /\ conn' = conn + 1
  /\ UNCHANGED <<shown, copy, selected, checked, offered, checkedOn, asked, blind, fresh>>

Loaded ==
  /\ copy = None
  /\ copy' = shown
  /\ UNCHANGED <<shown, selected, checked, offered, link, asked, blind, fresh>>

Replace ==
  /\ offered = None
  /\ shown' \in Versions \ {shown}
  /\ copy' = None
  /\ UNCHANGED <<selected, checked, offered, link, asked, blind, fresh>>

Share ==
  /\ (Mutant = "double" /\ asked = 1) \/ (asked = 0 /\ offered = None)
  /\ copy # None /\ selected # None
  /\ (Mutant = "unchecked" \/ checked = selected)
  /\ (Mutant = "switched" \/ shown = selected)
  /\ (Mutant = "stale" \/ (online /\ checkedOn = conn))
  /\ (Mutant = "kept" \/ fresh)
  /\ offered' = copy
  /\ asked' = asked + 1
  /\ blind' = (blind \/ ~online \/ checkedOn # conn \/ ~fresh)
  /\ UNCHANGED <<shown, copy, selected, checked, link, fresh>>

Dismiss ==
  /\ offered # None
  /\ offered' = None /\ asked' = 0
  /\ fresh' = FALSE
  /\ UNCHANGED <<shown, copy, selected, checked, link, blind>>

\* The phone reads its file list again.
Listed ==
  /\ fresh' = FALSE
  /\ UNCHANGED <<shown, copy, selected, checked, offered, link, asked, blind>>

Close ==
  /\ selected # None /\ offered = None
  /\ selected' = None /\ checked' = None /\ checkedOn' = None /\ fresh' = FALSE
  /\ UNCHANGED <<shown, copy, offered, online, conn, asked, blind>>

Spec == Init /\ [][Open \/ Check \/ Drop \/ Return \/ Loaded \/ Replace \/ Share \/ Dismiss \/ Listed \/ Close]_vars

RightCopy == offered # None => offered = selected /\ offered = checked /\ offered = shown
NoBlindShare == ~blind
OneSheet == asked <= 1
==============================================================================
