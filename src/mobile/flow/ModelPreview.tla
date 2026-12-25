----------------------------- MODULE ModelPreview -----------------------------
(***************************************************************************)
(* The model above a design's chat on the phone (src/mobile/ChatScreen.tsx *)
(* and src/studio/ModelView.tsx). A download can end after the person      *)
(* tried again or chose another file. A file over 10 MB waits for a tap,   *)
(* and that tap counts for one version of one file. A file the Mac         *)
(* replaces is another file here, since its address changes too.           *)
(*                                                                         *)
(*   Choose  the person picks a file, or the Mac makes a newer one.        *)
(*   Allow   the person taps Load the model.                               *)
(*   Retry   the person taps Try again on a model that failed.             *)
(*   Land    a download ends, well or not, in any order.                   *)
(*   Drop    the link to the Mac goes down. A failed model then says so,   *)
(*           with no Try again.                                            *)
(*   Return  the link comes back, and a failed model loads by itself.      *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "late" lets a download the viewer left still land. "any-file" lets one tap
                  \* allow every large file. "no-return" leaves a failed model failed when the link comes back.

Mutants == {"none", "late", "any-file", "no-return"}
ASSUME Mutant \in Mutants

Large == {"big", "huge"}
Files == {"small"} \cup Large
None == "none"
MaxTries == 4

VARIABLES
  shown,    \* the file the person looks at
  allowed,  \* the large file the last tap on Load the model was for
  try,      \* counts the viewer's downloads. Each one replaces the one before
  out,      \* the downloads on their way
  view,     \* "ask", "loading", "drawn" or "failed"
  picture,  \* the file whose shape is on screen
  online,   \* the link to the Mac
  saidAway  \* the failed model on screen has said the Mac is offline

vars == <<shown, allowed, try, out, view, picture, online, saidAway>>

MayLoad(file, tapped) == file \notin Large \/ tapped = file \/ (Mutant = "any-file" /\ tapped # None)

\* The viewer starts over for `file`. It loads it, or asks first.
Open(file, tapped) ==
  /\ picture' = None
  /\ saidAway' = FALSE
  /\ IF MayLoad(file, tapped)
       THEN /\ try < MaxTries
            /\ try' = try + 1
            /\ out' = out \cup {[file |-> file, try |-> try + 1, tapped |-> tapped]}
            /\ view' = "loading"
       ELSE /\ view' = "ask" /\ UNCHANGED <<try, out>>

Init ==
  /\ shown = "small"
  /\ allowed = None
  /\ try = 1
  /\ out = {[file |-> "small", try |-> 1, tapped |-> None]}
  /\ view = "loading"
  /\ picture = None
  /\ online = TRUE
  /\ saidAway = FALSE

Choose == \E file \in Files \ {shown} : shown' = file /\ UNCHANGED <<allowed, online>> /\ Open(file, allowed)

Allow == view = "ask" /\ online /\ allowed' = shown /\ UNCHANGED <<shown, online>> /\ Open(shown, shown)

Retry == view = "failed" /\ online /\ UNCHANGED <<shown, allowed, online>> /\ Open(shown, allowed)

Drop ==
  /\ online /\ online' = FALSE
  /\ saidAway' = (view = "failed")
  /\ UNCHANGED <<shown, allowed, try, out, view, picture>>

Return ==
  /\ ~online /\ online' = TRUE
  /\ UNCHANGED <<shown, allowed>>
  /\ IF view = "failed" /\ Mutant # "no-return"
       THEN Open(shown, allowed)
       ELSE UNCHANGED <<try, out, view, picture, saidAway>>

Land ==
  \E load \in out, ok \in BOOLEAN :
    /\ out' = out \ {load}
    /\ IF (view = "loading" /\ load.try = try) \/ Mutant = "late"
         THEN /\ view' = IF ok THEN "drawn" ELSE "failed"
              /\ picture' = IF ok THEN load.file ELSE None
              /\ saidAway' = (~ok /\ ~online)
         ELSE UNCHANGED <<view, picture, saidAway>>
    /\ UNCHANGED <<shown, allowed, try, online>>

Next == Choose \/ Allow \/ Retry \/ Land \/ Drop \/ Return

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ shown \in Files
  /\ allowed \in Large \cup {None}
  /\ try \in 1..MaxTries
  /\ view \in {"ask", "loading", "drawn", "failed"}
  /\ picture \in Files \cup {None}
  /\ online \in BOOLEAN /\ saidAway \in BOOLEAN

\* The shape on screen is the file the person looks at, and a file that waits for a tap shows none.
RightPicture == picture = IF view = "drawn" THEN shown ELSE None

\* No large file downloads before a tap on Load the model for that very file.
NoneUnasked == \A load \in out : load.file \in Large => load.tapped = load.file

\* A download on its way is never forgotten: while the viewer says it loads, its own download is still out.
NeverStuck == view = "loading" => \E load \in out : load.try = try /\ load.file = shown

\* What said the Mac is offline does not stay on screen once it is back. The last download of the model's bound is left out.
GoesOn == online /\ saidAway => view # "failed" \/ try = MaxTries
===============================================================================
