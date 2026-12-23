# HeavyQueue.safe

Clean. Closed proof resting on standard axioms at most (Classical.choice, Quot.sound, propext).

File: `HeavyQueue.lean` · Module: `HeavyQueue` · Lean: `v4.34.1`
Lemmas: 4 drawn of 4 · Proof blocks: 1 drawn of 1.

## Axioms
- `Classical.choice` (standard)
- `Quot.sound` (standard)
- `propext` (standard)

## Goals
- **root** (clean, assigned, proof)
  `s : State`
  `h : Reachable s`
  `⊢ Rules s`
  Tactics: `have hi := inv_reachable s h`; `refine ⟨⟨hi.running, fun j hj => ?_⟩, hi.inOrder, hi.place, hi.freed⟩`; `obtain ⟨hs, i, ho, hr⟩ := hi.sharing j hj`; `obtain ⟨n, hn⟩ := hi.running i hr`; `exact ⟨hs, i, n, ho, hn⟩`

## Lemmas
- `HeavyQueue.safe` (theorem, HeavyQueue:157) — Every rule holds in every reachable state, for any number of jobs and slots.
  `∀ (s : HeavyQueue.State), HeavyQueue.Reachable s → HeavyQueue.Rules s`
  Library: Eq.symm, congrArg, noConfusion_of_Nat
- `HeavyQueue.inv_init` (theorem, HeavyQueue:138) — The first state keeps it.
  `∀ (s : HeavyQueue.State), HeavyQueue.Init s → HeavyQueue.Inv s`
  Library: Eq.trans, Lean.Grind.instIsPreorderNat, Nat.lt_irrefl._simp_1, Std.instReflLeOfIsPreorder, Std.le_refl._simp_1, and_self, congr, congrArg, congrFun', eq_false, eq_false', eq_self, eq_true, exists_const._simp_1, forall_congr, funext, imp_self._simp_1, implies_congr_ctx, implies_true, instNonemptyOfInhabited, noConfusion_of_Nat, not_false_eq_true, not_true_eq_false, of_eq_true, or_self, true_or
- `HeavyQueue.inv_reachable` (theorem, HeavyQueue:151) — Every reachable state keeps it.
  `∀ (s : HeavyQueue.State), HeavyQueue.Reachable s → HeavyQueue.Inv s`
  Library: Eq.symm, congrArg, noConfusion_of_Nat
- `HeavyQueue.inv_step` (theorem, HeavyQueue:143) — Every step keeps it.
  `∀ (s t : HeavyQueue.State), HeavyQueue.Inv s → HeavyQueue.Step s t → HeavyQueue.Inv t`
  Library: Bool.not_eq_false, Classical.byContradiction, Eq.symm, Eq.trans, Int.Internal.Linear.diseq_unsat, Int.Internal.Linear.eq_diseq_subst, Int.Internal.Linear.eq_eq_subst', Int.Internal.Linear.eq_le_subst_nonneg, Int.Internal.Linear.eq_le_subst_nonpos, Int.Internal.Linear.eq_norm_expr, Int.Internal.Linear.eq_of_le_ge, Int.Internal.Linear.le_combine, Int.Internal.Linear.le_norm_expr, Int.Internal.Linear.le_of_le_diseq, Int.Internal.Linear.le_unsat, Int.Internal.Linear.not_eq_norm_expr, Lean.Grind.Bool.ne_of_eq_false_of_eq_true, Lean.Grind.Bool.ne_of_eq_true_of_eq_false, Lean.Grind.CommRing.Expr.eq_of_toPoly_eq, Lean.Grind.CommRing.le_norm_expr, Lean.Grind.Nat.lt_eq, Lean.Grind.Order.eq_mp, Lean.Grind.Order.eq_mp_not, Lean.Grind.Order.eq_trans_false, Lean.Grind.Order.eq_trans_false', Lean.Grind.Order.eq_trans_true', Lean.Grind.Order.int_lt, Lean.Grind.Order.le_eq_false_of_le_k, Lean.Grind.Order.le_of_eq_1_k, Lean.Grind.Order.le_of_eq_2_k, Lean.Grind.Order.le_of_offset_eq_2_k, Lean.Grind.Order.le_trans_k, Lean.Grind.Order.le_unsat_k, Lean.Grind.Order.lt_of_not_le_k, Lean.Grind.Order.of_nat_eq, Lean.Grind.and_eq_of_eq_false_left, Lean.Grind.and_eq_of_eq_false_right, Lean.Grind.and_eq_of_eq_true_left, Lean.Grind.and_eq_of_eq_true_right, Lean.Grind.em, Lean.Grind.eq_congr, Lean.Grind.eq_false_of_imp_eq_false, Lean.Grind.eq_false_of_imp_eq_true, Lean.Grind.eq_false_of_not_eq_true, Lean.Grind.eq_false_of_or_eq_false_right, Lean.Grind.eq_true_of_and_eq_true_right, Lean.Grind.eq_true_of_imp_eq_false, Lean.Grind.forall_and, Lean.Grind.forall_forall_or, Lean.Grind.imp_eq_of_eq_true_left, Lean.Grind.instIsLinearOrderInt, Lean.Grind.instLawfulOrderLTInt, Lean.Grind.instOrderedRingInt, Lean.Grind.ne_of_ne_of_eq_left, Lean.Grind.not_and, Lean.Grind.not_eq_of_eq_true, Lean.Grind.not_exists, Lean.Grind.not_false, Lean.Grind.not_not, Lean.Grind.not_or, Lean.Grind.or_eq_of_eq_false_left, Lean.Grind.or_eq_of_eq_false_right, Lean.Grind.or_eq_of_eq_true_right, Nat.Internal.Linear.ExprCnstr.eq_of_toNormPoly_eq, Nat.ToInt.add_congr, Nat.ToInt.le_eq, Nat.ToInt.natCast_ofNat, Nat.ToInt.of_diseq, Nat.ToInt.of_eq, Nat.ToInt.of_le, Nat.ToInt.of_not_le, Nat.ToInt.toNat_nonneg, Nat.le_zero_eq, Nat.not_le_eq, Option.some.inj, Std.IsLinearOrder.toIsLinearPreorder, Std.IsLinearPreorder.toIsPreorder, congr, congrArg, congrFun', eq_false, eq_false', eq_of_heq, eq_self, eq_true, false_or, forall_congr, funext, heq_eq_eq, implies_congr, ite_eq_left_of_eq_true, ite_eq_right_of_eq_false, noConfusion_of_Nat, of_eq_false, of_eq_true
