--------------------------- MODULE DeskStart ---------------------------
(* ecbebe07d + nef7: config/worktrunk/herdr-layout.sh and the desk mod's
   main.js. One checkout, one space. Both callers have flock. Without
   it, both can start a desk (the unlocked case). Either can retry. Model
   successful publication at hc run, not an unobservable server-side
   request still in flight after the last lock holder exits. No quit or
   explicit replacement. The window can be stale throughout. *)
EXTENDS Naturals
CONSTANT Bug
VARIABLES handoff, mod, desks, guessed, stale
vars == <<handoff,mod,desks,guessed,stale>>
Free == handoff = "idle" /\ mod = "idle"
Init == Free /\ desks = 0 /\ guessed = FALSE /\ stale = FALSE
Take(who,other) == /\ who = "idle" /\ ~stale
                   /\ (other = "idle" \/ Bug = "unlocked")
                   /\ who' = "checking" /\ UNCHANGED <<other,desks,guessed,stale>>
Handoff == Take(handoff,mod)
Show == Take(mod,handoff)
Check(who,other) == /\ who = "checking" /\ desks = 0
                    /\ who' = "starting" /\ UNCHANGED <<other,desks,guessed,stale>>
Empty == Check(handoff,mod) \/ Check(mod,handoff)
Release(who,other) == who' = "idle" /\ UNCHANGED other
EndCheck == (handoff = "checking" /\ Release(handoff,mod)) \/
            (mod = "checking" /\ Release(mod,handoff))
EndRun == (handoff = "starting" /\ Release(handoff,mod)) \/
          (mod = "starting" /\ Release(mod,handoff))
Keep == EndCheck /\ desks > 0 /\ UNCHANGED <<desks,guessed,stale>>
Unknown == /\ EndCheck /\ guessed' = (Bug = "guess") /\ UNCHANGED stale
           /\ desks' = (IF Bug = "guess" /\ desks = 0 THEN 1 ELSE desks)
Died == (EndCheck \/ EndRun) /\ stale' = (Bug = "leak") /\ UNCHANGED <<desks,guessed>>
Failed == EndRun /\ UNCHANGED <<desks,guessed,stale>>
Started == EndRun /\ desks' = desks + 1 /\ UNCHANGED <<guessed,stale>>
Next == Handoff \/ Show \/ Empty \/ Keep \/ Unknown \/ Died \/ Failed \/ Started
Spec == Init /\ [][Next]_vars
\* Only one caller owns the checkout during lookup and launch.
Exclusive == handoff = "idle" \/ mod = "idle"
\* The first live desk stays the only one.
Once == desks <= 1
\* Unknown ownership never authorizes a launch.
NoGuess == ~guessed
\* After the last holder exits another attempt can take the lock.
Retryable == Free => ~stale
========================================================================
