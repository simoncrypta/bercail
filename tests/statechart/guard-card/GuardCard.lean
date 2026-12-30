/-!
# The guard card, proved

GuardCard.tla's real configs as a Lean 4 proof: the same state, the same steps
(the planted bugs off), and its safety rules as theorems. TLC checks them for
`MaxFlips = 2`; here they hold for any number of flips, since `flip` has no
bound. Unlike TLC, allow repeated pending crashes too. Left out, past
what GuardCard.tla leaves out: the planted bugs (check.sh breaks each with
TLC), the stuttering `Ended` step, and `EveryWorkerEnds`, `NoCardLeftPending`,
`SweptIsTold` and `AllowIsTold`, which need fairness.

Run it with `check.sh`, which also checks the spec:
`statechart-bstack GuardCard.lean GuardCard.safe --out DIR`.
-/

namespace GuardCard

/-- A class reading, or what the card says: `none` before anyone read it. -/
inductive Cls where
  | none | defaults | waits
  deriving DecidableEq

inductive Status where
  | none | pending | answered | withdrawn | swept
  deriving DecidableEq

/-- The ledger's answer, and the person's pick (never `dflt`). -/
inductive Answer where
  | none | allow | deny | dflt
  deriving DecidableEq

inductive Pc where
  | guard | classify | create | waiting | deadline | claim | check | run | done | dead
  deriving DecidableEq

inductive Event where
  | none | ran | ranDefault | ranOptin | denied | expired | withdrawn | changed | orphaned
  | lost | twice
  deriving DecidableEq

structure State where
  optIn : Bool
  world : Cls
  flips : Nat
  moved : Bool
  recovered : Bool
  past : Bool
  said : Cls
  status : Status
  lost : Bool
  answer : Answer
  yours : Answer
  pc : Pc
  seen : Cls
  seenMoved : Bool
  atDeadline : Cls
  atLast : Cls
  atGuard : Cls
  raced : Bool
  watched : Bool
  claimed : Bool
  runs : Nat
  event : Event

def Init (s : State) : Prop :=
  s.world ≠ .none ∧ s.flips = 0 ∧ s.moved = false ∧ s.past = false ∧
  s.said = .none ∧ s.status = .none ∧ s.lost = false ∧ s.answer = .none ∧ s.yours = .none ∧
  s.pc = .guard ∧ s.atGuard = .none ∧ s.seen = .none ∧ s.seenMoved = false ∧
  s.atDeadline = .none ∧ s.atLast = .none ∧ s.raced = false ∧ s.watched = false ∧
  s.recovered = false ∧
  s.claimed = false ∧ s.runs = 0 ∧ s.event = .none

/-- The worker's two ways to end: its step and its guard event. -/
def State.stop (s : State) (e : Event) : State := { s with pc := .done, event := e }

def Defaults (s : State) : Prop :=
  s.said = .defaults ∧ s.seen = .defaults ∧ s.seenMoved = false ∧ s.watched = true

def Claimable (s : State) : Prop :=
  (s.answer = .allow ∧ s.yours = .allow) ∨ (s.answer = .dflt ∧ s.said = .defaults ∧ s.past = true)

/-- Each step of GuardCard.tla's `Next`, one constructor an action. -/
inductive Step : State → State → Prop where
  | tick (s) : s.past = false → Step s { s with past := true }
  | doze (s) : s.past = false → Step s { s with past := true, watched := false }
  | flip (s) : Step s { s with world := if s.world = .defaults then .waits else .defaults,
                               flips := s.flips + 1 }
  | lag (s) : s.past = true → s.watched = true → (s.pc = .waiting ∨ s.pc = .deadline) →
      Step s { s with watched := false }
  | move (s) : s.moved = false → Step s { s with moved := true }
  | youAllow (s) : s.status = .pending → (s.past = false ∨ s.said = .waits) → s.moved = false →
      Step s { s with status := .answered, answer := .allow, yours := .allow }
  | youDeny (s) : s.status = .pending →
      Step s { s with status := .answered, answer := .deny, yours := .deny }
  | youClose (s) : s.status = .pending → Step s { s with status := .withdrawn }
  | guardRuns (s) : s.pc = .guard → s.optIn = true → s.world = .defaults →
      Step s { s with atGuard := s.world, runs := s.runs + 1, pc := .done, event := .ranOptin }
  | guardCard (s) : s.pc = .guard → ¬(s.optIn = true ∧ s.world = .defaults) →
      Step s { s with atGuard := s.world, pc := .classify }
  | classify (s) : s.pc = .classify → Step s { s with said := s.world, pc := .create }
  | cardUp (s) : s.pc = .create → Step s { s with status := .pending, pc := .waiting }
  | watch (s) : s.pc = .waiting → s.status = .pending → s.past = false → s.watched = false →
      Step s { s with watched := true }
  | seesWithdrawn (s) : s.pc = .waiting → s.status = .withdrawn → Step s (s.stop .withdrawn)
  | seesDeny (s) : s.pc = .waiting → s.status = .answered → s.answer = .deny →
      Step s (s.stop .denied)
  | seesAllow (s) : s.pc = .waiting → s.status = .answered →
      (s.answer = .allow ∨ s.answer = .dflt) → Step s { s with pc := .claim }
  | seesMoved (s) : s.pc = .waiting → s.status = .pending → (s.past = false ∨ s.said = .waits) → s.moved = true →
      Step s ({ s with status := .withdrawn }.stop .changed)
  | seesDeadline (s) (read : Cls) : s.pc = .waiting → s.past = true → s.said = .defaults →
      (s.status = .pending ∨ (s.status = .answered ∧ s.raced = false)) → (read = s.world ∨ read = .waits) →
      Step s { s with raced := s.raced || decide (s.status ≠ .pending), pc := .deadline,
                      seen := read, atDeadline := read, seenMoved := s.moved }
  | dflt (s) : s.pc = .deadline → Defaults s → s.status = .pending → s.past = true →
      Step s { s with status := .answered, answer := .dflt, pc := .claim }
  | dfltLost (s) : s.pc = .deadline → Defaults s → ¬(s.status = .pending ∧ s.past = true) →
      Step s { s with pc := .waiting }
  | fallbackMoved (s) : s.pc = .deadline → s.seenMoved = true → s.status = .pending →
      Step s ({ s with status := .withdrawn }.stop .changed)
  | fallback (s) : s.pc = .deadline → ¬Defaults s → s.status = .pending → s.seenMoved = false →
      Step s { s with pc := .waiting, said := .waits }
  | fallbackLost (s) : s.pc = .deadline → ¬Defaults s → s.status ≠ .pending →
      Step s { s with pc := .waiting }
  | claim (s) : s.pc = .claim → s.claimed = false → s.lost = false → Claimable s →
      Step s { s with claimed := true, pc := .check }
  | claimLost (s) : s.pc = .claim → ¬(s.claimed = false ∧ s.lost = false ∧ Claimable s) →
      Step s { s with pc := .done }
  | lastCheck (s) : s.pc = .check →
      Step s (let t := { s with seenMoved := s.moved, atLast := s.world,
                                seen := if s.answer = Answer.dflt then s.world else s.seen }
              if s.moved = true then t.stop .changed
              else if s.answer = .dflt ∧ s.world ≠ .defaults then t.stop .expired
              else { t with pc := .run })
  | run (s) : s.pc = .run →
      Step s ({ s with runs := s.runs + 1 }.stop (if s.answer = Answer.dflt then .ranDefault else .ran))
  | crash (s) : s.pc ≠ .done → s.pc ≠ .dead → Step s { s with pc := .dead }
  | disarm (s) : (s.pc = .dead ∨ s.pc = .deadline) → s.status = .pending → s.recovered = false →
      Step s { s with recovered := true, said := .waits }
  | resumeWorker (s) : s.pc = .dead → s.status = .pending → s.recovered = true →
      Step s { s with pc := .waiting }
  | contend (s) : (s.event = .orphaned ∨ s.event = .lost ∨
      (s.recovered = true ∧ (s.event = .denied ∨ s.event = .withdrawn ∨ s.event = .changed))) → Step s s
  | sweep (s) : s.pc = .dead → s.status = .pending → s.recovered = true → s.moved = true →
      Step s { s with status := .swept }
  | tell (s) : s.pc = .dead → s.status = .swept → s.event = .none → Step s { s with event := .orphaned }
  | lose (s) : s.pc = .dead → (s.answer = .allow ∨ s.answer = .dflt) → s.claimed = false →
      s.event = .none → s.lost = false → Step s { s with lost := true }
  | tellLost (s) : s.lost = true → s.event = .none → Step s { s with event := .lost }

inductive Reachable : State → Prop where
  | init (s) : Init s → Reachable s
  | step (s t) : Reachable s → Step s t → Reachable t

/-! The rules, in Simon's words (bercail-mdfb), as GuardCard.tla has them. -/

/-- A command runs only on your Allow, or by default on a card that said it
defaults to Allow and still read private or local, with nothing it acts on
changed, at its deadline and right before it ran. -/
def RunsOnlyOnAllowOrSafeDefault (s : State) : Prop :=
  s.runs > 0 →
    (s.event = .ranOptin ∧ s.optIn = true ∧ s.atGuard = .defaults) ∨
    (s.yours = .allow ∧ s.answer = .allow ∧ s.seenMoved = false) ∨
    (s.yours = .none ∧ s.answer = .dflt ∧ s.said = .defaults ∧ s.past = true ∧
      s.atDeadline = .defaults ∧ s.atLast = .defaults ∧ s.seenMoved = false)

/-- With no card only where the repo opts in, and reads private. -/
def NoCardOnlyOptedInPrivate (s : State) : Prop :=
  s.event = .ranOptin → s.optIn = true ∧ s.atGuard = .defaults ∧ s.status = .none

/-- It runs once at most. -/
def RunsOnce (s : State) : Prop := s.runs ≤ 1

/-- Your pick stands: a default never replaces it, and your Deny never runs. -/
def YourPickStands (s : State) : Prop :=
  (s.yours ≠ .none → s.answer = s.yours) ∧ (s.yours = .deny → s.runs = 0)

/-- A card that said "waits for you" never defaults. -/
def WaitsNeverDefaults (s : State) : Prop :=
  (s.said = .waits → s.answer ≠ .dflt) ∧ (s.recovered = true → s.said = .waits)

/-- Nothing defaults before the deadline, nor on a card you had no hour to see. -/
def DefaultOnlyPastDeadline (s : State) : Prop := s.answer = .dflt → s.past = true

def DefaultOnlyWatched (s : State) : Prop := s.answer = .dflt → s.watched = true

/-- The event says whether it was your Allow or a default, and nothing ran on a
denied, expired, withdrawn or changed card. -/
def EventSaysWhoAllowed (s : State) : Prop :=
  s.event ≠ .twice ∧
  (s.event = .expired → s.answer = .dflt) ∧
  (s.event = .ran → s.yours = .allow) ∧
  (s.event = .ranDefault → s.answer = .dflt ∧ s.yours = .none) ∧
  ((s.event = .expired ∨ s.event = .denied ∨ s.event = .withdrawn ∨ s.event = .changed) →
    s.runs = 0)

/-- Shep hears of a sweep only once it took the card off, and nothing ran on it. -/
def OrphanedOnlySwept (s : State) : Prop := s.event = .orphaned → s.status = .swept ∧ s.runs = 0

/-- Shep hears that nothing ran only where nothing was claimed, so nothing ran. -/
def LostOnlyUnclaimed (s : State) : Prop :=
  s.event = .lost → s.lost = true ∧ s.claimed = false ∧ s.runs = 0

def Rules (s : State) : Prop :=
  RunsOnlyOnAllowOrSafeDefault s ∧ NoCardOnlyOptedInPrivate s ∧ RunsOnce s ∧
  YourPickStands s ∧ WaitsNeverDefaults s ∧ DefaultOnlyPastDeadline s ∧ DefaultOnlyWatched s ∧
  EventSaysWhoAllowed s ∧ OrphanedOnlySwept s ∧ LostOnlyUnclaimed s

/-- What every reachable state keeps, strong enough to carry itself over each
step: the rules follow from it. -/
def Inv (s : State) : Prop :=
  -- Nothing ran, and no event, before the worker ended; it ran once at most. A dead
  -- worker ran nothing.
  (s.pc ≠ .done ∧ s.pc ≠ .dead → s.runs = 0 ∧ s.event = .none) ∧ s.runs ≤ 1 ∧
  (s.pc = .dead → s.runs = 0) ∧
  s.event ≠ .twice ∧ (s.status = .pending → s.event = .none) ∧
  (s.recovered = true → s.said = .waits ∧ s.status ≠ .none) ∧
  (s.event = .orphaned → s.status = .swept) ∧ (s.status = .swept → s.pc = .dead) ∧
  -- Only the sweep marks a card lost: an Allow or a default nobody claimed, its worker dead.
  (s.lost = true → s.pc = .dead ∧ (s.answer = .allow ∨ s.answer = .dflt) ∧ s.claimed = false) ∧
  (s.event = .lost → s.lost = true) ∧
  -- No card before it went up, and no answer on a card nobody answered.
  (s.pc = .guard ∨ s.pc = .classify ∨ s.pc = .create → s.status = .none) ∧
  (s.status ≠ .answered → s.answer = .none ∧ s.yours = .none) ∧
  s.yours = (if s.answer = Answer.dflt then Answer.none else s.answer) ∧
  -- A default is recorded once, past the deadline, on a card that said it
  -- defaults and was watched, with the class read private there.
  (s.answer = .dflt → s.past = true ∧ s.said = .defaults ∧ s.watched = true ∧
    s.atDeadline = .defaults ∧
    s.pc ≠ .guard ∧ s.pc ≠ .classify ∧ s.pc ≠ .create ∧ s.pc ≠ .waiting ∧ s.pc ≠ .deadline) ∧
  (s.pc = .deadline → s.seen = s.atDeadline) ∧
  -- Past the claim, it was your Allow or a default.
  (s.pc = .check ∨ s.pc = .run → s.answer = .allow ∨ s.answer = .dflt) ∧
  (s.pc = .run → s.seenMoved = false ∧ (s.answer = .dflt → s.atLast = .defaults)) ∧
  -- What ran, and how its event says it.
  (s.event = .expired → s.answer = .dflt) ∧
  (s.runs > 0 → s.status ≠ .pending) ∧
  (s.event = .ranOptin → s.optIn = true ∧ s.atGuard = .defaults ∧ s.status = .none) ∧
  (s.event = .ran → s.answer = .allow ∧ s.seenMoved = false ∧ s.runs = 1) ∧
  (s.event = .ranDefault → s.answer = .dflt ∧ s.atLast = .defaults ∧ s.seenMoved = false ∧
    s.runs = 1) ∧
  (s.runs > 0 → s.event = .ran ∨ s.event = .ranDefault ∨ s.event = .ranOptin) ∧
  (s.event = .expired ∨ s.event = .denied ∨ s.event = .withdrawn ∨ s.event = .changed →
    s.runs = 0)

/-- The first state keeps it. -/
theorem inv_init (s : State) (h : Init s) : Inv s := by
  obtain ⟨_, _, _, _, _, hst, hl, ha, hy, hpc, _, _, _, _, _, _, _, recovered, _, hr, he⟩ := h
  simp [Inv, hst, hl, ha, hy, hpc, hr, he, recovered]

set_option maxHeartbeats 500000 in
/-- Every step keeps it. -/
theorem inv_step (s t : State) (hs : Inv s) (h : Step s t) : Inv t := by
  unfold Inv at *
  -- lastCheck's nested ifs take simp past its default 100000 steps.
  cases h <;> simp_all (maxSteps := 200000) [State.stop, Defaults, Claimable] <;> grind

/-- Every reachable state keeps it. -/
theorem inv_reachable (s : State) (h : Reachable s) : Inv s := by
  induction h with
  | init s hi => exact inv_init s hi
  | step s t _ hst ih => exact inv_step s t ih hst

/-- Every rule holds in every reachable state, for any number of flips. -/
theorem safe (s : State) (h : Reachable s) : Rules s := by
  have hi := inv_reachable s h
  unfold Inv at hi
  unfold Rules RunsOnlyOnAllowOrSafeDefault NoCardOnlyOptedInPrivate RunsOnce YourPickStands
    WaitsNeverDefaults DefaultOnlyPastDeadline DefaultOnlyWatched EventSaysWhoAllowed OrphanedOnlySwept
    LostOnlyUnclaimed
  grind

end GuardCard
