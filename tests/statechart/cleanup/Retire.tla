------------------------------ MODULE Retire ------------------------------
(* src/cleanup.ts retire, 504cb59f9dfb + Q2771. Landed tip, successful ref
   transactions. Each ownership read can see a different snapshot. *)
EXTENDS Naturals
CONSTANT Bug
VARIABLES phase, retries, deletes
vars == <<phase, retries, deletes>>
Init == phase = "Before" /\ retries = 0 /\ deletes = 0
Reading == phase \in {"Before", "After"}
Stop == /\ phase' = IF phase = "Before" THEN "Kept" ELSE "Restored"
        /\ retries' = 0 /\ UNCHANGED deletes
Occupied == Reading /\ Stop
Free == /\ Reading /\ retries' = 0
        /\ phase' = IF phase = "Before" THEN "After" ELSE "Deleted"
        /\ deletes' = IF phase = "Before" THEN deletes + 1 ELSE deletes
Unclear == /\ Reading
           /\ IF retries = 2 THEN IF Bug = "ignore" THEN phase' = "Lost" /\ UNCHANGED <<retries, deletes>> ELSE Stop
              ELSE /\ UNCHANGED phase /\ retries' = retries + 1
                   /\ deletes' = IF Bug = "repeat" /\ phase = "After" THEN deletes + 1 ELSE deletes
Ended == ~Reading /\ UNCHANGED vars
Spec == Init /\ [][Occupied \/ Free \/ Unclear \/ Ended]_vars
\* Never repeat deletion. Retry only the read, at most twice.
Bounded == deletes <= 1 /\ retries <= 2
\* Three inconclusive reads protect the branch, even after deletion.
Protect == [][(Unclear /\ retries = 2) => phase' \in {"Kept", "Restored"}]_vars
=============================================================================
