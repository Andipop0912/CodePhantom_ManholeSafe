-- Worker SOS: a self-service distress link generated at permit-open time
-- (not exit, unlike worker_confirm_token). Reusable for the whole
-- in_progress duration — not single-use — so an accidental or repeated tap
-- just re-flags/re-notifies rather than erroring on a second use.
ALTER TABLE "PermitEntry" ADD COLUMN "sos_token" TEXT;
ALTER TABLE "PermitEntry" ADD COLUMN "worker_flagged" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PermitEntry" ADD COLUMN "worker_flagged_at" DATETIME;

CREATE UNIQUE INDEX "PermitEntry_sos_token_key" ON "PermitEntry"("sos_token");
