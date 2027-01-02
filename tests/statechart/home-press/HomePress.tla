---- MODULE HomePress ----
\* Q2786@1, proposed input to home-pick, not the shipped Home at 32ca869266f9.
\* bercail/mods/bercail-shep/main.js homeDown/homeUp/homeAnswer, shep/pi/questions.ts
\* door and answer. Follow one choice (Allow on a guard). Changing choices
\* starts over on the new target. Next is a different eligible card.
\* Events stand for timing thresholds and frame changes, not pixel hit testing.
\* Leaves vetoes, defaults, concurrent windows and undo to their existing tests.
EXTENDS Naturals
CONSTANT Bug
VARIABLES card, phase, input, armed, fault, sends
vars == <<card, phase, input, armed, fault, sends>>
Init == /\ card \in {"marked", "plain", "guard", "downgraded", "unknown", "open"}
        /\ phase = "Ready" /\ input = "" /\ armed = FALSE /\ fault = "" /\ sends = 0

\* Plain planning picks have a two-way door too. A marked card can lose its door.
Marked == card \in {"marked", "downgraded", "unknown"}
TwoWay == card \in {"marked", "plain"}
Direct == (Marked \/ Bug = "doorOnly") /\ (TwoWay \/ Bug = "markOnly")
\* Only a separate click on the same button or Enter confirms. A number
\* names a choice, never a confirmation. A different target has no prior pick.
Begin(i, same) == /\ phase \in {"Ready", "Picked"} /\ card # "open"
                  /\ phase' = "Down" /\ input' = i
                  /\ armed' = (armed /\ same)
                  /\ UNCHANGED <<card, fault, sends>>
Click == Begin("click", TRUE)
Other == armed /\ Begin("click", FALSE)
Number == Begin("key", FALSE)
Confirm == armed /\ Begin("enter", TRUE)
Clear == /\ phase = "Picked" /\ phase' = "Ready" /\ armed' = FALSE /\ input' = ""
         /\ UNCHANGED <<card, fault, sends>>
Open == /\ phase = "Ready" /\ phase' = "Opened"
        /\ UNCHANGED <<card, input, armed, fault, sends>>
Arrow == /\ phase = "Ready" /\ card # "open"
         /\ phase' = "Picked" /\ armed' = TRUE /\ input' = "arrow"
         /\ sends' = IF Bug = "arrow" THEN 1 ELSE 0
         /\ UNCHANGED <<card, fault>>

\* Once invalidated, even restoring the old pixels before release cannot revive a press.
Interrupt(why) == /\ phase = "Down" /\ fault = "" /\ fault' = why
                  /\ UNCHANGED <<card, phase, input, armed, sends>>
Changed == Interrupt("changed")  \* selection, order, focus settling or live eligibility
Revised == Interrupt("revised")
Moved == Interrupt("moved")
Blur == Interrupt("blur")
Hidden == Interrupt("hidden")
Held == input # "click" /\ Interrupt("held")
Repeat == input # "click" /\ Interrupt("repeat")
Timed == card \in {"marked", "guard"}
Due == Timed /\ Interrupt("due")
Release ==
  LET valid == fault = "" \/ Bug = fault
      submit == valid /\ (Direct \/ armed)
  IN /\ phase = "Down"
     /\ phase' = IF ~valid THEN "Cancelled" ELSE IF submit THEN "Checking" ELSE "Picked"
     /\ sends' = IF submit THEN 1 ELSE 0
     /\ armed' = (armed \/ (valid /\ ~submit))
     /\ UNCHANGED <<card, input, fault>>

\* The store can overtake Home even after a clean release of Q1@1.
Resolve(why) == /\ phase = "Checking" /\ fault' = why
                /\ phase' = IF why = "" \/ Bug = why THEN "Recorded" ELSE "Refused"
                /\ UNCHANGED <<card, input, armed, sends>>
Save == Resolve("")
Replace == Resolve("revision")
Expire == Timed /\ Resolve("deadline")
Refuse == Resolve("refusal")  \* stale target
\* A merge can still be fresh but lose permission for a direct answer.
LoseDoor == card = "marked" /\ ~armed /\ Resolve("lostDoor")
Advance == /\ phase = "Recorded" /\ phase' = "Next"
           /\ UNCHANGED <<card, input, armed, fault, sends>>
\* Revision, expiry or another window can move the next card under a
\* gesture before Home sends anything. Even a first send would be wrong.
Displace == /\ phase \in {"Picked", "Cancelled"} /\ phase' = "Replaced"
            /\ armed' = FALSE /\ fault' = ""
            /\ UNCHANGED <<card, input, sends>>
\* A second event of the same gesture is never a deliberate confirmation.
Tail == /\ phase \in {"Picked", "Checking", "Refused", "Next", "Cancelled", "Replaced"}
        /\ input # "arrow"
        /\ sends' = IF sends < 2 /\ (Bug = "tail" \/ (Bug = "slide" /\ phase = "Next")
                                     \/ (Bug = "slip" /\ phase = "Replaced"))
                    THEN sends + 1 ELSE sends
        /\ UNCHANGED <<card, phase, input, armed, fault>>
DoubleClick == input = "click" /\ Tail
KeyRepeat == input # "click" /\ Tail
End == phase \in {"Next", "Replaced", "Refused", "Opened", "Cancelled"} /\ UNCHANGED vars

\* The first choice submits exactly on a marked, live two-way card. Otherwise
\* it only selects. Arrows, opening a review/land card and interrupted presses never send.
Intent == /\ (phase = "Checking" => (armed \/ card = "marked"))
          /\ (phase = "Picked" => (sends = 0 /\ (input = "arrow" \/ card # "marked")))
          /\ (card = "open" => sends = 0)
          /\ (phase = "Checking" => sends > 0)
\* No changed target, focus loss, hidden control, hold, repeat or expiry survives release.
Stable == fault \in {"changed", "revised", "moved", "blur", "hidden", "held", "repeat", "due"}
          => phase \in {"Down", "Cancelled"} /\ sends = 0
\* One gesture sends at most once, never on the card that slides into place.
Once == sends <= 1 /\ (phase \in {"Picked", "Cancelled", "Replaced"} => sends = 0)
\* A rejected request, including one superseded or late, is never shown as saved.
Told == fault \in {"revision", "deadline", "refusal", "lostDoor"} => phase = "Refused"

Race == Changed \/ Revised \/ Moved \/ Blur \/ Hidden \/ Held \/ Repeat \/ Due
Finish == Release \/ Save \/ Replace \/ Expire \/ Refuse \/ Advance \/ DoubleClick \/ KeyRepeat \/ End
\* No-action planning picks cannot lose their door. Keep their input cases
\* for Home and replay just the store outcomes until those controls exist.
Plans == Init /\ card \in {"marked", "plain"}
Replay == Click \/ Other \/ Number \/ Arrow \/ Confirm \/ Clear \/ Open \/ Race \/ Finish \/ Displace
Next == Replay \/ LoseDoor
====
