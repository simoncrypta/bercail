# HeavyQueue.safe

Clean. Closed proof resting on standard axioms at most (Classical.choice, Quot.sound, propext).

File: `HeavyQueue.lean` · Module: `HeavyQueue` · Lean: `v4.34.1`
Lemmas: 4 drawn of 4 · Proof blocks: 5 drawn of 5.

## Axioms
- `Classical.choice` (standard)
- `Quot.sound` (standard)
- `propext` (standard)

## Goals
- **root** (clean, assigned, proof)
  `s : State`
  `h : Reachable s`
  `⊢ Rules s`
  Tactics: `have hi := inv_reachable s h`; `refine ⟨⟨hi.running, fun j hj => ?_⟩, hi.inOrder, hi.place, hi.freed, hi.ready, hi.bounds, ?_⟩`
- **root.0 (refine_1)** (clean, assigned, proof)
  `s : State`
  `h : Reachable s`
  `hi : Inv s`
  `j : Nat`
  `hj : s.pc j = Pc.sharing`
  `⊢ s.stray j = false ∧ ∃ i n, s.outer j = some i ∧ s.slot n = Holder.job i`
  Tactics: `obtain ⟨hs, i, ho, hr⟩ := hi.sharing j hj`; `obtain ⟨n, hn⟩ := hi.running i hr`; `exact ⟨hs, i, n, ho, hn⟩`
- **root.1 (refine_2)** (clean, assigned, proof)
  `s : State`
  `h : Reachable s`
  `hi : Inv s`
  `⊢ ∀ (pool : Nat), s.limit ≤ pool → max 1 (pool / s.limit) * s.limit ≤ pool`
  Tactics: `intro pool fits`; `by_cases h : 1 ≤ pool / s.limit`
- **root.1.0 (pos)** (clean, assigned, proof)
  `s : State`
  `h✝ : Reachable s`
  `hi : Inv s`
  `pool : Nat`
  `fits : s.limit ≤ pool`
  `h : 1 ≤ pool / s.limit`
  `⊢ max 1 (pool / s.limit) * s.limit ≤ pool`
  Tactics: `rw [Nat.max_eq_right h]`; `exact Nat.div_mul_le_self pool s.limit`
- **root.1.1 (neg)** (clean, assigned, proof)
  `s : State`
  `h✝ : Reachable s`
  `hi : Inv s`
  `pool : Nat`
  `fits : s.limit ≤ pool`
  `h : ¬1 ≤ pool / s.limit`
  `⊢ max 1 (pool / s.limit) * s.limit ≤ pool`
  Tactics: `rw [Nat.max_eq_left (by omega), Nat.one_mul]`; `exact fits`

## Lemmas
- `HeavyQueue.safe` (theorem, HeavyQueue:197) — Every rule holds in every reachable state, for any number of jobs and slots.
  `∀ (s : HeavyQueue.State), HeavyQueue.Reachable s → HeavyQueue.Rules s`
  Library: Decidable.byContradiction, Eq.symm, Eq.trans, Int.add_one_le_of_lt, Int.natCast_ediv, Int.sub_nonneg_of_le, Lean.Omega.Constraint.addInequality_sat, Lean.Omega.Constraint.combine_sat', Lean.Omega.Constraint.not_sat'_of_isImpossible, Lean.Omega.Int.add_congr, Lean.Omega.Int.ofNat_lt_of_lt, Lean.Omega.Int.sub_congr, Lean.Omega.LinearCombo.add_eval, Lean.Omega.LinearCombo.coordinate_eval_2, Lean.Omega.LinearCombo.sub_eval, Lean.Omega.tidy_sat, Nat.div_mul_le_self, Nat.lt_of_not_le, Nat.max_eq_left, Nat.max_eq_right, Nat.one_mul, congrArg, le_of_le_of_eq, noConfusion_of_Nat, of_decide_eq_true
- `HeavyQueue.inv_init` (theorem, HeavyQueue:177) — The first state keeps it.
  `∀ (s : HeavyQueue.State), HeavyQueue.Init s → HeavyQueue.Inv s`
  Library: Eq.trans, Lean.Grind.instIsPreorderNat, Nat.lt_irrefl._simp_1, Nat.zero_le._simp_1, Std.instReflLeOfIsPreorder, Std.le_refl._simp_1, and_self, congr, congrArg, congrFun', eq_false, eq_false', eq_self, eq_true, exists_const._simp_1, false_implies, forall_congr, funext, imp_self._simp_1, implies_congr, implies_congr_ctx, implies_true, instNonemptyOfInhabited, noConfusion_of_Nat, not_false_eq_true, not_true_eq_false, of_eq_true, or_self, true_or
- `HeavyQueue.inv_reachable` (theorem, HeavyQueue:191) — Every reachable state keeps it.
  `∀ (s : HeavyQueue.State), HeavyQueue.Reachable s → HeavyQueue.Inv s`
  Library: Eq.symm, congrArg, noConfusion_of_Nat
- `HeavyQueue.inv_step` (theorem, HeavyQueue:183) — Every step keeps it.
  `∀ (s t : HeavyQueue.State), HeavyQueue.Inv s → HeavyQueue.Step s t → HeavyQueue.Inv t`
  Library: Bool.not_eq_false, Bool.not_eq_true, Classical.byContradiction, Eq.symm, Eq.trans, Int.Internal.Linear.diseq_unsat, Int.Internal.Linear.eq_diseq_subst, Int.Internal.Linear.eq_eq_subst', Int.Internal.Linear.eq_le_subst_nonneg, Int.Internal.Linear.eq_le_subst_nonpos, Int.Internal.Linear.eq_norm_expr, Int.Internal.Linear.eq_of_le_ge, Int.Internal.Linear.le_combine, Int.Internal.Linear.le_norm_expr, Int.Internal.Linear.le_of_le_diseq, Int.Internal.Linear.le_unsat, Int.Internal.Linear.not_eq_norm_expr, Lean.Grind.Bool.ne_of_eq_false_of_eq_true, Lean.Grind.Bool.ne_of_eq_true_of_eq_false, Lean.Grind.CommRing.Expr.eq_of_toPoly_eq, Lean.Grind.CommRing.Stepwise.core, Lean.Grind.CommRing.Stepwise.unsat_eq, Lean.Grind.CommRing.le_norm_expr, Lean.Grind.Nat.lt_eq, Lean.Grind.Order.eq_mp, Lean.Grind.Order.eq_mp_not, Lean.Grind.Order.eq_of_le_of_le_0, Lean.Grind.Order.eq_trans_false, Lean.Grind.Order.eq_trans_false', Lean.Grind.Order.eq_trans_true, Lean.Grind.Order.eq_trans_true', Lean.Grind.Order.int_lt, Lean.Grind.Order.le_eq_false_of_le_k, Lean.Grind.Order.le_eq_true_of_le_k, Lean.Grind.Order.le_of_eq_1_k, Lean.Grind.Order.le_of_eq_2_k, Lean.Grind.Order.le_of_offset_eq_1_k, Lean.Grind.Order.le_of_offset_eq_2_k, Lean.Grind.Order.le_trans_k, Lean.Grind.Order.le_unsat_k, Lean.Grind.Order.lt_of_not_le_k, Lean.Grind.Order.nat_eq, Lean.Grind.Order.of_nat_eq, Lean.Grind.Ring.OfSemiring.instIsCharPQOfAddRightCancel, Lean.Grind.Ring.OfSemiring.of_eq, Lean.Grind._simp_1, Lean.Grind.and_eq_of_eq_false_left, Lean.Grind.and_eq_of_eq_false_right, Lean.Grind.and_eq_of_eq_true_left, Lean.Grind.and_eq_of_eq_true_right, Lean.Grind.em, Lean.Grind.eq_congr, Lean.Grind.eq_false_of_imp_eq_false, Lean.Grind.eq_false_of_imp_eq_true, Lean.Grind.eq_false_of_not_eq_true, Lean.Grind.eq_false_of_or_eq_false_right, Lean.Grind.eq_true_of_and_eq_true_right, Lean.Grind.eq_true_of_imp_eq_false, Lean.Grind.eq_true_of_not_eq_false, Lean.Grind.forall_and, Lean.Grind.forall_forall_or, Lean.Grind.imp_eq_of_eq_true_left, Lean.Grind.instAddRightCancelNat, Lean.Grind.instIsCharPNatOfNat, Lean.Grind.instIsLinearOrderInt, Lean.Grind.instLawfulOrderLTInt, Lean.Grind.instOrderedRingInt, Lean.Grind.ne_of_ne_of_eq_left, Lean.Grind.not_and, Lean.Grind.not_eq_of_eq_false, Lean.Grind.not_eq_of_eq_true, Lean.Grind.not_exists, Lean.Grind.not_false, Lean.Grind.not_not, Lean.Grind.not_or, Lean.Grind.of_forall_eq_false, Lean.Grind.or_assoc, Lean.Grind.or_eq_of_eq_false_left, Lean.Grind.or_eq_of_eq_false_right, Lean.Grind.or_eq_of_eq_true_right, Nat.Internal.Linear.ExprCnstr.eq_of_toNormPoly_eq, Nat.Simproc.add_le_le, Nat.ToInt.add_congr, Nat.ToInt.le_eq, Nat.ToInt.natCast_ofNat, Nat.ToInt.of_diseq, Nat.ToInt.of_eq, Nat.ToInt.of_le, Nat.ToInt.of_not_le, Nat.ToInt.toNat_nonneg, Nat.le_zero_eq, Nat.not_le_eq, Option.some.inj, Std.IsLinearOrder.toIsLinearPreorder, Std.IsLinearOrder.toIsPartialOrder, Std.IsLinearPreorder.toIsPreorder, congr, congrArg, congrFun', eq_false, eq_false', eq_of_heq, eq_self, eq_true, false_or, forall_congr, funext, heq_eq_eq, implies_congr, ite_congr, ite_eq_left_of_eq_true, ite_eq_right_of_eq_false, noConfusion_of_Nat, of_decide_eq_true, of_eq_false, of_eq_true
