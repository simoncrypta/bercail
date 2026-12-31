-- TodoAdd.tla with DropOnStop disabled. No numeric bound to drop.
namespace TodoAdd
inductive Phase where
  | ready | reserved | created | unclear | recorded | stopped | done | found
  deriving DecidableEq
structure State where
  phase : Phase
  marker : Bool
  cards : Nat
  recorded : Bool
  warned : Bool

def Init (s : State) : Prop := s = ⟨.ready, false, 0, false, false⟩
set_option autoImplicit false
inductive Step : State → State → Prop where
  | claim (s) : s.phase = .ready → s.marker = false → Step s {s with phase := .reserved, marker := true}
  | refuse (s) : s.phase = .reserved → Step s {s with phase := .ready, marker := false}
  | create (s) : s.phase = .reserved → Step s {s with phase := .created, cards := s.cards+1}
  | stop (s) : s.phase = .reserved ∨ s.phase = .created → Step s {s with phase := .unclear}
  | record (s) : s.phase = .created → Step s {s with phase := .recorded, recorded := true}
  | finish (s) : s.phase = .recorded → Step s {s with phase := .done, marker := false}
  | retry (s) : s.phase = .unclear →
      Step s {s with phase := .stopped, warned := s.marker, cards := if s.marker then s.cards else s.cards+1}
  | recover (s) : s.phase = .recorded → s.marker = true → Step s {s with phase := .found, warned := s.recorded}
  | busy (s) : s.phase = .reserved ∨ s.phase = .created → s.marker = true → Step s s
  | ended (s) : s.phase = .stopped ∨ s.phase = .done ∨ s.phase = .found → Step s s
inductive Reachable : State → Prop where
  | init (s) : Init s → Reachable s
  | step (s t) : Reachable s → Step s t → Reachable t

/-- No duplicate card. -/
def OneCard (s : State) := s.cards ≤ 1
/-- Keep the marker after interruption. -/
def Remember (s : State) := s.phase = .unclear ∨ s.phase = .created → s.marker = true
/-- A retry explains why it stopped and keeps the marker. -/
def Explained (s : State) := s.phase = .stopped ∨ s.phase = .found →
  s.warned = true ∧ s.marker = true ∧ (s.recorded = true ↔ s.phase = .found)
def Rules (s : State) := OneCard s ∧ Remember s ∧ Explained s
def Inv (s : State) := Rules s ∧ (s.phase = .ready ∨ s.phase = .reserved → s.cards = 0) ∧
  (s.phase = .reserved → s.marker = true) ∧
  (s.recorded = true ↔ s.phase = .recorded ∨ s.phase = .found ∨ s.phase = .done)
/-- Initially no card. -/
theorem inv_init (s : State) (h : Init s) : Inv s := by
  unfold Init at h
  simp [h, Inv, Rules, OneCard, Remember, Explained]
/-- Every step preserves the invariant. -/
theorem inv_step (s t : State) (hs : Inv s) (h : Step s t) : Inv t := by
  cases h <;> simp_all [Inv, Rules, OneCard, Remember, Explained] <;> grind
/-- The invariant holds in every reachable state. -/
theorem inv_reachable (s : State) (h : Reachable s) : Inv s := by
  induction h with
  | init s hi => exact inv_init s hi
  | step s t _ hst ih => exact inv_step s t ih hst
/-- A rerun stops without duplicating an unclear add. -/
theorem safe (s : State) (h : Reachable s) : Rules s := (inv_reachable s h).1
end TodoAdd
