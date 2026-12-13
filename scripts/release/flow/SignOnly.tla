------------------------------- MODULE SignOnly -------------------------------
\* The release split across two Macs (scripts/release/build-macos.sh). One Mac compiles and prints
\* the digest of manifest.json. The folder travels to the signing Mac, where any process can rewrite
\* it at any time before the sign ends. The sign copies the folder to one only it can write, checks
\* the copy, and signs the copy.
\*
\* A build is abstract: "expected" is the expected commit built in live mode, "rehearsal" is that
\* commit built with ALLOW_UNTAGGED or TAURI_CONFIG, and "other" is any other bytes. A manifest
\* claims a build (its commit, version, and mode) and lists the hashes of one build's bytes. Anyone
\* who rewrites the folder can write any manifest, because hashes are public. Only the digest the
\* compile printed reaches the signing Mac apart from the folder. The sign here is live.
\*
\* CopyFirst   the sign checks and signs a private copy (FALSE: checks the folder, then copies it).
\* BindDigest  the sign refuses a manifest that does not hash to the printed digest.
\* CheckMode   the sign refuses a manifest that claims a rehearsal build.
EXTENDS Naturals

CONSTANTS CopyFirst, BindDigest, CheckMode
VARIABLES compiled, printed, shared, private, phase, signed
vars == <<compiled, printed, shared, private, phase, signed>>

Builds == {"expected", "rehearsal", "other"}
None == "none"
Manifest(claims, hashes) == [claims |-> claims, hashes |-> hashes]
Folder(bytes, manifest) == [bytes |-> bytes, manifest |-> manifest]
Empty == Folder(None, Manifest(None, None))
\* What a rewrite can leave in the folder: any bytes with any manifest.
Folders == {Folder(b, Manifest(c, h)) : b \in Builds, c \in Builds, h \in Builds}

\* unsigned-manifest.ts verify, on one folder.
Verified(f) ==
  /\ f.bytes # None
  /\ f.manifest.hashes = f.bytes
  /\ f.manifest.claims \in IF CheckMode THEN {"expected"} ELSE {"expected", "rehearsal"}
  /\ BindDigest => f.manifest = printed

Init ==
  /\ compiled = None
  /\ printed = Manifest(None, None)
  /\ shared = Empty
  /\ private = Empty
  /\ phase = "wait"
  /\ signed = None

\* The compile writes an honest manifest for what it built, and prints its digest.
Compile ==
  /\ compiled = None
  /\ \E b \in {"expected", "rehearsal"} :
       /\ compiled' = b
       /\ printed' = Manifest(b, b)
  /\ UNCHANGED <<shared, private, phase, signed>>

Transfer ==
  /\ compiled # None
  /\ shared = Empty
  /\ shared' = Folder(compiled, printed)
  /\ UNCHANGED <<compiled, printed, private, phase, signed>>

\* Another process rewrites the shared folder. The private copy is out of its reach.
Rewrite ==
  /\ phase # "signed"
  /\ \E f \in Folders : shared' = f
  /\ UNCHANGED <<compiled, printed, private, phase, signed>>

Copy ==
  /\ CopyFirst
  /\ compiled # None
  /\ phase = "wait"
  /\ private' = shared
  /\ phase' = "copied"
  /\ UNCHANGED <<compiled, printed, shared, signed>>

Verify ==
  /\ compiled # None
  /\ phase = IF CopyFirst THEN "copied" ELSE "wait"
  /\ Verified(IF CopyFirst THEN private ELSE shared)
  /\ phase' = "verified"
  /\ UNCHANGED <<compiled, printed, shared, private, signed>>

\* Signs what it holds now: the private copy, or the folder read again after the check.
Sign ==
  /\ phase = "verified"
  /\ signed' = IF CopyFirst THEN private.bytes ELSE shared.bytes
  /\ phase' = "signed"
  /\ UNCHANGED <<compiled, printed, shared, private>>

Next == Compile \/ Transfer \/ Rewrite \/ Copy \/ Verify \/ Sign

Spec == Init /\ [][Next]_vars

\* A live sign signs only the checked live build of the expected commit.
SignsOnlyExpected == phase = "signed" => signed = "expected"
================================================================================
