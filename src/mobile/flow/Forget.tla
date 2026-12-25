------------------------------- MODULE Forget -------------------------------
(***************************************************************************)
(* Forget on the iPhone and iPad app, which iOS can stop at any step, and  *)
(* the launch after it. src/mobile/paired.ts runs Forget, Rust's `forget`   *)
(* in src-mobile/src/paired.rs deletes the Keychain item and then the       *)
(* drafts, and src/mobile/MobileApp.tsx runs the launch.                    *)
(*                                                                         *)
(*   Use         the paired screens keep a draft and the chat list.        *)
(*   Tap         Forget is tapped. Senders pause.                          *)
(*   SaveLands   a draft save still queued lands before Rust is asked.     *)
(*   KeychainGone  Rust deletes the pairing from the Keychain.             *)
(*   DraftsGone  Rust removes the drafts folder. The removal can fail.      *)
(*   DropList    the window drops the kept chat list, then shows pairing.  *)
(*   Kill        iOS stops the app, whatever step it is in.                *)
(*   Launch      paired_computer reads the Keychain. With no pairing, Rust  *)
(*               sweeps every draft folder and the window drops the list.   *)
(*   Pair        a new pairing from the pairing screen.                    *)
(***************************************************************************)

CONSTANT Mutant   \* "none" is the code. The others are broken variants.

Mutants == {"none", "no-launch-drop", "no-launch-sweep"}
ASSUME Mutant \in Mutants

VARIABLES
  keychain,  \* the Keychain holds a pairing
  drafts,    \* a drafts folder is on the device
  list,      \* one storage item holds the list and its read time, if known
  running,   \* the app runs
  step,      \* where Forget is, "idle" when none runs
  screen,    \* "paired" or "pairing"
  fresh      \* no Forget or pairing ran since the last launch

vars == <<keychain, drafts, list, running, step, screen, fresh>>

Init ==
  /\ keychain = FALSE
  /\ drafts = FALSE
  /\ list = FALSE
  /\ running = TRUE
  /\ step = "idle"
  /\ screen = "pairing"
  /\ fresh = TRUE

Idle == running /\ step = "idle"

Use ==
  /\ Idle /\ screen = "paired"
  /\ drafts' \in BOOLEAN
  /\ list' = TRUE
  /\ UNCHANGED <<keychain, running, step, screen, fresh>>

Tap ==
  /\ Idle /\ screen = "paired"
  /\ step' = "saving"
  /\ fresh' = FALSE
  /\ UNCHANGED <<keychain, drafts, list, running, screen>>

SaveLands ==
  /\ running /\ step = "saving"
  /\ drafts' \in {drafts, TRUE}
  /\ step' = "keychain"
  /\ UNCHANGED <<keychain, list, running, screen, fresh>>

KeychainGone ==
  /\ running /\ step = "keychain"
  /\ keychain' = FALSE
  /\ step' = "drafts"
  /\ UNCHANGED <<drafts, list, running, screen, fresh>>

DraftsGone ==
  /\ running /\ step = "drafts"
  /\ drafts' \in {FALSE, drafts}
  /\ step' = "list"
  /\ UNCHANGED <<keychain, list, running, screen, fresh>>

DropList ==
  /\ running /\ step = "list"
  /\ list' = FALSE
  /\ screen' = "pairing"
  /\ step' = "idle"
  /\ UNCHANGED <<keychain, drafts, running, fresh>>

Pair ==
  /\ Idle /\ screen = "pairing"
  /\ keychain' = TRUE
  /\ screen' = "paired"
  /\ fresh' = FALSE
  /\ UNCHANGED <<drafts, list, running, step>>

Kill ==
  /\ running
  /\ running' = FALSE
  /\ step' = "idle"
  /\ UNCHANGED <<keychain, drafts, list, screen, fresh>>

Launch ==
  /\ ~running
  /\ running' = TRUE
  /\ fresh' = TRUE
  /\ IF keychain
       THEN /\ screen' = "paired"
            /\ UNCHANGED <<drafts, list>>
       ELSE /\ screen' = "pairing"
            /\ drafts' = IF Mutant = "no-launch-sweep" THEN drafts ELSE FALSE
            /\ list' = IF Mutant = "no-launch-drop" THEN list ELSE FALSE
  /\ UNCHANGED <<keychain, step>>

Next == Use \/ Tap \/ SaveLands \/ KeychainGone \/ DraftsGone \/ DropList \/ Pair \/ Kill \/ Launch

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ keychain \in BOOLEAN /\ drafts \in BOOLEAN /\ list \in BOOLEAN /\ running \in BOOLEAN /\ fresh \in BOOLEAN
  /\ step \in {"idle", "saving", "keychain", "drafts", "list"}
  /\ screen \in {"paired", "pairing"}

\* A launch that finds no pairing keeps nothing of the last one, however a Forget before it was cut off.
CleanAfterLaunch == (running /\ fresh /\ ~keychain) => (~drafts /\ ~list)

\* The pairing screen never sits over a kept chat list or a pairing.
PairingHoldsNothing == (Idle /\ screen = "pairing") => (~keychain /\ ~list)

\* A Forget cut off before the Keychain lost the pairing leaves the device paired, and the app shows it so.
ScreenMatchesKeychain == Idle => ((screen = "paired") <=> keychain)
=============================================================================
