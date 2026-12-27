------------------------------ MODULE DemoEnds ------------------------------
(***************************************************************************)
(* Reset sample designs, Leave demo and Pair your Mac, while a photo is    *)
(* still being read or a reply, a draft or a picked AI is on its way.      *)
(*                                                                         *)
(* A write goes to the device in use when it lands (`runOn` in             *)
(* src/mobile/remote.ts), not to the one it began on. Every demo has the   *)
(* same four designs under the same ids, so a late write of an old demo    *)
(* would fit a fresh one, or the phone's own drafts, without an error.     *)
(* So the old demo's senders close before the next device comes into use   *)
(* (`endDemo` in MobileApp.tsx, `forget` in paired.ts, `close` in          *)
(* outbox.ts).                                                             *)
(*                                                                         *)
(*   Begin   the person adds a photo, sends, types or picks an AI.         *)
(*   Land    that write is ready, at any later time.                       *)
(*   Tap     Reset, Leave or Pair. The demo waits for what is being saved, *)
(*           so another of the three can be tapped before it ends.         *)
(*   End     the senders close, and what the last tap asked for shows.     *)
(*   Try     a new demo from the first screen.                             *)
(*   Pair    a real Mac is paired from the first screen.                   *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "swap-first" brings in fresh samples on Reset with the old senders still open, as
                  \* the first version did. "no-close" ends the demo and closes no sender. "first-tap" keeps to the first
                  \* of two taps.

Mutants == {"none", "swap-first", "no-close", "first-tap"}
ASSUME Mutant \in Mutants

Max == 3
Ways == {"reset", "leave", "pair"}

VARIABLES
  device,   \* the device in use. Each demo and each pairing brings a new one
  screen,   \* "demo", "first" or "phone"
  open,     \* the devices whose senders may still write
  work,     \* writes that have not landed, each as the device it began on
  ending,   \* what shows once the demo has ended, or "no" while it goes on
  last,     \* the last of the three buttons tapped
  crossed,  \* a write landed on another device than the one it began on
  other     \* something else showed than the last tap asked for

vars == <<device, screen, open, work, ending, last, crossed, other>>

Init ==
  /\ device = 1 /\ screen = "demo" /\ open = {1} /\ work = {}
  /\ ending = "no" /\ last = "no"
  /\ crossed = FALSE /\ other = FALSE

Begin ==
  /\ screen \in {"demo", "phone"} /\ ending = "no" /\ device \in open
  /\ work' = work \cup {device}
  /\ UNCHANGED <<device, screen, open, ending, last, crossed, other>>

\* A closed sender drops what comes in late.
Land ==
  \E from \in work :
    /\ work' = work \ {from}
    /\ crossed' = (crossed \/ (from \in open /\ from # device))
    /\ UNCHANGED <<device, screen, open, ending, last, other>>

Tap ==
  \E way \in Ways :
    /\ screen = "demo"
    /\ last' = way
    /\ IF Mutant = "swap-first" /\ way = "reset"
         THEN /\ device < Max
              /\ device' = device + 1 /\ open' = open \cup {device + 1}
              /\ UNCHANGED ending
         ELSE /\ ending' = IF Mutant = "first-tap" /\ ending # "no" THEN ending ELSE way
              /\ UNCHANGED <<device, open>>
    /\ UNCHANGED <<screen, work, crossed, other>>

End ==
  LET kept == IF Mutant = "no-close" THEN open ELSE open \ {device} IN
  /\ ending # "no"
  /\ IF ending = "reset"
       THEN /\ device < Max
            /\ device' = device + 1 /\ open' = kept \cup {device + 1}
            /\ UNCHANGED screen
       ELSE /\ screen' = "first" /\ open' = kept
            /\ UNCHANGED device
  /\ other' = (other \/ ending # last)
  /\ ending' = "no"
  /\ UNCHANGED <<work, last, crossed>>

New(to) ==
  /\ screen = "first" /\ device < Max
  /\ screen' = to
  /\ device' = device + 1 /\ open' = open \cup {device + 1}
  /\ UNCHANGED <<work, ending, last, crossed, other>>
Try == New("demo")
Pair == New("phone")

Spec == Init /\ [][Begin \/ Land \/ Tap \/ End \/ Try \/ Pair]_vars

TypeOK ==
  /\ device \in 1..Max /\ screen \in {"demo", "first", "phone"}
  /\ open \subseteq 1..Max /\ work \subseteq 1..Max
  /\ ending \in Ways \cup {"no"} /\ last \in Ways \cup {"no"}

\* What was begun in one demo reaches neither a fresh one nor the phone's own drafts.
StaysInItsDemo == ~crossed

\* Two taps before the demo has ended: the last one counts.
LastTapCounts == ~other
=============================================================================
