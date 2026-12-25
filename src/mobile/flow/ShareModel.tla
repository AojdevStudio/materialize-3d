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
          since,                    \* dismissed sheets and list reads so far, a bounded count
          checkedSince              \* that count when the check was asked for
link == <<online, conn, checkedOn>>
age == <<since, checkedSince>>
vars == <<shown, copy, selected, checked, offered, link, asked, blind, age>>
Later == IF since < 2 THEN since + 1 ELSE since

Init ==
  /\ shown = 1
  /\ copy = None
  /\ selected = None
  /\ checked = None
  /\ offered = None
  /\ online = TRUE /\ conn = 1 /\ checkedOn = None
  /\ asked = 0 /\ blind = FALSE
  /\ since = 0 /\ checkedSince = 0

Open ==
  /\ selected = None
  /\ selected' = shown
  /\ UNCHANGED <<shown, copy, checked, offered, link, asked, blind, age>>

Check ==
  /\ online /\ selected # None /\ asked = 0
  /\ (checked = None \/ checkedOn # conn \/ checkedSince # since)
  /\ checked' \in Versions
  /\ checkedOn' = conn
  /\ checkedSince' = since
  /\ UNCHANGED <<shown, copy, selected, offered, online, conn, asked, blind, since>>

Drop ==
  /\ online
  /\ online' = FALSE
  /\ UNCHANGED <<shown, copy, selected, checked, offered, conn, checkedOn, asked, blind, age>>

Return ==
  /\ ~online /\ conn + 1 \in Connections
  /\ online' = TRUE /\ conn' = conn + 1
  /\ UNCHANGED <<shown, copy, selected, checked, offered, checkedOn, asked, blind, age>>

Loaded ==
  /\ copy = None
  /\ copy' = shown
  /\ UNCHANGED <<shown, selected, checked, offered, link, asked, blind, age>>

Replace ==
  /\ offered = None
  /\ shown' \in Versions \ {shown}
  /\ copy' = None
  /\ UNCHANGED <<selected, checked, offered, link, asked, blind, age>>

Share ==
  /\ (Mutant = "double" /\ asked = 1) \/ (asked = 0 /\ offered = None)
  /\ copy # None /\ selected # None
  /\ (Mutant = "unchecked" \/ checked = selected)
  /\ (Mutant = "switched" \/ shown = selected)
  /\ (Mutant = "stale" \/ (online /\ checkedOn = conn))
  /\ (Mutant = "kept" \/ checkedSince = since)
  /\ offered' = copy
  /\ asked' = asked + 1
  /\ blind' = (blind \/ ~online \/ checkedOn # conn \/ checkedSince # since)
  /\ UNCHANGED <<shown, copy, selected, checked, link, age>>

Dismiss ==
  /\ offered # None
  /\ offered' = None /\ asked' = 0
  /\ since' = Later
  /\ UNCHANGED <<shown, copy, selected, checked, link, blind, checkedSince>>

\* The phone reads its file list again.
Listed ==
  /\ since' = Later
  /\ UNCHANGED <<shown, copy, selected, checked, offered, link, asked, blind, checkedSince>>

Close ==
  /\ selected # None /\ offered = None
  /\ selected' = None /\ checked' = None /\ checkedOn' = None
  /\ UNCHANGED <<shown, copy, offered, online, conn, asked, blind, age>>

Spec == Init /\ [][Open \/ Check \/ Drop \/ Return \/ Loaded \/ Replace \/ Share \/ Dismiss \/ Listed \/ Close]_vars

RightCopy == offered # None => offered = selected /\ offered = checked /\ offered = shown
NoBlindShare == ~blind
OneSheet == asked <= 1
==============================================================================
