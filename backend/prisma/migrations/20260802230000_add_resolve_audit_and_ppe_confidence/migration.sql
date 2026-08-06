-- AlterTable
-- Audit trail for manual permit resolution: which admin overrode the safety
-- state machine, and when. Nullable — only manually-resolved permits set it.
ALTER TABLE "PermitEntry" ADD COLUMN "resolved_by_admin_id" INTEGER REFERENCES "Admin"("id");
ALTER TABLE "PermitEntry" ADD COLUMN "resolved_at" DATETIME;

-- AlterTable
-- Highest single-detection confidence from the PPE check, denormalized out of
-- ppe_detection_result JSON so it is sortable/filterable in SQL.
ALTER TABLE "PermitEntry" ADD COLUMN "ppe_max_confidence" REAL;

-- CreateIndex
CREATE INDEX "PermitEntry_resolved_by_admin_id_idx" ON "PermitEntry"("resolved_by_admin_id");
