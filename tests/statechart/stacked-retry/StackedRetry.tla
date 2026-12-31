------------------------- MODULE StackedRetry -------------------------
(* handoff-spawn, bercail-sxtl on 2ee12482a. One stacked task, a clean
   checkout holding the pin, a working backend and a single retry. Parent
   changes between attempts, not during them. No PRs, adoption or late desk. *)
EXTENDS Naturals
CONSTANT Bug
VARIABLES phase, writes, current, result
vars == <<phase, writes, current, result>>
Init == phase = "start" /\ writes = 0 /\ current = TRUE /\ result = "none"

Before == /\ phase = "start" /\ phase' = "retry"
          /\ UNCHANGED <<writes, current, result>>
After == /\ phase = "start" /\ phase' = "retry" /\ writes' = 1
         /\ UNCHANGED <<current, result>>
Move == /\ phase = "retry" /\ current /\ current' = FALSE
        /\ UNCHANGED <<phase, writes, result>>
Retry == /\ phase = "retry" /\ phase' = "done" /\ UNCHANGED current
         /\ LET link == (current \/ Bug = "stale") /\ Bug # "lost"
            IN /\ writes' = IF link /\ (writes = 0 \/ Bug = "twice") THEN writes + 1 ELSE writes
               /\ result' = IF link THEN "base" ELSE "warning"
Ended == phase = "done" /\ UNCHANGED vars
Next == Before \/ After \/ Move \/ Retry \/ Ended
Spec == Init /\ [][Next]_vars

\* A valid retry records the base and has a stack link.
Restored == phase = "done" /\ current => result = "base" /\ writes > 0
\* A first attempt's tracking is never repeated.
Once == writes <= 1
\* A stale parent gets a warning, no new link, even after a partial handoff.
Stale == phase = "done" /\ ~current => result = "warning"
NoStaleWrite == [][~current => UNCHANGED writes]_vars
=======================================================================
