---- MODULE TodoAdd ----
\* Proposed change to src/todoAdd.ts, src/todoBackends.ts at 36223404e.
\* One request through a successful ledger append and cleanup, or a stop.
\* Excludes power loss, human intervention, new requests after success,
\* transport-level retries within Fizzy, and how arguments become a key.
EXTENDS Naturals
CONSTANT DropOnStop
VARIABLES phase, marker, cards, recorded, warned
vars == <<phase, marker, cards, recorded, warned>>
Init == /\ phase = "Ready" /\ marker = FALSE /\ cards = 0 /\ recorded = FALSE /\ warned = FALSE
Claim == /\ phase = "Ready" /\ ~marker
         /\ phase' = "Reserved" /\ marker' = TRUE
         /\ UNCHANGED <<cards, recorded, warned>>
Refuse == /\ phase = "Reserved" /\ phase' = "Ready" /\ marker' = FALSE
          /\ UNCHANGED <<cards, recorded, warned>>
Create == /\ phase = "Reserved" /\ phase' = "Created"
          /\ cards' = cards + 1 /\ UNCHANGED <<marker, recorded, warned>>
Stop == /\ phase \in {"Reserved", "Created"} /\ phase' = "Unclear"
        /\ marker' = IF DropOnStop THEN FALSE ELSE marker
        /\ UNCHANGED <<cards, recorded, warned>>
Record == /\ phase = "Created" /\ phase' = "Recorded" /\ recorded' = TRUE
          /\ UNCHANGED <<marker, cards, warned>>
Finish == /\ phase = "Recorded" /\ phase' = "Done" /\ marker' = FALSE
          /\ UNCHANGED <<cards, recorded, warned>>
Retry == /\ phase = "Unclear" /\ phase' = "Stopped"
         /\ warned' = marker /\ cards' = IF marker THEN cards ELSE cards + 1
         /\ UNCHANGED <<marker, recorded>>
Recover == /\ phase = "Recorded" /\ marker
           /\ phase' = "Found" /\ warned' = recorded
           /\ UNCHANGED <<marker, cards, recorded>>
Busy == /\ phase \in {"Reserved", "Created"} /\ marker /\ UNCHANGED vars
End == /\ phase \in {"Stopped", "Done", "Found"} /\ UNCHANGED vars
Next == Claim \/ Refuse \/ Create \/ Stop \/ Record \/ Finish \/ Retry \/ Recover \/ Busy \/ End
\* Rerunning after a lost reply must not make another card.
OneCard == cards <= 1
\* Keep the marker on an unclear result, even if the call died before send.
Remember == phase \in {"Unclear", "Created"} => marker
\* The same add stops with an explanation and leaves the attempt alone.
Explained == phase \in {"Stopped", "Found"} => warned /\ marker /\ (recorded = (phase = "Found"))
====
