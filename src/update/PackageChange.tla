--------------------------- MODULE PackageChange ---------------------------
\* The updater mutex and store.ts during one recheck. A and B may have
\* the same version but different signatures or download URLs.
CONSTANT Mutant
VARIABLES pending, shown, click, progress, installing
vars == <<pending, shown, click, progress, installing>>

Init == pending = "A" /\ shown = "A" /\ click = "none"
        /\ progress = "none" /\ installing = FALSE

\* Rust replaces the package before the webview receives the result.
Replace ==
  /\ pending = "A" /\ ~installing /\ pending' = "B"
  /\ UNCHANGED <<shown, click, progress, installing>>

\* A check returned during a click stays deferred until the click fails.
Show ==
  /\ pending # shown /\ click = "none"
  /\ shown' = pending /\ progress' = "none"
  /\ UNCHANGED <<pending, click, installing>>

Click ==
  /\ click = "none" /\ click' = shown
  /\ UNCHANGED <<pending, shown, progress, installing>>

Acquire ==
  /\ click # "none" /\ ~installing
  /\ installing' = (pending = click \/ Mutant = "version-only")
  /\ click' = IF installing' THEN click ELSE "none"
  /\ UNCHANGED <<pending, shown, progress>>

Report(p) ==
  /\ p = "A" \/ p = pending
  /\ progress' = IF shown = p \/ Mutant = "stale-progress" THEN p ELSE progress
  /\ UNCHANGED <<pending, shown, click, installing>>

Next == Replace \/ Show \/ Click \/ Acquire \/ Report("A") \/ Report("B")
Spec == Init /\ [][Next]_vars
ClickedPackage == installing => pending = click
ShownProgress == progress = "none" \/ progress = shown
=============================================================================
