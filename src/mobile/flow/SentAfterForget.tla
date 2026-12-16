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
(* pairing. Usage data is on (Share) throughout.                           *)
(***************************************************************************)
EXTENDS Naturals

CONSTANT Mutant   \* "none" is the code. "always" tracks every confirmation, Forget or not.

ASSUME Mutant \in {"none", "always"}

MaxSends == 2

VARIABLES
  waiting,   \* sends whose answer has not landed
  paired,    \* the device holds the pairing
  closing,   \* a Forget started, and it has not failed
  events,    \* message_sent events tracked
  unpaired   \* an event was tracked once Forget ended

vars == <<waiting, paired, closing, events, unpaired>>

Init == waiting = 0 /\ paired = TRUE /\ closing = FALSE /\ events = 0 /\ unpaired = FALSE

Send ==
  /\ paired /\ ~closing /\ waiting + events < MaxSends
  /\ waiting' = waiting + 1
  /\ UNCHANGED <<paired, closing, events, unpaired>>

\* `#sent` runs only while no Forget runs or ran.
Confirm ==
  /\ waiting > 0
  /\ waiting' = waiting - 1
  /\ IF ~closing \/ Mutant = "always"
       THEN /\ events' = events + 1
            /\ unpaired' = (unpaired \/ ~paired)
       ELSE UNCHANGED <<events, unpaired>>
  /\ UNCHANGED <<paired, closing>>

StartForget == paired /\ ~closing /\ closing' = TRUE /\ UNCHANGED <<waiting, paired, events, unpaired>>

ForgetFails == paired /\ closing /\ closing' = FALSE /\ UNCHANGED <<waiting, paired, events, unpaired>>

\* `#closing` stays set once Forget worked.
ForgetDone == paired /\ closing /\ paired' = FALSE /\ UNCHANGED <<waiting, closing, events, unpaired>>

Next == Send \/ Confirm \/ StartForget \/ ForgetFails \/ ForgetDone

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ waiting \in 0..MaxSends
  /\ paired \in BOOLEAN
  /\ closing \in BOOLEAN
  /\ events \in 0..MaxSends
  /\ unpaired \in BOOLEAN

\* No event once the pairing is gone.
NoEventUnpaired == ~unpaired

\* At most one event for each message the computer took.
OneEventEach == events <= MaxSends
=============================================================================
