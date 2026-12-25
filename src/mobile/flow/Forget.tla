------------------------------- MODULE Forget -------------------------------
(***************************************************************************)
(* One chat id on two Macs. The installed app paired A without saving its  *)
(* id. "known" is that same device after GET /computer, or the first save *)
(* when a scan names the same origin. "A" and "B" are new devices.        *)
(*                                                                          *)
(* paired.rs holds the lock across the disk steps. Kill can interrupt any  *)
(* step. Launch reads the Keychain, finishes the move, then sweeps. The    *)
(* expected reply is independent of its file. The two sent replies model  *)
(* a revision sent by the original device with or without a sender name.   *)
(*                                                                          *)
(* Settings asks first: Forget opens a page, and only its red button starts *)
(* the Forget. A Keychain that refuses leaves everything for another tap.   *)
(***************************************************************************)

CONSTANT Mutant

Mutants == {"none", "no-launch-drop", "no-launch-sweep", "move-first", "sweep-first",
            "replace-first", "mix-macs", "reuse-forgotten", "late-pair", "settle-old", "lose-sender",
            "skip-confirmation"}
ASSUME Mutant \in Mutants

Macs == {"A", "B"}
Folders == Macs \cup {"old"}
Replies == Macs \cup {"none", "labelled", "unlabelled"}
Empty == [f \in Folders |-> "none"]

VARIABLES
  keychain,  \* "none", "old", "known", "A" or "B"
  drafts,    \* folder -> the reply on disk, or "none"
  expected,  \* the reply the person should find on the current Mac
  list,      \* one storage item holds the list and its read time, if known
  running,
  step,
  screen,
  asked,     \* the page that asks before a Forget is open
  fresh,     \* no Forget or pairing ran since launch
  pending    \* a second scan started before a pairing or Forget

vars == <<keychain, drafts, expected, list, running, step, screen, asked, fresh, pending>>

Owner == IF keychain \in {"old", "known"} THEN "A" ELSE keychain
Folder == IF keychain = "old" THEN "old" ELSE Owner
Idle == running /\ step = "idle"
Supersede == IF pending = "scan" THEN "late" ELSE pending

Init ==
  /\ keychain = "old"
  /\ expected \in {"A", "labelled", "unlabelled", "none"}
  /\ drafts = [Empty EXCEPT !["old"] = expected]
  /\ list = TRUE
  /\ running = TRUE
  /\ step = "idle"
  /\ screen = "A"
  /\ asked = FALSE
  /\ fresh = TRUE
  /\ pending = "none"

Use ==
  /\ Idle /\ screen \in Macs
  /\ expected' \in {"none", Owner}
  /\ drafts' = [drafts EXCEPT ![Folder] = expected']
  /\ list' = TRUE
  /\ UNCHANGED <<keychain, running, step, screen, fresh, pending>>

\* An accepted settle clears the file. A different device cannot settle it.
Settle ==
  /\ Idle /\ screen \in Macs
  /\ drafts[Folder] \in {"labelled", "unlabelled"}
  /\ LET ours == keychain = "old" \/ (keychain = "known"
                   /\ (Mutant = "lose-sender" => drafts[Folder] = "labelled"))
     IN /\ ours \/ Mutant = "settle-old"
        /\ expected' = IF ours THEN "none" ELSE expected
  /\ drafts' = [drafts EXCEPT ![Folder] = "none"]
  /\ UNCHANGED <<keychain, list, running, step, screen, fresh, pending>>

\* The page opens, or closes again without a Forget.
Ask ==
  /\ Idle /\ screen \in Macs
  /\ asked' = ~asked
  /\ UNCHANGED <<keychain, drafts, expected, list, running, step, screen, fresh, pending>>

Tap ==
  /\ Idle /\ screen \in Macs
  /\ asked \/ Mutant = "skip-confirmation"
  /\ step' = "saving"
  /\ fresh' = FALSE
  /\ UNCHANGED <<keychain, drafts, expected, list, running, screen, pending>>

SaveLands ==
  /\ running /\ step = "saving"
  /\ expected' \in {expected, Owner}
  /\ drafts' = [drafts EXCEPT ![Folder] = expected']
  /\ step' = "keychain"
  /\ UNCHANGED <<keychain, list, running, screen, fresh, pending>>

\* The page stays open, so the person can tap again.
Refused ==
  /\ running /\ step = "keychain"
  /\ step' = "idle"
  /\ UNCHANGED <<keychain, drafts, expected, list, running, screen, fresh, pending>>

KeychainGone ==
  /\ running /\ step = "keychain"
  /\ keychain' = "none"
  /\ expected' = "none"
  /\ pending' = Supersede
  /\ step' = "drafts"
  /\ UNCHANGED <<drafts, list, running, screen, fresh>>

DraftsGone ==
  /\ running /\ step = "drafts"
  /\ drafts' \in {Empty, drafts}  \* removal can fail
  /\ step' = "list"
  /\ UNCHANGED <<keychain, expected, list, running, screen, fresh, pending>>

DropList ==
  /\ running /\ step = "list"
  /\ list' = FALSE
  /\ screen' = "pairing"
  /\ step' = "idle"
  /\ UNCHANGED <<keychain, drafts, expected, running, fresh, pending>>

Moved == IF drafts["old"] = "none" THEN drafts
         ELSE [drafts EXCEPT !["A"] = drafts["old"], !["old"] = "none"]

\* Both the link and a new grant can teach the old device its Mac's id.
Learn ==
  /\ Idle /\ keychain = "old"
  /\ IF Mutant = "move-first"
       THEN /\ drafts' = Moved /\ step' = "identify" /\ UNCHANGED keychain
       ELSE /\ keychain' = "known" /\ step' = "move" /\ UNCHANGED drafts
  /\ UNCHANGED <<expected, list, running, screen, fresh, pending>>

IdentifyAfterMove ==
  /\ running /\ step = "identify"
  /\ keychain' = "known"
  /\ step' = "sweep"
  /\ UNCHANGED <<drafts, expected, list, running, screen, fresh, pending>>

Move ==
  /\ running /\ step = "move"
  /\ drafts' = IF Mutant = "sweep-first" THEN [drafts EXCEPT !["old"] = "none"] ELSE Moved
  /\ step' \in {"sweep", "A"}  \* finish learning, or finish the same-origin scan
  /\ UNCHANGED <<keychain, expected, list, running, screen, fresh, pending>>

Scan ==
  /\ Idle /\ pending = "none"
  /\ pending' = "scan"
  /\ UNCHANGED <<keychain, drafts, expected, list, running, step, screen, fresh>>

\* Before committing a different pairing, clear any folder left by a failed Forget.
Prepare ==
  /\ Idle
  /\ step' \in Macs
  /\ (keychain = "old" /\ step' = "A") => Mutant = "replace-first"
  /\ drafts' = IF step' = Owner \/ Mutant = "reuse-forgotten" THEN drafts
               ELSE IF Mutant = "mix-macs" /\ Owner # "none"
                    THEN [drafts EXCEPT ![step'] = drafts[Folder]]
                    ELSE [drafts EXCEPT ![step'] = "none"]
  /\ fresh' = FALSE
  /\ UNCHANGED <<keychain, expected, list, running, screen, pending>>

Pair ==
  /\ running /\ step \in Macs
  /\ keychain' = step
  /\ expected' = IF Owner = step THEN expected ELSE "none"
  /\ pending' = Supersede
  /\ step' = "sweep"
  /\ fresh' = FALSE
  /\ UNCHANGED <<drafts, list, running, screen>>

LatePair ==
  /\ Idle /\ pending = "late"
  /\ pending' = "none"
  /\ keychain' = IF Mutant = "late-pair" THEN "B" ELSE keychain
  /\ UNCHANGED <<drafts, expected, list, running, step, screen, fresh>>

Kill ==
  /\ running
  /\ running' = FALSE
  /\ step' = "idle"
  /\ pending' = "none"
  /\ UNCHANGED <<keychain, drafts, expected, list, screen, fresh>>

Launch ==
  /\ ~running
  /\ running' = TRUE
  /\ fresh' = TRUE
  /\ step' = IF keychain = "known" THEN "recover" ELSE "sweep"
  /\ UNCHANGED <<keychain, drafts, expected, list, screen, pending>>

Recover ==
  /\ running /\ step = "recover"
  /\ drafts' = IF Mutant = "sweep-first" THEN drafts ELSE Moved
  /\ step' = "sweep"
  /\ UNCHANGED <<keychain, expected, list, running, screen, fresh, pending>>

Sweep ==
  /\ running /\ step = "sweep"
  /\ IF keychain # "none"
       THEN /\ screen' = Owner
            /\ drafts' = [Empty EXCEPT ![Folder] = drafts[Folder]]
            /\ UNCHANGED list
       ELSE /\ screen' = "pairing"
            /\ drafts' = IF Mutant = "no-launch-sweep" THEN drafts ELSE Empty
            /\ list' = IF Mutant = "no-launch-drop" THEN list ELSE FALSE
  /\ step' = "idle"
  /\ UNCHANGED <<keychain, expected, running, fresh, pending>>

Next ==
  \/ /\ Use \/ Settle \/ Tap \/ SaveLands \/ Refused \/ KeychainGone \/ DraftsGone
        \/ Learn \/ IdentifyAfterMove \/ Move \/ Scan \/ Prepare \/ Pair \/ LatePair
        \/ Launch \/ Recover \/ Sweep
     /\ UNCHANGED asked
  \/ /\ DropList \/ Kill
     /\ asked' = FALSE
  \/ Ask

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ keychain \in Macs \cup {"none", "old", "known"}
  /\ drafts \in [Folders -> Replies] /\ expected \in Replies
  /\ list \in BOOLEAN /\ running \in BOOLEAN /\ asked \in BOOLEAN /\ fresh \in BOOLEAN
  /\ step \in Macs \cup {"idle", "saving", "keychain", "drafts", "list", "identify", "move", "recover", "sweep"}
  /\ screen \in Macs \cup {"pairing"} /\ pending \in {"none", "scan", "late"}

CleanAfterLaunch == (Idle /\ fresh /\ keychain = "none") => (drafts = Empty /\ ~list)
PairingHoldsNothing == (Idle /\ screen = "pairing") => (keychain = "none" /\ ~list)
ScreenMatchesKeychain == Idle => (screen = (IF keychain = "none" THEN "pairing" ELSE Owner))
\* The first tap never starts a destructive write.
AskedBeforeForget == (step \in {"saving", "keychain", "drafts", "list"}) => asked
ReplySurvives == (Idle /\ keychain # "none") => drafts[Folder] = expected
\* Learning the Mac's id changes no device, so it must not leave a send that nobody can settle.
SenderCanSettle == (Idle /\ screen = "A" /\ keychain \in {"old", "known"} /\ drafts[Folder] \in {"labelled", "unlabelled"})
                     => ENABLED Settle
OnlyOwnReplies == (Idle /\ keychain # "none" /\ drafts[Folder] # "none") =>
                    (IF drafts[Folder] \in Macs THEN drafts[Folder] ELSE "A") = Owner
=============================================================================
