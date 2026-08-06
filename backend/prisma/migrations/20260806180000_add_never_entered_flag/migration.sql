-- Flags a WorkOrder whose scheduled_time + grace period has passed with no
-- PermitEntry ever created — nobody ever scanned in. Distinct from an
-- escalation (which requires a permit to already be open). Set once by
-- timerJob.detectNeverEntered and never cleared; the detection query itself
-- filters on never_entered = false, so re-running it can never double-flag
-- or double-log a row.
ALTER TABLE "WorkOrder" ADD COLUMN "never_entered" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "WorkOrder_status_never_entered_idx" ON "WorkOrder"("status", "never_entered");
