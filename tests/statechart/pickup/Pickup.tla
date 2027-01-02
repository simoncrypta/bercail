---------------------------- MODULE Pickup ----------------------------
(* bercail-yslab on ecbebe07d: sibling.ts and fallback.ts. One worktree
   and tree, two blocked episodes. Model the exclusive claim and delivery,
   not Pi, provider behavior or the lead's review of the finished report. *)
EXTENDS Naturals
CONSTANT Bug
VARIABLES tries, owner, note, phase
vars == <<tries, owner, note, phase>>
Init == tries = 0 /\ owner = 0 /\ note = 0 /\ phase = "Ready"
Claim == /\ phase = "Ready" /\ owner' \in {1, 2}
         /\ tries' = tries + 1 /\ phase' = "Claimed" /\ UNCHANGED note
Retry == /\ tries > 0 /\ tries' = IF Bug = "retry" THEN 2 ELSE tries
         /\ UNCHANGED <<owner, note, phase>>
\* No usable note is 0. A delayed or foreign note can belong to the other episode.
Deliver == /\ phase = "Claimed" /\ note' \in {0, 1, 2}
           /\ phase' = IF note' = owner \/ Bug = "mix" THEN "Pickup" ELSE "Fresh"
           /\ UNCHANGED <<owner, tries>>
Lost == phase = "Claimed" /\ phase' = "Stopped" /\ UNCHANGED <<owner, tries, note>>
Next == Claim \/ Deliver \/ Lost \/ Retry
Spec == Init /\ [][Next]_vars
OneTry == tries <= 1
SameEpisode == phase \in {"Pickup", "Fresh"} => ((phase = "Pickup") = (note = owner))
=======================================================================
