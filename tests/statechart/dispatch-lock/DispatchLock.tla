-------------------------- MODULE DispatchLock --------------------------
(* src/dispatch/{dispatch,create,retry}.ts on b3565572d + gr46b. One creation,
   one surviving writer, one contender. Stable desk or missing proof. No adoption. *)
EXTENDS Naturals
CONSTANT Bug
VARIABLES phase, status, launches, queued, marker, writers
vars == <<phase,status,launches,queued,marker,writers>>
Init == /\ phase = "Free" /\ status = "none" /\ launches = 0
        /\ queued = 0 /\ marker = FALSE /\ writers = 0
Cut == /\ phase = "Free" /\ phase' = "Writer survives"
       /\ launches' = 1 /\ marker' = TRUE /\ writers' = 1 /\ UNCHANGED queued
Spawn == Cut /\ status' = "creating"
Save == Cut /\ status' = "started"
Compete == /\ phase = "Writer survives" /\ phase' = "Contender refused"
           /\ writers' = (IF Bug = "steal" THEN 2 ELSE 1)
           /\ UNCHANGED <<status,launches,queued,marker>>
Exit == /\ phase = "Contender refused" /\ phase' = "Recoverable" /\ writers' = 0
        /\ UNCHANGED <<status,launches,queued,marker>>
Retry == /\ phase = "Recoverable" /\ phase' = "Queued" /\ marker' = FALSE /\ status' = "started"
         /\ launches' = (IF Bug = "replace" THEN 2 ELSE 1)
         /\ queued' = (IF Bug = "stuck" THEN 0 ELSE 1) /\ UNCHANGED writers
Unclear == /\ phase = "Recoverable" /\ phase' = "Inspect" /\ marker' = FALSE
           /\ queued' = (IF Bug = "guess" THEN 1 ELSE 0) /\ UNCHANGED <<writers,status,launches>>
Again == /\ phase = "Queued" /\ phase' = "Delivered once"
         /\ queued' = (IF Bug = "repeat" THEN queued + 1 ELSE queued)
         /\ UNCHANGED <<writers,status,marker,launches>>
Ended == phase \in {"Inspect", "Delivered once"} /\ UNCHANGED vars
Next == Spawn \/ Save \/ Compete \/ Exit \/ Retry \/ Unclear \/ Again \/ Ended
Spec == Init /\ [][Next]_vars
\* A surviving writer bars another dispatch.
Exclusive == writers <= 1 /\ (writers > 0 => marker)
\* Never replace the desk or queue a second copy.
Once == launches <= 1 /\ queued <= 1
\* A verified retry settles the request. Missing proof delivers nothing.
Recovered == phase \in {"Queued", "Delivered once"} => queued = 1 /\ ~marker
NoGuess == phase = "Inspect" => queued = 0 /\ ~marker
===========================================================================
