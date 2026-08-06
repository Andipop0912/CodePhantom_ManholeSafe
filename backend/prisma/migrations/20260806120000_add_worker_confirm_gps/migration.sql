-- Worker-side GPS captured at safety-confirmation time.
--
-- Deliberately separate columns from exit_lat/exit_lng: those are the
-- supervisor's device at exit-scan time, these are the worker's own device at
-- "I'm safe" time. Merging them would destroy the only independent
-- worker-side location evidence in the system.
--
-- All three are nullable / default-false so existing rows (confirmed before
-- this feature existed) stay valid and read as "no worker GPS on file"
-- rather than as a false location.
ALTER TABLE "PermitEntry" ADD COLUMN "worker_confirm_lat" REAL;
ALTER TABLE "PermitEntry" ADD COLUMN "worker_confirm_lng" REAL;
ALTER TABLE "PermitEntry" ADD COLUMN "worker_confirm_location_missing" BOOLEAN NOT NULL DEFAULT false;
