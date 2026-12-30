---------------------------- MODULE DesignPreview ----------------------------
EXTENDS Naturals
CONSTANT Mutant
VARIABLES supported, connection, checking, allowed, loading, shown, removed, cached
vars == <<supported, connection, checking, allowed, loading, shown, removed, cached>>

\* The same project appears on both connections. Either, both or neither can offer previews.
Init == /\ supported \in SUBSET {1, 2}
        /\ connection = 1 /\ checking = {1} /\ allowed = 0
        /\ loading = {} /\ shown = 0 /\ removed = FALSE /\ cached = 0

Reconnect == /\ connection = 1 /\ connection' = 2 /\ checking' = checking \cup {2}
             /\ cached' = IF Mutant = "reuse" THEN cached ELSE 0
             /\ allowed' = 0 /\ shown' = 0 /\ UNCHANGED loading

\* Visiting chat hides the shelf. Returning checks permission again.
Back == /\ shown # 0 /\ checking' = checking \cup {connection}
        /\ cached' = shown /\ shown' = 0 /\ allowed' = 0
        /\ UNCHANGED <<connection, loading>>

Reuse == /\ cached # 0 /\ allowed = connection /\ ~removed /\ shown' = cached
         /\ UNCHANGED <<connection, checking, allowed, loading, cached>>

Permission(n) ==
  /\ n \in checking /\ checking' = checking \ {n}
  /\ allowed' = IF n \in supported /\ (n = connection \/ Mutant = "permission")
                THEN connection ELSE allowed
  /\ UNCHANGED <<connection, loading, shown>>

Read == /\ ~removed /\ allowed = connection /\ loading' = loading \cup {connection}
        /\ UNCHANGED <<connection, checking, allowed, shown>>

Image(n) == /\ n \in loading /\ loading' = loading \ {n}
            /\ shown' = IF ~removed /\ (n = connection \/ Mutant = "image") THEN n ELSE shown
            /\ UNCHANGED <<connection, checking, allowed>>

\* A list refresh reports that the PNG is gone. The newest project file
\* did not change. A cached or in-flight answer may still arrive.
RefreshMissing ==
  /\ ~removed /\ removed' = TRUE
  /\ shown' = IF Mutant = "activityOnly" THEN shown ELSE 0
  /\ UNCHANGED <<connection, checking, allowed, loading, cached>>

Next == /\ UNCHANGED supported
        /\ (RefreshMissing \/ (UNCHANGED removed /\
             (Reconnect \/ Back \/ Reuse \/ (UNCHANGED cached /\
              (Read \/ (\E n \in 1..2 : Permission(n) \/ Image(n)))))))
Spec == Init /\ [][Next]_vars
AllowedRead == loading \subseteq supported
CurrentImage == shown = 0 \/ shown = connection
RemovedHidden == removed => shown = 0
=============================================================================
