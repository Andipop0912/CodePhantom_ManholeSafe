-- AlterTable
-- Escalation acknowledgement tokens, mirroring worker_confirm_token's
-- single-use-token pattern. Separate L1/L2 pairs since each is sent to a
-- different person at a different time, and acknowledging never changes
-- PermitEntry.status — this only records that a human has seen the alert.
ALTER TABLE "PermitEntry" ADD COLUMN "l1_ack_token" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "l1_ack_used" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PermitEntry" ADD COLUMN "l1_acked_by" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "l1_acked_at" DATETIME;
ALTER TABLE "PermitEntry" ADD COLUMN "l2_ack_token" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "l2_ack_used" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PermitEntry" ADD COLUMN "l2_acked_by" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "l2_acked_at" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "PermitEntry_l1_ack_token_key" ON "PermitEntry"("l1_ack_token");
CREATE UNIQUE INDEX "PermitEntry_l2_ack_token_key" ON "PermitEntry"("l2_ack_token");
