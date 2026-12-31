-- StackedRetry.tla, without the planted bugs. No numeric search bounds.
namespace StackedRetry

inductive Phase where | start | retry | done deriving DecidableEq
inductive Result where | none | base | warning deriving DecidableEq
structure State where
  phase : Phase
  writes : Nat
  current : Bool
  result : Result

def Init (s : State) := s = ⟨.start, 0, true, .none⟩
inductive Step : State → State → Prop where
  | before (s) : s.phase = .start → Step s {s with phase := .retry}
  | after (s) : s.phase = .start → Step s {s with phase := .retry, writes := 1}
  | move (s) : s.phase = .retry → s.current = true → Step s {s with current := false}
  | retry (s) : s.phase = .retry → Step s { s with
      phase := .done
      writes := if s.current && s.writes == 0 then s.writes + 1 else s.writes
      result := if s.current then .base else .warning }
  | ended (s) : s.phase = .done → Step s s

inductive Reachable : State → Prop where
  | init : Init s → Reachable s
  | step : Reachable s → Step s t → Reachable t

/-- A valid retry records the base and has a stack link. -/
def Restored (s : State) := s.phase = .done → s.current = true → s.result = .base ∧ s.writes > 0
/-- A first attempt's tracking is never repeated. -/
def Once (s : State) := s.writes ≤ 1
/-- A stale parent gets a warning. -/
def Stale (s : State) := s.phase = .done → s.current = false → s.result = .warning
/-- A stale parent gets no new link. -/
def NoStaleWrite (s : State) := s.current = false → ∀ t, Step s t → t.writes = s.writes

def Rules (s : State) := Restored s ∧ Once s ∧ Stale s ∧ NoStaleWrite s
def Inv (s : State) := Restored s ∧ Once s ∧ Stale s ∧ (s.phase = .start → s.current = true)

/-- The first attempt has no link yet. -/
theorem inv_init (h : Init s) : Inv s := by
  cases h; simp [Inv, Restored, Once, Stale]

/-- Stops, parent changes and retries preserve the invariant. -/
theorem inv_step (h : Inv s) (step : Step s t) : Inv t := by
  cases step <;> simp_all [Inv, Restored, Once, Stale] <;> grind

/-- The invariant holds throughout recovery. -/
theorem inv_reachable (h : Reachable s) : Inv s := by
  induction h with
  | init h => exact inv_init h
  | step _ h ih => exact inv_step ih h

/-- Restore the link once or warn without adding one. -/
theorem safe (h : Reachable s) : Rules s := by
  obtain ⟨r, o, w, start⟩ := inv_reachable h
  refine ⟨r, o, w, ?_⟩
  intro stale t step
  cases step <;> simp_all
end StackedRetry
