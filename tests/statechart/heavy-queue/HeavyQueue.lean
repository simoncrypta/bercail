/-!
# The queue for heavy work, proved

HeavyQueue.tla's real configs as a Lean 4 proof: the same steps (the planted
bugs off), with safety for any job and slot counts. Returning shorts use fresh
job identities. For safety we allow any free ordinary slot and no preference
between eligible polls. Only the model checker needs polling fairness. Kills, giving up
and jobs inside others are always allowed. ReadTickets takes any number above
every ticket, not just the next one. Left out, past what HeavyQueue.tla leaves
out: the planted bugs (check.sh breaks each with TLC) and the slot a job's
environment names, which only they read; a job inside a killed one, which ends
with it here and may go on in the code; the stuttering `Rest` step; and
`EveryJobEnds` and `Starts`, which need fairness.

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

inductive Kind where
  | ordinary | short | legacy
  deriving DecidableEq

structure State where
  limit : Nat
  lanes : Bool
  kind : Nat → Kind
  fast : Option Nat
  passes : Nat → Nat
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
  s.arrivals = 0 ∧ ¬s.jumped ∧ s.fast = none ∧ (∀ j, s.passes j = 0)

/-- The wait files sort by ticket, then pid. -/
def Before (s : State) (i j : Nat) : Prop :=
  s.ticket i ≠ 0 ∧ (s.ticket i < s.ticket j ∨ (s.ticket i = s.ticket j ∧ i < j))

def Ended (p : Pc) : Prop := p = .done ∨ p = .gaveup ∨ p = .killed

def Shares (s : State) (j : Nat) : Prop :=
  s.stray j = false ∧ ∃ i, s.outer j = some i ∧ s.pc i = .running

/-- The slots once `j` holds none. -/
def State.freed (s : State) (j : Nat) : Nat → Holder := fun n => if s.slot n = .job j then .free else s.slot n

/-- Reserve and pass both stop at the first legacy or short waiter. -/
def Priority (s : State) (j : Nat) : Prop :=
  s.lanes = true ∧ 1 < s.limit ∧ s.fast = none ∧ s.kind j = .short ∧
  ∀ i, Before s i j → s.pc i = .waiting → s.kind i = .ordinary

def Reserve (s : State) (n : Nat) : Prop := s.lanes = true ∧ 1 < s.limit ∧ n = s.limit

/-- The ordinary bypass charges the exact head h, never the holder. -/
def Eligible (s : State) (j n h : Nat) : Prop :=
  s.pc h = .waiting ∧ (∀ i, s.pc i = .waiting → ¬Before s i h) ∧
  ((j = h ∧ (¬Reserve s n ∨ s.kind j = .legacy)) ∨
   (Priority s j ∧ (n = s.limit ∨ (j ≠ h ∧ s.passes h = 0 ∧
    ∃ k, s.slot s.limit = .job k ∧ s.kind k = .short))))

def State.release (s : State) (j : Nat) := if s.fast = some j then none else s.fast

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
  | take (s j n h) : s.folder = none → s.pc j = .waiting → s.slot n = .free → 1 ≤ n → n ≤ s.limit → Eligible s j n h →
      Step s { s with slot := upd s.slot n (.job j), ticket := upd s.ticket j 0, pc := upd s.pc j .running,
                      fast := if j ≠ h ∨ (s.lanes = true ∧ n = s.limit ∧ 1 < n ∧ s.kind j = .short) then some j else s.fast,
                      passes := fun i => if i = h ∧ j ≠ h ∧ n < s.limit then s.passes i + 1 else s.passes i,
                      jumped := s.jumped ∨ ∃ i, s.pc i = .waiting ∧ s.came i < s.came j ∧
                        (s.lanes = false ∨ s.limit ≤ 1 ∨ s.kind j ≠ .short ∨ s.kind i ≠ .ordinary) }
  | expire (s) : s.fast ≠ none → Step s { s with fast := none }
  | giveUp (s j) : s.pc j = .waiting →
      Step s { s with pc := upd s.pc j .gaveup, ticket := upd s.ticket j 0 }
  | finish (s j) : (s.pc j = .running ∨ s.pc j = .sharing) →
      (∀ k, s.outer k = some j → s.stray k = false → Ended (s.pc k)) →
      Step s { s with pc := upd s.pc j .done, slot := s.freed j, fast := s.release j }
  | kill (s j) : (s.pc j = .asked ∨ s.pc j = .reading ∨ s.pc j = .made ∨ s.pc j = .waiting ∨ s.pc j = .running) →
      Step s { s with pc := fun k => if k = j then .killed
                                     else if s.pc k = .sharing ∧ s.outer k = some j then .killed else s.pc k,
                      folder := if s.folder = some j then none else s.folder,
                      slot := s.freed j, fast := s.release j, read := upd s.read j 0 }
  | oldTakes (s n) : 1 ≤ n → n ≤ s.limit → s.slot n = .free → Step s { s with slot := upd s.slot n .old }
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

/-- FIFO except eligible shorts, with at most one ordinary pass per head. -/
def InOrder (s : State) : Prop := ¬s.jumped ∧ ∀ j, s.passes j ≤ 1

/-- No departed holder keeps priority. -/
def Ready (s : State) : Prop := ∀ j, s.fast = some j → s.pc j = .running

/-- Only N slots, each with its fixed share of the pool in CPU percent. -/
def Capacity (s : State) : Prop :=
  (∀ n, s.slot n ≠ .free → 1 ≤ n ∧ n ≤ s.limit) ∧
  ∀ pool, s.limit ≤ pool → max 1 (pool / s.limit) * s.limit ≤ pool

/-- A job never loses its place: the file of a live waiter stays. -/
def KeepsPlace (s : State) : Prop := ∀ j, s.pc j = .waiting → s.ticket j ≠ 0

/-- A slot is free once its job ended, however it ended. -/
def SlotFreed (s : State) : Prop := ∀ n j, s.slot n = .job j → s.pc j = .running

def Rules (s : State) : Prop := NoneOutside s ∧ InOrder s ∧ KeepsPlace s ∧ SlotFreed s ∧ Ready s ∧ Capacity s

/-- What every reachable state keeps, strong enough to carry itself over each
step: the rules, and why the line keeps its order. -/
structure Inv (s : State) : Prop where
  running : ∀ j, s.pc j = .running → ∃ n, s.slot n = .job j
  /-- A job inside another shares only while that one runs. -/
  sharing : ∀ j, s.pc j = .sharing → s.stray j = false ∧ ∃ i, s.outer j = some i ∧ s.pc i = .running
  freed : ∀ n j, s.slot n = .job j → s.pc j = .running
  inOrder : InOrder s
  ready : Ready s
  bounds : ∀ n, s.slot n ≠ .free → 1 ≤ n ∧ n ≤ s.limit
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
  obtain ⟨hp, ho, hs, hf, hr, ht, hn, hc, ha, hj, hfast, hpast⟩ := h
  constructor <;> simp_all [InOrder, Ready]

set_option maxHeartbeats 500000 in
/-- Every step keeps it. -/
theorem inv_step (s t : State) (hs : Inv s) (h : Step s t) : Inv t := by
  obtain ⟨h1, h2, h3, h4, hr, hb, h5, h6, h7, h8, h9, h10, h11⟩ := hs
  cases h <;> constructor <;>
    simp only [upd, State.freed, State.release, Before, Shares, Ended, InOrder, Ready, Eligible, Priority, Reserve] at * <;>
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
  refine ⟨⟨hi.running, fun j hj => ?_⟩, hi.inOrder, hi.place, hi.freed, hi.ready, hi.bounds, ?_⟩
  obtain ⟨hs, i, ho, hr⟩ := hi.sharing j hj
  obtain ⟨n, hn⟩ := hi.running i hr
  exact ⟨hs, i, n, ho, hn⟩
  intro pool fits
  by_cases h : 1 ≤ pool / s.limit
  · rw [Nat.max_eq_right h]; exact Nat.div_mul_le_self pool s.limit
  · rw [Nat.max_eq_left (by omega), Nat.one_mul]; exact fits

end HeavyQueue
