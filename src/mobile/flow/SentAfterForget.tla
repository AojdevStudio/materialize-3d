----------------------------- MODULE SentAfterForget -----------------------------
(***************************************************************************)
(* The phone's `message_sent` event, against Forget. A send's confirmation *)
(* from the computer can land before Forget starts, while it runs, or      *)
(* after it ends. src/mobile/paired.ts calls `#sent` for each message the  *)
(* computer took, and src/mobile/MobileApp.tsx tracks the event there.     *)
(*                                                                         *)
(*   Send          a message goes to the computer, and its answer waits.   *)
(*   Confirm       the computer's answer lands: it took the message.       *)
(*   StartForget   Forget starts. Senders pause.                           *)
(*   ForgetFails   Forget fails, and the pairing stays.                    *)
(*   ForgetDone    the pairing is gone, and the pairing screen shows.      *)
(*                                                                         *)
(* The privacy page says the app sends only from the screens of a real     *)
(* pairing. Once Forget starts, no confirmation makes an event, also when  *)
(* Forget later fails. Usage data is on (Share) throughout.                *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "always" tracks every confirmation. "paired" tracks while the pairing stays.

ASSUME Mutant \in {"none", "always", "paired"}

MaxSends == 2

VARIABLES
  waiting,   \* sends whose answer has not landed
  paired,    \* the device holds the pairing
  closing,   \* a Forget started, and it has not failed
  events,    \* message_sent events tracked
  late       \* an event was tracked while a Forget ran or after it ended

vars == <<waiting, paired, closing, events, late>>

Init == waiting = 0 /\ paired = TRUE /\ closing = FALSE /\ events = 0 /\ late = FALSE

\* Whether a confirmation that lands now makes an event.
Tracks ==
  CASE Mutant = "none" -> ~closing
    [] Mutant = "paired" -> paired
    [] Mutant = "always" -> TRUE

Send ==
  /\ paired /\ ~closing /\ waiting + events < MaxSends
  /\ waiting' = waiting + 1
  /\ UNCHANGED <<paired, closing, events, late>>

\* `#sent` runs only while no Forget runs or ran.
Confirm ==
  /\ waiting > 0
  /\ waiting' = waiting - 1
  /\ IF Tracks
       THEN /\ events' = events + 1
            /\ late' = (late \/ closing \/ ~paired)
       ELSE UNCHANGED <<events, late>>
  /\ UNCHANGED <<paired, closing>>

StartForget == paired /\ ~closing /\ closing' = TRUE /\ UNCHANGED <<waiting, paired, events, late>>

ForgetFails == paired /\ closing /\ closing' = FALSE /\ UNCHANGED <<waiting, paired, events, late>>

\* `#closing` stays set once Forget worked.
ForgetDone == paired /\ closing /\ paired' = FALSE /\ UNCHANGED <<waiting, closing, events, late>>

Next == Send \/ Confirm \/ StartForget \/ ForgetFails \/ ForgetDone

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ waiting \in 0..MaxSends
  /\ paired \in BOOLEAN
  /\ closing \in BOOLEAN
  /\ events \in 0..MaxSends
  /\ late \in BOOLEAN

\* No event once Forget starts, whether it then works or fails.
NoEventOnceForgetStarts == ~late
=============================================================================
