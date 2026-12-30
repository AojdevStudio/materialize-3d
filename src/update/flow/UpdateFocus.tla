--------------------------- MODULE UpdateFocus ---------------------------
\* UpdateBanner.tsx: a keyboard install or retry focuses the panel. A reader
\* can move away while builds finish. Saving makes the whole window inert.
CONSTANT Mutant
VARIABLES phase, focus, heldPanel, restore
vars == <<phase, focus, heldPanel, restore>>

Init == phase = "ready" /\ focus = "elsewhere" /\ heldPanel = FALSE /\ restore = FALSE

Start ==
  /\ phase \in {"ready", "error"}
  /\ phase' = "waiting" /\ focus' \in {"panel", "elsewhere"}
  /\ heldPanel' = FALSE
  \* A broken handler remembers the click instead of the focus at save time.
  /\ restore' = (Mutant = "steal" /\ focus' = "panel")

Tab ==
  /\ phase = "waiting"
  /\ focus' = IF focus = "panel" THEN "elsewhere" ELSE "panel"
  /\ UNCHANGED <<phase, heldPanel, restore>>

\* The browser may keep focus, or blur the element when inert takes effect.
Save ==
  /\ phase = "waiting" /\ phase' = "saving"
  /\ focus' \in {focus, "body"}
  /\ heldPanel' = (focus = "panel")
  /\ restore' = (restore \/ (focus = "panel" /\ focus' = "body" /\ Mutant /= "drop"))

\* On a failed save or install the app becomes interactive again. A successful
\* restart has no more focus changes in this window.
Fail ==
  /\ phase = "saving" /\ phase' = "error"
  /\ focus' = IF restore THEN "panel" ELSE focus
  /\ restore' = FALSE /\ UNCHANGED heldPanel

\* A refused install can fail before saving. Reuse the waiting panel for the
\* alert so a keyboard retry does not lose its place when the content changes.
Refused ==
  /\ phase = "waiting" /\ phase' = "error"
  /\ heldPanel' = (focus = "panel")
  /\ focus' = IF Mutant = "remount" /\ focus = "panel" THEN "body" ELSE focus
  /\ restore' = FALSE

\* The build can return to Files before the save or refusal. Replacing
\* the panel on that switch would drop keyboard focus to the page body.
FinishBuild ==
  /\ phase = "waiting"
  /\ focus' = IF Mutant = "layout" /\ focus = "panel" THEN "body" ELSE focus
  /\ UNCHANGED <<phase, heldPanel, restore>>

Next == Start \/ Tab \/ FinishBuild \/ Save \/ Fail \/ Refused
Spec == Init /\ [][Next]_vars

KeepWaitingFocus == phase = "waiting" => focus # "body"
RestorePanel == phase = "error" /\ heldPanel => focus = "panel"
LeaveReader == phase = "error" /\ ~heldPanel => focus # "panel"
==========================================================================
