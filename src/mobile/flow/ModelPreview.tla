----------------------------- MODULE ModelPreview -----------------------------
(***************************************************************************)
(* The model above a design's chat on the phone (src/mobile/ChatScreen.tsx *)
(* and src/studio/ModelView.tsx). A download can end after the person      *)
(* tried again or chose another file. A file over 10 MB waits for a tap,   *)
(* and that tap counts for one version of one file. A file the Mac         *)
(* replaces is another file here, since its address changes too.           *)
(*                                                                         *)
(* The phone's list and the Mac's file are two things. The Mac may replace *)
(* a file while the link is down, the list is read again only after the    *)
(* link is back, and the Mac sends the file as it is at the time, whatever *)
(* version was asked for. A file replaced while the link stays up is told  *)
(* as news, which is Choose here.                                          *)
(*                                                                         *)
(*   Choose   the person picks a file, or the Mac makes a newer one.       *)
(*   Allow    the person taps Load the model.                              *)
(*   Retry    the person taps Try again on a model that failed.            *)
(*   Land     a download ends, well or not, in any order.                  *)
(*   Drop     the link to the Mac goes down. A failed model then says so,  *)
(*            with no Try again.                                           *)
(*   Replace  the Mac changes the file the phone cannot hear of.           *)
(*   Return   the link comes back. The list on screen is the old one.      *)
(*   List     the list is read on the new connection. A failed model then  *)
(*            loads by itself. A list that fails is this step not taken.   *)
(*                                                                         *)
(* A download the link cut can give up after the list is read, when        *)
(* nothing else would ask again, so that failure starts it once more.      *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "late" lets a download the viewer left still land. "any-file" lets one tap
                  \* allow every large file. "no-return" leaves a failed model failed when the link comes back.
                  \* "early" asks for a file before the list of this connection is read, and retries on Return.
                  \* "late-failure" leaves a download the link cut failed when it gives up after the list is read.

Mutants == {"none", "late", "any-file", "no-return", "early", "late-failure"}
ASSUME Mutant \in Mutants

Large == {"big", "huge"}
Files == {"small"} \cup Large
None == "none"
MaxTries == 4

VARIABLES
  shown,    \* the version the phone's list holds of the file the person looks at
  mac,      \* the version the Mac would send for that file
  listed,   \* the list was read on the newest connection
  allowed,  \* the large file the last tap on Load the model was for
  try,      \* counts the viewer's downloads. Each one replaces the one before
  out,      \* the downloads on their way, each with what the Mac sends it
  view,     \* "ask", "loading", "drawn" or "failed"
  picture,  \* the file whose shape is on screen
  online,   \* the link to the Mac
  waiting,  \* the failed model on screen waits for the Mac, or did when its download was cut
  cut       \* the link dropped since the newest download began

vars == <<shown, mac, listed, allowed, try, out, view, picture, online, waiting, cut>>

\* The viewer may ask for a file: the link is up and the list is of this connection.
Current == online /\ listed
May == IF Mutant = "early" THEN online ELSE Current

MayLoad(file, tapped) == file \notin Large \/ tapped = file \/ (Mutant = "any-file" /\ tapped # None)

\* The viewer starts over for `file`. It asks for a tap, or loads it, or waits for the Mac where it cannot ask.
\* `up` and `read` are the link and the list as this step leaves them, and `there` the Mac's file.
Open(file, tapped, up, read, there) ==
  /\ picture' = None
  /\ IF ~MayLoad(file, tapped)
       THEN view' = "ask" /\ waiting' = FALSE /\ UNCHANGED <<try, out, cut>>
       ELSE IF (up /\ read) \/ Mutant = "early"
         THEN /\ try < MaxTries
              /\ try' = try + 1
              /\ out' = out \cup {[file |-> file, try |-> try + 1, tapped |-> tapped, got |-> IF up THEN there ELSE None]}
              /\ view' = "loading" /\ waiting' = FALSE /\ cut' = FALSE
         ELSE view' = "failed" /\ waiting' = TRUE /\ UNCHANGED <<try, out, cut>>

Init ==
  /\ shown = "small"
  /\ mac = "small"
  /\ listed = TRUE
  /\ allowed = None
  /\ try = 1
  /\ out = {[file |-> "small", try |-> 1, tapped |-> None, got |-> "small"]}
  /\ view = "loading"
  /\ picture = None
  /\ online = TRUE
  /\ waiting = FALSE
  /\ cut = FALSE

\* A file picked from a list that may be old can be any version on the Mac by now.
Choose ==
  \E file \in Files \ {shown}, there \in Files :
    /\ Current => there = file
    /\ shown' = file /\ mac' = there
    /\ UNCHANGED <<listed, allowed, online>>
    /\ Open(file, allowed, online, listed, there)

Allow ==
  /\ view = "ask" /\ May
  /\ allowed' = shown /\ UNCHANGED <<shown, mac, listed, online>>
  /\ Open(shown, shown, online, listed, mac)

Retry ==
  /\ view = "failed" /\ May
  /\ UNCHANGED <<shown, mac, listed, allowed, online>>
  /\ Open(shown, allowed, online, listed, mac)

Drop ==
  /\ online /\ online' = FALSE
  /\ waiting' = (view = "failed")
  /\ cut' = TRUE
  /\ UNCHANGED <<shown, mac, listed, allowed, try, out, view, picture>>

Replace ==
  /\ ~Current
  /\ \E there \in Files \ {mac} : mac' = there
  /\ UNCHANGED <<shown, listed, allowed, try, out, view, picture, online, waiting, cut>>

Return ==
  /\ ~online /\ online' = TRUE /\ listed' = FALSE
  /\ UNCHANGED <<shown, mac, allowed>>
  /\ IF view = "failed" /\ Mutant = "early"
       THEN Open(shown, allowed, TRUE, FALSE, mac)
       ELSE UNCHANGED <<try, out, view, picture, waiting, cut>>

List ==
  /\ online /\ ~listed /\ listed' = TRUE
  /\ shown' = mac
  /\ UNCHANGED <<mac, allowed, online>>
  /\ IF mac # shown \/ (view = "failed" /\ Mutant # "no-return")
       THEN Open(mac, allowed, TRUE, TRUE, mac)
       ELSE UNCHANGED <<try, out, view, picture, waiting, cut>>

\* A download the Mac never got cannot end well.
Land ==
  \E load \in out, ok \in BOOLEAN :
    /\ ok => load.got # None
    /\ IF ~ok /\ view = "loading" /\ load.try = try /\ cut /\ Current /\ try < MaxTries /\ Mutant # "late-failure"
         THEN \* The link cut it and the list is read already, so it starts once more.
              /\ try' = try + 1
              /\ out' = (out \ {load}) \cup {[file |-> shown, try |-> try + 1, tapped |-> allowed, got |-> mac]}
              /\ view' = "loading" /\ picture' = None /\ waiting' = FALSE /\ cut' = FALSE
         ELSE /\ out' = out \ {load}
              /\ UNCHANGED <<try, cut>>
              /\ IF (view = "loading" /\ load.try = try) \/ Mutant = "late"
                   THEN /\ view' = IF ok THEN "drawn" ELSE "failed"
                        /\ picture' = IF ok THEN load.file ELSE None
                        /\ waiting' = (~ok /\ (~Current \/ cut))
                   ELSE UNCHANGED <<view, picture, waiting>>
    /\ UNCHANGED <<shown, mac, listed, allowed, online>>

Next == Choose \/ Allow \/ Retry \/ Land \/ Drop \/ Replace \/ Return \/ List

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ shown \in Files /\ mac \in Files
  /\ allowed \in Large \cup {None}
  /\ try \in 1..MaxTries
  /\ view \in {"ask", "loading", "drawn", "failed"}
  /\ picture \in Files \cup {None}
  /\ listed \in BOOLEAN /\ online \in BOOLEAN /\ waiting \in BOOLEAN /\ cut \in BOOLEAN

\* The shape on screen is the file the person looks at, and a file that waits for a tap shows none.
RightPicture == picture = IF view = "drawn" THEN shown ELSE None

\* No large file comes from the Mac before a tap on Load the model for that very file.
NoneUnasked == \A load \in out : load.got \in Large => load.tapped = load.got

\* The Mac is never asked for a version it no longer has, which would load a file twice.
AsksWhatIsThere == \A load \in out : load.got \in {load.file, None}

\* A download on its way is never forgotten: while the viewer says it loads, its own download is still out.
NeverStuck == view = "loading" => \E load \in out : load.try = try /\ load.file = shown

\* What waited for the Mac does not stay on screen once its list is read. The last download of the model's bound is
\* left out.
GoesOn == Current /\ waiting => view # "failed" \/ try = MaxTries
===============================================================================
