-- Records which supervisor actually opened a permit, separate from
-- WorkOrder.supervisor_id (the one named at assignment time). Lets a
-- same-contractor substitute open/continue a permit when the originally
-- assigned supervisor genuinely cannot show up, without ever overwriting the
-- original assignment — the audit trail keeps both "who was assigned" and
-- "who actually executed it".
--
-- Nullable: rows written before this column existed have no value for it,
-- and every new permit sets it in the same write as creation regardless of
-- whether a substitution actually happened.
ALTER TABLE "PermitEntry" ADD COLUMN "actual_supervisor_id" INTEGER;

CREATE INDEX "PermitEntry_actual_supervisor_id_idx" ON "PermitEntry"("actual_supervisor_id");
