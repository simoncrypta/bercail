/-!
# The queue for heavy work, proved

HeavyQueue.tla's real configs as a Lean 4 proof: the same steps (the planted
bugs off), and its four safety rules as theorems. TLC checks them for 3 jobs, 2
slots and one older checkout's run; here they hold for any number of each, since
jobs and slots are numbers and nothing counts the older runs. Kills, giving up
and jobs inside others are always allowed. ReadTickets takes any number above
every ticket, not just the next one. Left out, past what HeavyQueue.tla leaves
out: the planted bugs (check.sh breaks each with TLC) and the slot a job's
environment names, which only they read; a job inside a killed one, which ends
with it here and may go on in the code; the stuttering `Rest` step; and
`EveryJobEnds`, which needs fairness.

Run it with `check.sh`, which also checks the spec:
`statechart-bstack HeavyQueue.lean HeavyQueue.safe --out DIR`.
-/

namespace HeavyQueue

inductive Pc where
  | new | asked | reading | made | waiting | running | sharing | done | gaveup | killed
  deriving DecidableEq

/-- Who holds a slot file's lock: a job, or a run of an older checkout. -/
inductive Holder where
  | free | old | job (j : Nat)
  deriving DecidableEq

structure State where
  pc : Nat → Pc
  outer : Nat → Option Nat
  stray : Nat → Bool
  folder : Option Nat
  read : Nat → Nat
  ticket : Nat → Nat
  slot : Nat → Holder
  came : Nat → Nat
  arrivals : Nat
  jumped : Prop

/-- `f` with `v` at `j`. -/
def upd {α : Type} (f : Nat → α) (j : Nat) (v : α) : Nat → α := fun k => if k = j then v else f k

def Init (s : State) : Prop :=
  (∀ j, s.pc j = .new) ∧ (∀ j, s.outer j = none) ∧ (∀ j, s.stray j = false) ∧ s.folder = none ∧
  (∀ j, s.read j = 0) ∧ (∀ j, s.ticket j = 0) ∧ (∀ n, s.slot n = .free) ∧ (∀ j, s.came j = 0) ∧
  s.arrivals = 0 ∧ ¬s.jumped

/-- The wait files sort by ticket, then pid. -/
def Before (s : State) (i j : Nat) : Prop :=
  s.ticket i ≠ 0 ∧ (s.ticket i < s.ticket j ∨ (s.ticket i = s.ticket j ∧ i < j))

def Ended (p : Pc) : Prop := p = .done ∨ p = .gaveup ∨ p = .killed

def Shares (s : State) (j : Nat) : Prop :=
  s.stray j = false ∧ ∃ i, s.outer j = some i ∧ s.pc i = .running

/-- The slots once `j` holds none. -/
def State.freed (s : State) (j : Nat) : Nat → Holder := fun n => if s.slot n = .job j then .free else s.slot n

/-- Each step of HeavyQueue.tla's `Next`, one constructor an action. -/
inductive Step : State → State → Prop where
  | ask (s j) : s.pc j = .new → Step s { s with pc := upd s.pc j .asked }
  | askInside (s j i) : i ≠ j → s.pc j = .new → s.pc i = .running →
      Step s { s with pc := upd s.pc j .asked, outer := upd s.outer j (some i) }
  | askStray (s j i) : i ≠ j → s.pc j = .new → (s.pc i = .running ∨ s.pc i = .done) →
      Step s { s with pc := upd s.pc j .asked, outer := upd s.outer j (some i), stray := upd s.stray j true }
  | share (s j) : s.pc j = .asked → Shares s j → Step s { s with pc := upd s.pc j .sharing }
  | readTickets (s j t) : s.pc j = .asked → ¬Shares s j → s.folder = none → (∀ i, s.ticket i < t) →
      Step s { s with folder := some j, read := upd s.read j t, pc := upd s.pc j .reading }
  | makeFile (s j) : s.pc j = .reading →
      Step s { s with ticket := upd s.ticket j (s.read j), pc := upd s.pc j .made }
  | lockFile (s j) : s.pc j = .made →
      Step s { s with pc := upd s.pc j .waiting, folder := none, read := upd s.read j 0,
                      arrivals := s.arrivals + 1, came := upd s.came j (s.arrivals + 1) }
  | clearDead (s j i) : s.pc j = .waiting → Before s i j → s.pc i ≠ .waiting →
      Step s { s with ticket := upd s.ticket i 0 }
  | take (s j n) : s.pc j = .waiting → s.ticket j ≠ 0 → s.slot n = .free → (∀ i, ¬Before s i j) →
      Step s { s with slot := upd s.slot n (.job j), ticket := upd s.ticket j 0, pc := upd s.pc j .running,
                      jumped := s.jumped ∨ ∃ i, s.pc i = .waiting ∧ s.came i < s.came j }
  | giveUp (s j) : s.pc j = .waiting →
      Step s { s with pc := upd s.pc j .gaveup, ticket := upd s.ticket j 0 }
  | finish (s j) : (s.pc j = .running ∨ s.pc j = .sharing) →
      (∀ k, s.outer k = some j → s.stray k = false → Ended (s.pc k)) →
      Step s { s with pc := upd s.pc j .done, slot := s.freed j }
  | kill (s j) : (s.pc j = .asked ∨ s.pc j = .reading ∨ s.pc j = .made ∨ s.pc j = .waiting ∨ s.pc j = .running) →
      Step s { s with pc := fun k => if k = j then .killed
                                     else if s.pc k = .sharing ∧ s.outer k = some j then .killed else s.pc k,
                      folder := if s.folder = some j then none else s.folder,
                      slot := s.freed j, read := upd s.read j 0 }
  | oldTakes (s n) : s.slot n = .free → Step s { s with slot := upd s.slot n .old }
  | oldEnds (s n) : s.slot n = .old → Step s { s with slot := upd s.slot n .free }

inductive Reachable : State → Prop where
  | init (s) : Init s → Reachable s
  | step (s t) : Reachable s → Step s t → Reachable t

/-! The rules, in Simon's words (bercail-btfjm), as HeavyQueue.tla has them. -/

/-- No heavy job runs outside the queue: a job that runs holds a slot, or runs
inside one that does. -/
def NoneOutside (s : State) : Prop :=
  (∀ j, s.pc j = .running → ∃ n, s.slot n = .job j) ∧
  (∀ j, s.pc j = .sharing → s.stray j = false ∧ ∃ i n, s.outer j = some i ∧ s.slot n = .job i)

/-- Jobs start in the order they came. -/
def InOrder (s : State) : Prop := ¬s.jumped

/-- A job never loses its place: the file of a live waiter stays. -/
def KeepsPlace (s : State) : Prop := ∀ j, s.pc j = .waiting → s.ticket j ≠ 0

/-- A slot is free once its job ended, however it ended. -/
def SlotFreed (s : State) : Prop := ∀ n j, s.slot n = .job j → s.pc j = .running

def Rules (s : State) : Prop := NoneOutside s ∧ InOrder s ∧ KeepsPlace s ∧ SlotFreed s

/-- What every reachable state keeps, strong enough to carry itself over each
step: the rules, and why the line keeps its order. -/
structure Inv (s : State) : Prop where
  running : ∀ j, s.pc j = .running → ∃ n, s.slot n = .job j
  /-- A job inside another shares only while that one runs. -/
  sharing : ∀ j, s.pc j = .sharing → s.stray j = false ∧ ∃ i, s.outer j = some i ∧ s.pc i = .running
  freed : ∀ n j, s.slot n = .job j → s.pc j = .running
  inOrder : ¬s.jumped
  place : ∀ j, s.pc j = .waiting → s.ticket j ≠ 0
  /-- Only the job that joins holds the folder. -/
  joins : ∀ j, (s.pc j = .reading ∨ s.pc j = .made) → s.folder = some j
  /-- The number it read stays above every other ticket until it lets go. -/
  above : ∀ j i, s.folder = some j → s.ticket i < s.read j ∨ i = j
  own : ∀ j, s.pc j = .made → s.ticket j = s.read j
  positive : ∀ j, s.folder = some j → 0 < s.read j
  counted : ∀ j, s.came j ≤ s.arrivals
  /-- Who came first has the lower ticket. -/
  line : ∀ i j, s.pc i = .waiting → s.pc j = .waiting → s.came i < s.came j → s.ticket i < s.ticket j

/-- The first state keeps it. -/
theorem inv_init (s : State) (h : Init s) : Inv s := by
  obtain ⟨hp, ho, hs, hf, hr, ht, hn, hc, ha, hj⟩ := h
  constructor <;> simp_all

/-- Every step keeps it. -/
theorem inv_step (s t : State) (hs : Inv s) (h : Step s t) : Inv t := by
  obtain ⟨h1, h2, h3, h4, h5, h6, h7, h8, h9, h10, h11⟩ := hs
  cases h <;> constructor <;>
    simp only [upd, State.freed, Before, Shares, Ended] at * <;>
    -- grind does not instantiate the two rules about a pair of jobs by itself.
    first | grind | (intro a b; have := h7 a b; have := h11 a b; grind)

/-- Every reachable state keeps it. -/
theorem inv_reachable (s : State) (h : Reachable s) : Inv s := by
  induction h with
  | init s hi => exact inv_init s hi
  | step s t _ hst ih => exact inv_step s t ih hst

/-- Every rule holds in every reachable state, for any number of jobs and slots. -/
theorem safe (s : State) (h : Reachable s) : Rules s := by
  have hi := inv_reachable s h
  refine ⟨⟨hi.running, fun j hj => ?_⟩, hi.inOrder, hi.place, hi.freed⟩
  obtain ⟨hs, i, ho, hr⟩ := hi.sharing j hj
  obtain ⟨n, hn⟩ := hi.running i hr
  exact ⟨hs, i, n, ho, hn⟩

end HeavyQueue
