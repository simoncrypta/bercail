# GuardCard.safe

Clean. Closed proof resting on standard axioms at most (Classical.choice, Quot.sound, propext).

File: `GuardCard.lean` · Module: `GuardCard` · Lean: `v4.34.1`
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
  Tactics: `have hi := inv_reachable s h`; `unfold Inv at hi`; `unfold Rules RunsOnlyOnAllowOrSafeDefault NoCardOnlyOptedInPrivate RunsOnce YourPickStands WaitsNeverDefaults DefaultOnlyPastDeadline DefaultOnlyWatched EventSaysWhoAllowed OrphanedOnlySwept LostOnlyUnclaimed`; `grind`

## Lemmas
- `GuardCard.safe` (theorem, GuardCard:247) — Every rule holds in every reachable state, for any number of flips.
  `∀ (s : GuardCard.State), GuardCard.Reachable s → GuardCard.Rules s`
  Library: Bool.not_eq_false, Bool.not_eq_true, Classical.byContradiction, Eq.symm, Eq.trans, Int.Internal.Linear.eq_le_subst_nonpos, Int.Internal.Linear.eq_of_le_ge, Int.Internal.Linear.le_norm_expr, Int.Internal.Linear.le_of_le_diseq, Int.Internal.Linear.le_unsat, Int.Internal.Linear.not_eq_norm_expr, Lean.Grind.Bool.ne_of_eq_true_of_eq_false, Lean.Grind.CommRing.le_norm_expr, Lean.Grind.Nat.lt_eq, Lean.Grind.Order.eq_mp, Lean.Grind.Order.eq_trans_false, Lean.Grind.Order.eq_trans_true', Lean.Grind.Order.le_eq_false_of_le_k, Lean.Grind._simp_1, Lean.Grind.and_eq_of_eq_true_left, Lean.Grind.and_eq_of_eq_true_right, Lean.Grind.em, Lean.Grind.eq_false_of_imp_eq_false, Lean.Grind.eq_false_of_imp_eq_true, Lean.Grind.eq_false_of_not_eq_true, Lean.Grind.eq_false_of_or_eq_false_right, Lean.Grind.eq_true_of_and_eq_true_right, Lean.Grind.eq_true_of_imp_eq_false, Lean.Grind.eq_true_of_not_eq_false, Lean.Grind.forall_and, Lean.Grind.imp_eq_of_eq_false_left, Lean.Grind.imp_eq_of_eq_true_left, Lean.Grind.instIsLinearOrderInt, Lean.Grind.instLawfulOrderLTInt, Lean.Grind.instOrderedRingInt, Lean.Grind.not_and, Lean.Grind.not_eq_of_eq_true, Lean.Grind.or_assoc, Lean.Grind.or_eq_of_eq_false_left, Lean.Grind.or_eq_of_eq_false_right, Lean.Grind.or_of_and_eq_false, Nat.ToInt.le_eq, Nat.ToInt.natCast_ofNat, Nat.ToInt.of_diseq, Nat.ToInt.of_le, Nat.ToInt.of_not_le, Nat.ToInt.toNat_nonneg, Nat.not_le_eq, Std.IsLinearOrder.toIsLinearPreorder, Std.IsLinearPreorder.toIsPreorder, congr, congrArg, congrFun', eq_false, eq_true, implies_congr, ite_eq_left_of_eq_true, ite_eq_right_of_eq_false, noConfusion_of_Nat, of_eq_false, of_eq_true
- `GuardCard.inv_init` (theorem, GuardCard:230) — The first state keeps it.
  `∀ (s : GuardCard.State), GuardCard.Init s → GuardCard.Inv s`
  Library: Bool.false_eq_true, Eq.trans, Nat.lt_irrefl._simp_1, Nat.zero_le._simp_1, Nat.zero_ne_one._simp_1, and_false, and_self, and_true, congr, congrArg, congrFun', eq_false', eq_self, false_and, false_implies, gt_iff_lt._simp_1, imp_self._simp_1, implies_congr, implies_true, ite_eq_right_of_eq_false, noConfusion_of_Nat, not_false_eq_true, not_true_eq_false, of_eq_true, or_false, or_self
- `GuardCard.inv_reachable` (theorem, GuardCard:241) — Every reachable state keeps it.
  `∀ (s : GuardCard.State), GuardCard.Reachable s → GuardCard.Inv s`
  Library: congrArg
- `GuardCard.inv_step` (theorem, GuardCard:235) — Every step keeps it.
  `∀ (s t : GuardCard.State), GuardCard.Inv s → GuardCard.Step s t → GuardCard.Inv t`
  Library: Bool.false_eq_true, Bool.not_eq_false, Bool.not_eq_true, Bool.of_not_eq_true, Bool.true_eq_false, Classical.byContradiction, Decidable.not_not._simp_1, Eq.symm, Eq.trans, Lean.Grind.Bool.eq_false_of_not_eq_true', Lean.Grind.Bool.ne_of_eq_false_of_eq_true, Lean.Grind.CommRing.le_norm_expr, Lean.Grind.Nat.lt_eq, Lean.Grind.Order.eq_trans_false, Lean.Grind.Order.le_eq_false_of_le_k, Lean.Grind.Order.le_of_eq_1_k, Lean.Grind.Order.of_nat_eq, Lean.Grind._simp_1, Lean.Grind.and_eq_of_eq_false_left, Lean.Grind.and_eq_of_eq_true_left, Lean.Grind.and_eq_of_eq_true_right, Lean.Grind.em, Lean.Grind.eq_congr, Lean.Grind.eq_false_of_imp_eq_false, Lean.Grind.eq_false_of_imp_eq_true, Lean.Grind.eq_false_of_not_eq_true, Lean.Grind.eq_false_of_or_eq_false_right, Lean.Grind.eq_true_of_and_eq_true_right, Lean.Grind.eq_true_of_imp_eq_false, Lean.Grind.eq_true_of_not_eq_false, Lean.Grind.forall_and, Lean.Grind.imp_eq_of_eq_false_left, Lean.Grind.imp_eq_of_eq_true_left, Lean.Grind.imp_eq_of_eq_true_right, Lean.Grind.instIsLinearOrderInt, Lean.Grind.instIsPreorderNat, Lean.Grind.instLawfulOrderLTInt, Lean.Grind.instOrderedRingInt, Lean.Grind.not_and, Lean.Grind.not_eq_of_eq_false, Lean.Grind.not_eq_of_eq_true, Lean.Grind.not_not, Lean.Grind.not_or, Lean.Grind.or_assoc, Lean.Grind.or_eq_of_eq_false_left, Lean.Grind.or_eq_of_eq_false_right, Lean.Grind.or_eq_of_eq_true_left, Nat.ToInt.le_eq, Nat.ToInt.natCast_ofNat, Nat.le_zero_eq, Nat.lt_add_one._simp_1, Nat.lt_irrefl._simp_1, Nat.not_le_eq, Nat.not_lt._simp_1, Nat.succ_ne_self._simp_1, Nat.zero_add, Nat.zero_le._simp_1, Nat.zero_ne_one._simp_1, Std.IsLinearOrder.toIsLinearPreorder, Std.IsLinearPreorder.toIsPreorder, Std.instReflLeOfIsPreorder, Std.le_refl._simp_1, and_false, and_imp._simp_1, and_self, and_true, congr, congrArg, congrFun', eq_false, eq_false', eq_self, eq_true, false_and, false_implies, forall_const._simp_1, gt_iff_lt._simp_1, imp_false._simp_1, imp_self._simp_1, implies_congr, implies_congr_ctx, implies_true, instNonemptyOfInhabited, ite.congr_simp, ite_congr, ite_eq_left_iff._simp_1, ite_eq_left_of_eq_true, ite_eq_right_iff._simp_1, ite_eq_right_of_eq_false, noConfusion_of_Nat, nonempty_prop._simp_1, not_and._simp_1, not_false_eq_true, not_or._simp_1, not_true_eq_false, of_eq_false, of_eq_true, or_false, or_self, or_true, true_and
