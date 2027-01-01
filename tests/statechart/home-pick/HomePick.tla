---- MODULE HomePick ----
\* Answering on Home's cards (bercail-ldsvl.22), at 583c82faf:
\* shep/pi/questions.ts answer/settle/expire/withdraw, shep/pi/discuss.ts
\* pick/settle, bercail/mods/bercail-shep/main.js record/loadDecisions, and Shep's rules
\* for a pick, a default, an OK and a Reverse in shep/SHEP.md (Questions).
\* One question and the question Shep asks after it, seen from Home in each window.
\* pick is what the Answer button would send (0 without a deadline, else the recommendation).
\* It isn't an Enter selection. Store and the subsequent redraw are separate here.
\* Leaves out: Ask again's message, Discuss, a lost reply's words, key repeat, scrolling, several
\* cards, a Reverse that names another choice, Shep's crashes, and guard and land workers.
EXTENDS Naturals
CONSTANTS W, MaxRev, Hard, OneClick, CarryPick, NoRevCheck, NoLastCheck, AgainOnOK, HideUndo, Silent, KeepPick
VARIABLES
  rev, st, live, asked,          \* the ledger's current revision, its state, and the targets
  took,                          \* the choice on record for each revision, 0 for none
  acts, used, owed, to, shep,      \* Shep's acts per revision, the target each used, an undo Shep owes, the choice an Undo named, Shep mid-act
  seen, sees, on, pick, sent, say,          \* per window: the card as drawn, chosen, picked, in flight, told
  pressed, touched, lost, hid               \* ghosts: what the person really did, a refusal unsaid, a card hidden early
vars == <<rev, st, live, asked, took, acts, used, owed, to, shep, seen, sees, on, pick, sent, say, pressed, touched, lost, hid>>
ledger == <<rev, st, live, asked, took, acts, used, owed, to, shep>>
window == <<seen, sees, on, pick, sent, say, pressed, touched, lost, hid>>
Revs == 1..MaxRev
None == [kind |-> "none", rev |-> 0, ch |-> 0, fresh |-> FALSE]
Start == IF Hard THEN 0 ELSE 1
OnHome == {"pending", "defaulted", "reversed"}
Init ==
  /\ rev = 1 /\ st = "pending" /\ live = 0
  /\ asked = [r \in Revs |-> 0] /\ took = [r \in Revs |-> 0]
  /\ acts = [r \in Revs |-> 0] /\ used = [r \in Revs |-> 9] /\ owed = FALSE /\ to = 0 /\ shep = "idle"
  /\ seen = [w \in W |-> 1] /\ sees = [w \in W |-> "pending"] /\ on = [w \in W |-> FALSE]
  /\ pick = [w \in W |-> Start] /\ sent = [w \in W |-> None] /\ say = [w \in W |-> "none"]
  /\ pressed = {} /\ touched = [w \in W |-> 0] /\ lost = [w \in W |-> FALSE] /\ hid = FALSE

\* What a card says: a pending or defaulted one whose target moved is stale.
Shown == IF st \in {"pending", "defaulted"} /\ live # asked[rev] THEN "stale" ELSE st
\* Home redraws from the ledger. A card it no longer shows, or one with a new revision,
\* takes the chosen card and the pick with it. A new status takes the pick.
Draw(w) ==
  LET shows == st \in OnHome /\ ~(HideUndo /\ st = "reversed")
      r == IF shows THEN rev ELSE 0
  IN /\ <<seen[w], sees[w]>> # <<r, IF shows THEN Shown ELSE "gone">>
     /\ seen' = [seen EXCEPT ![w] = r]
     /\ sees' = [sees EXCEPT ![w] = IF shows THEN Shown ELSE "gone"]
     /\ on' = [on EXCEPT ![w] = IF r = seen[w] \/ CarryPick THEN @ ELSE FALSE]
     /\ pick' = [pick EXCEPT ![w] = IF CarryPick \/ (KeepPick /\ r = seen[w]) THEN @ ELSE Start]
     /\ hid' = (hid \/ (st = "reversed" /\ ~shows))
     /\ UNCHANGED <<ledger, sent, say, pressed, touched, lost>>
Choose(w) ==
  /\ ~on[w] /\ seen[w] # 0 /\ on' = [on EXCEPT ![w] = TRUE]
  /\ say' = [say EXCEPT ![w] = "none"] /\ lost' = [lost EXCEPT ![w] = FALSE]
  /\ UNCHANGED <<ledger, seen, sees, pick, sent, pressed, touched, hid>>
Pick(w, c) ==
  /\ on[w] /\ sees[w] = "pending" /\ sent[w] = None /\ (pick[w] # c \/ touched[w] # seen[w])
  /\ pick' = [pick EXCEPT ![w] = c] /\ touched' = [touched EXCEPT ![w] = seen[w]]
  /\ sent' = IF OneClick THEN [sent EXCEPT ![w] = [kind |-> "answer", rev |-> seen[w], ch |-> c, fresh |-> FALSE]] ELSE sent
  /\ UNCHANGED <<ledger, seen, sees, on, say, pressed, lost, hid>>
\* Esc, n, another card or another view: the pick goes, nothing is answered or withdrawn.
Leave(w) ==
  /\ on[w] /\ on' = [on EXCEPT ![w] = FALSE] /\ pick' = [pick EXCEPT ![w] = Start]
  /\ UNCHANGED <<ledger, seen, sees, sent, say, pressed, touched, lost, hid>>
\* Answer, OK, Undo, or Close in Decisions (any state, undoing too): it carries the revision and choice this window drew.
Press(w, kind) ==
  /\ on[w] /\ sent[w] = None
  /\ \/ kind = "answer" /\ sees[w] = "pending" /\ pick[w] # 0
     \/ kind \in {"ok", "undo"} /\ sees[w] = "defaulted"
     \/ kind = "close" /\ sees[w] # "gone"
  /\ sent' = [sent EXCEPT ![w] = [kind |-> kind, rev |-> seen[w], ch |-> CASE kind = "answer" -> pick[w] [] kind = "undo" /\ KeepPick /\ pick[w] = 2 -> 2 [] OTHER -> 0,
                                    fresh |-> kind = "close"]]
  /\ pressed' = pressed \cup {<<kind, seen[w], IF kind = "answer" THEN pick[w] ELSE 1>>}
  /\ say' = [say EXCEPT ![w] = "none"] /\ lost' = [lost EXCEPT ![w] = FALSE]
  /\ UNCHANGED <<ledger, seen, sees, on, pick, touched, hid>>
\* discuss.ts reads the live check outside the ledger's lock, then the ledger decides.
Check(w) ==
  /\ sent[w] # None /\ ~sent[w].fresh /\ live = asked[sent[w].rev]
  /\ sent' = [sent EXCEPT ![w].fresh = TRUE]
  /\ UNCHANGED <<ledger, seen, sees, on, pick, say, pressed, touched, lost, hid>>
Takes(w) ==
  /\ sent[w].fresh
  /\ sent[w].rev = rev \/ NoRevCheck
  /\ CASE sent[w].kind = "answer" -> st = "pending"
       [] sent[w].kind = "close" -> st \in {"pending", "defaulted", "reversed"}
       [] OTHER -> st = "defaulted"
Store(w) ==
  /\ sent[w].fresh /\ Takes(w)
  /\ st' = CASE sent[w].kind = "answer" -> "answered" [] sent[w].kind = "ok" -> "ok" [] sent[w].kind = "close" -> "closed" [] OTHER -> "reversed"
  /\ took' = IF sent[w].kind = "answer" THEN [took EXCEPT ![rev] = sent[w].ch] ELSE took
  /\ acts' = IF AgainOnOK /\ sent[w].kind = "ok" /\ acts[rev] = 1 THEN [acts EXCEPT ![rev] = 2] ELSE acts
  /\ owed' = (owed \/ (sent[w].kind = "undo" /\ (acts[rev] > 0 \/ shep = "going")))
  /\ to' = IF sent[w].kind = "undo" THEN sent[w].ch ELSE to
  /\ sent' = [sent EXCEPT ![w] = None] /\ say' = [say EXCEPT ![w] = "recorded"]
  /\ UNCHANGED <<rev, live, asked, used, shep, seen, sees, on, pick, pressed, touched, lost, hid>>
Refuse(w) ==
  /\ sent[w] # None
  /\ \/ sent[w].fresh /\ ~Takes(w)
     \/ ~sent[w].fresh /\ live # asked[sent[w].rev]
  /\ sent' = [sent EXCEPT ![w] = None]
  /\ say' = [say EXCEPT ![w] = IF Silent THEN "none" ELSE "refused"]
  /\ lost' = [lost EXCEPT ![w] = TRUE]
  /\ UNCHANGED <<ledger, seen, sees, on, pick, pressed, touched, hid>>

\* Everything that happens without the person.
Move == /\ live = 0 /\ live' = 1
        /\ UNCHANGED <<rev, st, asked, took, acts, used, owed, to, shep, window>>
Ask(r) == /\ rev' = r /\ st' = "pending" /\ asked' = [asked EXCEPT ![r] = live]
Revise == /\ st = "pending" /\ rev < MaxRev /\ Ask(rev + 1)
          /\ UNCHANGED <<live, took, acts, used, owed, to, shep, window>>
Default == /\ st = "pending" /\ ~Hard /\ live = asked[rev]
           /\ st' = "defaulted" /\ took' = [took EXCEPT ![rev] = 1]
           /\ UNCHANGED <<rev, live, asked, acts, used, owed, to, shep, window>>
\* Shep checks the revision, then acts once on what the check read.
Go == /\ shep = "idle" /\ st \in {"answered", "defaulted", "ok"} /\ acts[rev] = 0
      /\ live = asked[rev] \/ NoLastCheck
      /\ shep' = "going" /\ used' = [used EXCEPT ![rev] = live]
      /\ UNCHANGED <<rev, st, live, asked, took, acts, owed, to, window>>
Act == /\ shep = "going" /\ shep' = "idle" /\ acts' = [acts EXCEPT ![rev] = @ + 1]
       /\ UNCHANGED <<rev, st, live, asked, took, used, owed, to, window>>
Undo == /\ owed /\ shep = "idle" /\ owed' = FALSE
        /\ UNCHANGED <<rev, st, live, asked, took, acts, used, to, shep, window>>
\* Only once it owes no undo does Shep take the card off, then ask afresh.
Withdraw == /\ shep = "idle" /\ ~owed /\ st' = "withdrawn"
            /\ (st = "reversed" \/ (st = "defaulted" /\ live # asked[rev]))
            /\ UNCHANGED <<rev, live, asked, took, acts, used, owed, to, shep, window>>
AskAgain == /\ st \in {"withdrawn", "closed"} /\ shep = "idle" /\ ~owed /\ rev < MaxRev /\ Ask(rev + 1)
            /\ UNCHANGED <<live, took, acts, used, owed, to, shep, window>>
Rest == /\ st \in {"answered", "ok", "withdrawn", "closed"} /\ shep = "idle" /\ UNCHANGED vars
DrawAny == \E w \in W : Draw(w)
ChooseAny == \E w \in W : Choose(w)
PickAny == \E w \in W, c \in 1..2 : Pick(w, c)
LeaveAny == \E w \in W : Leave(w)
Answer == \E w \in W : Press(w, "answer")
OK == \E w \in W : Press(w, "ok")
UndoPress == \E w \in W : Press(w, "undo")
ClosePress == \E w \in W : Press(w, "close")
CheckAny == \E w \in W : Check(w)
StoreAny == \E w \in W : Store(w)
RefuseAny == \E w \in W : Refuse(w)
Next == DrawAny \/ ChooseAny \/ PickAny \/ LeaveAny \/ Answer \/ OK \/ UndoPress \/ ClosePress \/ CheckAny \/ StoreAny \/ RefuseAny
        \/ Move \/ Revise \/ Default \/ Go \/ Act \/ Undo \/ Withdraw \/ AskAgain \/ Rest

\* Replay: one click, then Enter (possibly overtaken) or the deadline. Both
\* windows submit before either gets its reply. Leave Shep's work to Next.
Highlight == st = "pending" /\ rev = 1 /\ Choose("a")
Click == st = "pending" /\ Pick("a", 2)
Send == touched["a"] = 1 /\ say["a"] = "none" /\ st = "pending" /\ Press("a", "answer")
Timeout == rev = 1 /\ touched["a"] = 1 /\ sent["a"] = None /\ Default
Refresh == st = "defaulted" /\ DrawAny
Other == sees["a"] = "defaulted" /\ sees["b"] = "defaulted" /\ Choose("b")
Reverse == on["b"] /\ st = "defaulted" /\ Press("a", "undo")
Adopt == sent["a"].kind = "undo" /\ st = "defaulted" /\ Press("b", "ok")
Verify == (sent["a"].kind = "answer" \/ sent["b"].kind = "ok") /\ CheckAny
Replace == sent["a"].fresh /\ Revise
Changed == sent["a"].kind = "answer" /\ ~sent["a"].fresh /\ Move
Save == (sent["a"].kind = "answer" \/ (sent["a"].fresh /\ sent["b"].fresh)) /\ StoreAny
Remove == sees["a"] = "reversed" /\ say["b"] = "refused" /\ Withdraw
ReadBack == say["a"] # "none" /\ sent["b"] = None /\ Draw("a")
End == (sees["a"] = "gone" \/ sees["a"] = "stale" \/ seen["a"] = 2) /\ UNCHANGED vars
Replay == Highlight \/ Click \/ Send \/ Timeout \/ Refresh \/ Other \/ Reverse \/ Adopt \/ Verify
          \/ Replace \/ Changed \/ Save \/ RefuseAny \/ Remove \/ ReadBack \/ End

\* Choosing a card or a choice never answers: what is on record, the person pressed or the clock took.
OnlyPressed == (st = "answered" => <<"answer", rev, took[rev]>> \in pressed)
            /\ (st = "ok" => <<"ok", rev, 1>> \in pressed) /\ (st = "reversed" => <<"undo", rev, 1>> \in pressed)
\* A hard-to-undo card starts with nothing selected, a new revision of it too.
NothingSelected == Hard => \A w \in W : pick[w] # 0 => touched[w] = seen[w]
\* Whatever the order, and from two windows, Shep acts at most once on a revision.
OneAct == \A r \in Revs : acts[r] <= 1
\* Shep acts only on the target the card showed, never on one that changed since.
AskedTarget == \A r \in Revs : used[r] \in {9, asked[r]}
\* An answer that is refused says so until the person moves on.
Told == \A w \in W : lost[w] => say[w] = "refused"
\* An undone default stays on Home until Shep has undone what it did, unless the
\* person closes it in Decisions. Either way Shep asks again only once it is undone.
KeptUntilUndone == ~hid /\ (st \in {"withdrawn", "pending"} => ~owed)
\* Home's Undo never switches to a choice selected before the clock ran out.
UndoNamesNone == to = 0
====
