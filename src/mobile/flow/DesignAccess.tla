---------------------------- MODULE DesignAccess ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES closing, start, notice, forgotten, reports
vars == <<closing, start, notice, forgotten, reports>>

Init == /\ closing = FALSE /\ start = "sending"
        /\ notice = "none" /\ forgotten = FALSE /\ reports = 0

Forget == /\ ~closing /\ closing' = TRUE
          /\ UNCHANGED <<start, notice, forgotten, reports>>

Accepted == /\ start = "sending" /\ start' = "accepted"
            /\ reports' = IF closing THEN reports ELSE reports + 1
            /\ notice' = IF forgotten THEN "none" ELSE IF ~closing THEN "reported"
                          ELSE IF Mutant = "drop" THEN "none" ELSE "held"
            /\ UNCHANGED <<closing, forgotten>>

FinishForget(ok) ==
  /\ closing /\ ~forgotten /\ forgotten' = ok /\ closing' = ok
  /\ reports' = IF ~ok /\ notice = "held" THEN reports + 1 ELSE reports
  /\ notice' = IF ~ok /\ notice = "held" /\ Mutant = "twice" THEN "held"
               ELSE IF ok /\ (notice # "held" \/ Mutant # "retain") THEN "none"
               ELSE IF notice = "held" THEN "reported" ELSE notice
  /\ UNCHANGED start

Next == Forget \/ Accepted \/ (\E ok \in BOOLEAN : FinishForget(ok))
Spec == Init /\ [][Next]_vars
ReportedIfPaired == (start = "accepted" /\ ~closing) => notice = "reported" /\ reports = 1
AtMostOnce == reports <= 1
NothingAfterForget == forgotten => notice = "none"
=============================================================================
