---------------------------- MODULE PrinterSave ----------------------------
\* StudioApp.tsx: a save from the printer step may land either side of
\* Back, Close and the Mac menu. Saving still counts after navigation.
CONSTANT Mutant
VARIABLES screen, pending, ownsOpening
vars == <<screen, pending, ownsOpening>>

Init == screen = "printer" /\ pending = TRUE /\ ownsOpening = TRUE

Back ==
  /\ screen = "printer" /\ screen' = "settings"
  /\ ownsOpening' = (Mutant = "keep-back") /\ UNCHANGED pending

Menu ==
  /\ screen = "printer" /\ screen' = "updates"
  /\ ownsOpening' = (Mutant = "keep-menu") /\ UNCHANGED pending

Close ==
  /\ screen = "settings" /\ screen' = "studio"
  /\ UNCHANGED <<pending, ownsOpening>>

Saved ==
  /\ pending /\ pending' = FALSE
  /\ screen' = IF ownsOpening THEN "settings" ELSE screen
  /\ ownsOpening' = FALSE

Spec == Init /\ [][Back \/ Menu \/ Close \/ Saved]_vars

KeepsChoice == [][(pending /\ ~pending' /\ screen # "printer") => screen' = screen]_vars
=============================================================================
