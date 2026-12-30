---------------------------- MODULE DesignAccess ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES supported, closing, sheet, check, pending, ready, start, notice, forgotten, reports
vars == <<supported, closing, sheet, check, pending, ready, start, notice, forgotten, reports>>

\* Either the old or the new connection can support Start.
Init == /\ supported \in {1, 2}
        /\ closing = FALSE /\ sheet = FALSE /\ check = 0
        /\ pending = {} /\ ready = FALSE
        /\ start = "idle" /\ notice = "none" /\ forgotten = FALSE /\ reports = 0

\* Opening the sheet or reconnecting invalidates an earlier capability check.
Check == /\ check < 2 /\ (~closing \/ Mutant = "forget")
         /\ sheet' = TRUE /\ check' = check + 1
         /\ pending' = pending \cup {check + 1} /\ ready' = FALSE
         /\ UNCHANGED closing

Close == /\ sheet /\ sheet' = FALSE /\ ready' = FALSE
         /\ UNCHANGED <<closing, check, pending>>

Forget == /\ ~sheet /\ ~closing /\ closing' = TRUE
          /\ UNCHANGED <<sheet, check, pending, ready>>

Answer(n) == /\ n \in pending /\ pending' = pending \ {n}
             /\ ready' = IF sheet /\ (n = check \/ Mutant = "late"
                                      \/ (Mutant = "lateRefusal" /\ n # supported))
                         THEN n = supported ELSE ready
             /\ UNCHANGED <<sheet, closing, check>>

Send == /\ ready /\ start = "idle" /\ start' = "sending"
        /\ UNCHANGED <<closing, sheet, check, pending, ready, notice, forgotten, reports>>

Accepted == /\ start = "sending" /\ start' = "accepted"
            /\ reports' = IF ~closing \/ (forgotten /\ Mutant = "postForget") THEN reports + 1 ELSE reports
            /\ notice' = IF forgotten THEN "none" ELSE IF ~closing THEN "reported"
                          ELSE IF Mutant = "drop" THEN "none" ELSE "held"
            /\ UNCHANGED <<closing, sheet, check, pending, ready, forgotten>>

FinishForget(ok) ==
  /\ closing /\ ~forgotten /\ forgotten' = ok /\ closing' = ok
  /\ reports' = IF ~ok /\ notice = "held" THEN reports + 1 ELSE reports
  /\ notice' = IF ~ok /\ notice = "held" /\ Mutant = "twice" THEN "held"
               ELSE IF ok /\ (notice # "held" \/ Mutant # "retain") THEN "none"
               ELSE IF notice = "held" THEN "reported" ELSE notice
  /\ UNCHANGED <<sheet, check, pending, ready, start>>

Next == /\ UNCHANGED supported
        /\ \/ /\ (Check \/ Close \/ Forget \/ (\E n \in pending : Answer(n)))
              /\ UNCHANGED <<start, notice, forgotten, reports>>
           \/ Send \/ Accepted \/ (\E ok \in BOOLEAN : FinishForget(ok))
Spec == Init /\ [][Next]_vars
NoOpenDuringForget == closing => ~sheet
CurrentPermission == ready = (sheet /\ check = supported /\ check \notin pending)
ReportedIfPaired == (start = "accepted" /\ ~closing) => notice = "reported" /\ reports = 1
AtMostOnce == reports <= 1
NothingAfterForget == forgotten => notice = "none"
NoLateReport == [][forgotten' => UNCHANGED reports]_vars
=============================================================================
