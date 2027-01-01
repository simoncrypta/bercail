------------------------- MODULE LandParent -------------------------
(* bercail-w9kd on b3565572d: src/landCard.ts, shep/pi/question-target.ts
   and questions.ts. One direct card, picked to ship; only the stack proof
   can change. Model the worker's land-check at each effect, not Git, CI,
   trails, or changes between a check and the effect it guards. *)
CONSTANT Bug
VARIABLES phase, proof
vars == <<phase, proof>>
Init == phase = "Start" /\ proof = "same"

Ask == phase = "Start" /\ phase' = "Picked" /\ UNCHANGED proof
OldCard == phase = "Start" /\ phase' = "Picked" /\ proof' = "missing"
Claim == phase = "Picked" /\ phase' = "Claimed" /\ UNCHANGED proof
Gates == {"Claimed", "Committed", "CI"}
Drift == /\ phase \in Gates /\ proof = "same"
         /\ proof' = "changed" /\ UNCHANGED phase
Check(next) == IF proof = "same" \/ proof = Bug THEN next ELSE "Stopped"
Commit == phase = "Claimed" /\ phase' = Check("Committed") /\ UNCHANGED proof
PushCI == phase = "Committed" /\ phase' = Check("CI") /\ UNCHANGED proof
PushTrunk == phase = "CI" /\ phase' = Check("Landed") /\ UNCHANGED proof
Ended == phase \in {"Stopped", "Landed"} /\ UNCHANGED vars
Next == Ask \/ OldCard \/ Claim \/ Drift \/ Commit \/ PushCI \/ PushTrunk \/ Ended
Spec == Init /\ [][Next]_vars

\* A claim cannot authorize a commit or either push without the same pinned proof.
FreshOnly == [][(phase \in Gates /\ proof # "same") => phase' = "Stopped"]_vars
======================================================================
